"""Cross-platform integration test for offline autonomy and store-and-forward sync (T3.2).

Simulates a 2-minute (120-tick) network cut while an overload/peak condition occurs,
verifies autonomous load shedding continues locally, then simulates reconnect and
batch sync replay, asserting zero missing sequences and zero stored duplicates.
No bash or external broker required — runs identically on macOS and Windows.
"""
import os
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Dict, List, Set

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from edge.config_loader import load_config
from edge.main import EdgeController


class FakeCloudIngest:
    """In-memory stand-in for the cloud MQTT broker + idempotent PostgreSQL ingest."""

    def __init__(self) -> None:
        self.connected = True
        self.received_seqs: Set[int] = set()
        self.stored_rows: List[dict] = []
        self.duplicates_dropped: int = 0
        self.batches_received: int = 0
        self.live_received: int = 0

    def ingest_envelope(self, env: dict) -> None:
        seq = env["seq"]
        if seq in self.received_seqs:
            self.duplicates_dropped += 1
            return
        self.received_seqs.add(seq)
        self.stored_rows.append(env)

    def highest_contiguous_seq(self) -> int:
        seq = 0
        while (seq + 1) in self.received_seqs:
            seq += 1
        return seq


class InMemoryPublisherStub:
    """Stubs Publisher while keeping real Outbox + reconnect + sync batch logic."""

    def __init__(self, device_id: str, cloud: FakeCloudIngest, controller_ref: Any) -> None:
        self._device_id = device_id
        self._cloud = cloud
        self._controller = controller_ref
        self._network_cut = False
        self._network_cut_until = 0.0
        self._connected = True

    @property
    def connected(self) -> bool:
        return self._connected and not self._network_cut

    def is_network_cut(self) -> bool:
        if self._network_cut and time.time() >= self._network_cut_until:
            self._network_cut = False
        return self._network_cut

    def simulate_network_cut(self, duration_s: float) -> None:
        self._network_cut = True
        self._network_cut_until = time.time() + duration_s
        self._connected = False

    def restore_network(self) -> None:
        self._network_cut = False
        self._network_cut_until = 0.0
        self._connected = True

    def connect(self) -> bool:
        if self.is_network_cut():
            return False
        self._connected = True
        return True

    def loop_tick(self) -> None:
        if not self._connected and not self.is_network_cut():
            self.connect()

    def publish_envelope(self, device_id: str, seq: int, kind: str,
                         ts: str, data: dict, buffered: bool = False) -> bool:
        if not self.connected:
            return False
        self._cloud.live_received += 1
        self._cloud.ingest_envelope({
            "device_id": device_id,
            "seq": seq,
            "kind": kind,
            "ts": ts,
            "buffered": buffered,
            "data": data,
        })
        # Cloud acks contiguous seq
        self._controller._on_ack({"up_to_seq": self._cloud.highest_contiguous_seq()})
        return True

    def publish_sync_batch(self, device_id: str, items: List[dict]) -> bool:
        if not self.connected or not items:
            return False
        self._cloud.batches_received += 1
        for item in items:
            self._cloud.ingest_envelope({
                "device_id": device_id,
                "seq": item["seq"],
                "kind": item["kind"],
                "ts": item["ts"],
                "buffered": True,
                "data": item["data"],
            })
        self._controller._on_ack({"up_to_seq": self._cloud.highest_contiguous_seq()})
        return True

    def publish_cmd_ack(self, device_id: str, ack: dict) -> bool:
        return self.connected

    def publish_pong(self, device_id: str, ping: dict) -> bool:
        return self.connected

    def disconnect(self) -> None:
        self._connected = False


def test_offline_shedding_and_zero_loss_sync(monkeypatch):
    """Simulate a 120-tick (2-min) network cut with overload, then reconnect and verify 0 loss, 0 dupes."""
    monkeypatch.setenv("MOCK", "true")
    with tempfile.TemporaryDirectory() as tmpdir:
        config = load_config()
        config["db_path"] = os.path.join(tmpdir, "edge_offline_test.db")
        config["min_on_s"] = 0
        config["min_off_s"] = 0
        config["overload_limit_w"] = 200
        config["peak_limit_w"] = 150
        config["hysteresis_w"] = 20

        ctrl = EdgeController(config)
        cloud = FakeCloudIngest()
        pub = InMemoryPublisherStub(ctrl.device_id, cloud, ctrl)
        ctrl.publisher = pub

        # Phase 1: 10 ticks online normal operation
        for _ in range(10):
            ctrl.tick()
        assert len(cloud.stored_rows) == 10
        assert ctrl.outbox.get_unacked_count() == 0

        # Phase 2: Cut network for 120 ticks (simulating 2-minute outage) + inject large spike load
        # (Use 3000W so net_load exceeds limit even at solar noon)
        ctrl._on_sim_command({"type": "network_cut", "duration_s": 120})
        assert not ctrl.publisher.connected
        ctrl._on_sim_command({"type": "spike_load", "watts": 3000, "duration_s": 120})

        for _ in range(120):
            ctrl.tick()

        # Verify edge kept running and shedding autonomously while offline!
        relays = ctrl.relays.get_states()
        assert relays["ac"] is False, "AC should have been shed while offline"
        assert relays["lighting"] is True, "Essential lighting must stay ON while offline"
        assert ctrl.kpi.get_failover_stats()["count"] >= 1
        assert ctrl.outbox.get_unacked_count() >= 120

        # Cloud must NOT have received anything during the cut
        assert len(cloud.stored_rows) == 10

        # Phase 3: Network recovers
        pub.restore_network()
        ctrl.tick()
        # Run one more tick so any remaining sync batches drain completely
        ctrl.tick()

        # Verify zero loss and zero stored duplicates in cloud
        total_outbox_rows = ctrl.outbox._conn.execute("SELECT COUNT(*) FROM outbox").fetchone()[0]
        assert ctrl.outbox.get_unacked_count() == 0, "All outbox rows should be acked after sync"
        assert len(cloud.stored_rows) == total_outbox_rows, "Cloud row count must equal edge outbox count"
        assert len(cloud.received_seqs) == total_outbox_rows, "Every seq must be unique"
        assert cloud.highest_contiguous_seq() == total_outbox_rows, "Zero missing seq gaps"
        assert cloud.batches_received >= 1, "Sync batch should have been used on reconnect"

        # Verify buffered flag was set on replayed rows
        buffered_rows = [r for r in cloud.stored_rows if r["buffered"]]
        assert len(buffered_rows) >= 120

        ctrl.stop()
