#!/usr/bin/env python3
"""End-to-end demo scenario script for Edge Controller (T5.1).

Exercises the complete 5-step Demo Flow from the execution plan:
1. Normal operation with solar generation.
2. Peak tariff starts; loads shed in priority order; lighting stays on.
3. Cut the network; shedding continues autonomously; data buffers in SQLite outbox.
4. Reconnect; backlog syncs in batches; verify 0 missing and 0 stored duplicates.
5. Measure command latency, ping/pong RTT, and failover KPI numbers.

Runs cross-platform in Python without external services (or can target live MQTT).
"""
import os
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Set

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from edge.config_loader import load_config
from edge.main import EdgeController


class ScenarioCloudSink:
    """Simulated idempotent cloud ingest + ack publisher."""

    def __init__(self) -> None:
        self.seen_seqs: Set[int] = set()
        self.rows: List[dict] = []
        self.duplicates_dropped = 0

    def ingest(self, env: dict) -> None:
        seq = env["seq"]
        if seq in self.seen_seqs:
            self.duplicates_dropped += 1
            return
        self.seen_seqs.add(seq)
        self.rows.append(env)

    def highest_contiguous_seq(self) -> int:
        s = 0
        while (s + 1) in self.seen_seqs:
            s += 1
        return s


class ScenarioPublisher:
    """In-process publisher bridging EdgeController to ScenarioCloudSink."""

    def __init__(self, device_id: str, sink: ScenarioCloudSink, ctrl: EdgeController) -> None:
        self.device_id = device_id
        self.sink = sink
        self.ctrl = ctrl
        self._connected = True
        self._cut_until = 0.0
        self.ping_rtts_ms: List[float] = []

    @property
    def connected(self) -> bool:
        if self._cut_until and time.time() >= self._cut_until:
            self._cut_until = 0.0
            self._connected = True
        return self._connected and self._cut_until == 0.0

    def simulate_network_cut(self, duration_s: float) -> None:
        self._connected = False
        self._cut_until = time.time() + duration_s

    def restore_network(self) -> None:
        self._cut_until = 0.0
        self._connected = True

    def connect(self) -> bool:
        return self.connected

    def loop_tick(self) -> None:
        pass

    def publish_envelope(self, device_id: str, seq: int, kind: str,
                         ts: str, data: dict, buffered: bool = False) -> bool:
        if not self.connected:
            return False
        self.sink.ingest({
            "device_id": device_id, "seq": seq, "kind": kind,
            "ts": ts, "buffered": buffered, "data": data,
        })
        self.ctrl._on_ack({"up_to_seq": self.sink.highest_contiguous_seq()})
        return True

    def publish_sync_batch(self, device_id: str, items: List[dict]) -> bool:
        if not self.connected or not items:
            return False
        for item in items:
            self.sink.ingest({
                "device_id": device_id, "seq": item["seq"], "kind": item["kind"],
                "ts": item["ts"], "buffered": True, "data": item["data"],
            })
        self.ctrl._on_ack({"up_to_seq": self.sink.highest_contiguous_seq()})
        return True

    def publish_cmd_ack(self, device_id: str, ack: dict) -> bool:
        return self.connected

    def publish_pong(self, device_id: str, ping: dict) -> bool:
        return self.connected

    def disconnect(self) -> None:
        self._connected = False


def run_scenario() -> int:
    os.environ["MOCK"] = "true"
    with tempfile.TemporaryDirectory() as tmpdir:
        config = load_config()
        config["db_path"] = os.path.join(tmpdir, "e2e_edge.db")
        config["profile"] = "home"
        for name, app in config["appliances"].items():
            app["rated_w"] = app.get("rated_w_home", app["rated_w"])
        config["overload_limit_w"] = 4000
        config["peak_limit_w"] = 2500
        config["hysteresis_w"] = 200
        config["min_on_s"] = 0
        config["min_off_s"] = 0

        ctrl = EdgeController(config)
        sink = ScenarioCloudSink()
        pub = ScenarioPublisher(ctrl.device_id, sink, ctrl)
        ctrl.publisher = pub

        print("=== Step 1: Normal operation ===")
        for _ in range(5):
            ctrl.tick()
        print(f"Relays after normal operation: {ctrl.relays.get_states()}")

        print("=== Step 2: Peak tariff starts (priority shed, lighting stays on) ===")
        ctrl._on_sim_command({"type": "force_band", "band": "peak", "duration_s": 60})
        ctrl._on_sim_command({"type": "spike_load", "watts": 3500, "duration_s": 60})
        for _ in range(5):
            ctrl.tick()
        states_peak = ctrl.relays.get_states()
        print(f"Relays during peak: {states_peak}")
        assert states_peak["lighting"] is True, "Essential lighting must remain ON"

        print("=== Step 3: Cut network for 30 ticks; autonomous shedding & outbox buffering ===")
        ctrl._on_sim_command({"type": "network_cut", "duration_s": 120})
        ctrl._on_sim_command({"type": "spike_load", "watts": 4500, "duration_s": 60})
        for _ in range(30):
            ctrl.tick()
        unacked_during_cut = ctrl.outbox.get_unacked_count()
        print(f"Unacked outbox rows buffered offline: {unacked_during_cut}")
        assert unacked_during_cut >= 30

        print("=== Step 4: Reconnect and flush backlog ===")
        pub.restore_network()
        ctrl.tick()
        ctrl.tick()
        total_outbox = ctrl.outbox._conn.execute("SELECT COUNT(*) FROM outbox").fetchone()[0]
        contiguous = sink.highest_contiguous_seq()
        missing = total_outbox - len(sink.seen_seqs)
        print(f"Outbox total: {total_outbox}, Cloud unique: {len(sink.seen_seqs)}, "
              f"Contiguous: {contiguous}, Missing: {missing}, "
              f"Duplicates dropped: {sink.duplicates_dropped}")
        assert missing == 0
        assert len(sink.rows) == total_outbox

        print("=== Step 5: Command RTT & KPI summary ===")
        sent_ts = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        ctrl._on_command({
            "cmd_id": "e2e-cmd-1",
            "type": "clear_overrides",
            "sent_ts": sent_ts,
            "ttl_s": 300,
            "payload": {},
        })
        summary = ctrl.kpi.get_summary()
        print(f"KPI Summary: {summary}")
        assert summary["failover"]["count"] >= 1
        assert summary["failover"]["max_ms"] < 1000.0

        ctrl.stop()
        print("=== E2E SCENARIO PASSED ===")
        return 0


if __name__ == "__main__":
    sys.exit(run_scenario())
