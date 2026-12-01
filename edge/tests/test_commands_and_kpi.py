"""Tests for CommandHandler, KPICollector, sensor fault holding, and MOCK=false errors."""
import os
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from edge.config_loader import load_config
from edge.hal import create_sensor_reader, create_relay_bank
from edge.kpi.collector import KPICollector
from edge.main import EdgeController


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def test_command_handler_rejects_lighting_off(monkeypatch):
    monkeypatch.setenv("MOCK", "true")
    with tempfile.TemporaryDirectory() as tmpdir:
        config = load_config()
        config["db_path"] = os.path.join(tmpdir, "cmd_test.db")
        ctrl = EdgeController(config)

        ack = ctrl.cmd_handler.handle({
            "cmd_id": "cmd-1",
            "type": "set_relay",
            "sent_ts": _now_iso(),
            "ttl_s": 300,
            "payload": {"relay": "lighting", "state": False},
        })
        assert ack["status"] == "rejected"
        assert "lighting" in ack["reason"]
        ctrl.stop()


def test_command_handler_set_relay_limits_tariff_clear(monkeypatch):
    monkeypatch.setenv("MOCK", "true")
    with tempfile.TemporaryDirectory() as tmpdir:
        config = load_config()
        config["db_path"] = os.path.join(tmpdir, "cmd_test2.db")
        ctrl = EdgeController(config)

        # set_relay
        ack1 = ctrl.cmd_handler.handle({
            "cmd_id": "cmd-2",
            "type": "set_relay",
            "sent_ts": _now_iso(),
            "ttl_s": 300,
            "payload": {"relay": "water_heater", "state": False, "ttl_s": 60},
        })
        assert ack1["status"] == "applied"
        assert "water_heater" in ctrl.overrides

        # clear_overrides
        ack2 = ctrl.cmd_handler.handle({
            "cmd_id": "cmd-3",
            "type": "clear_overrides",
            "sent_ts": _now_iso(),
            "ttl_s": 300,
            "payload": {},
        })
        assert ack2["status"] == "applied"
        assert ctrl.overrides == {}

        # set_limits
        ack3 = ctrl.cmd_handler.handle({
            "cmd_id": "cmd-4",
            "type": "set_limits",
            "sent_ts": _now_iso(),
            "ttl_s": 300,
            "payload": {"overload_limit_w": 3500, "peak_limit_w": 2000},
        })
        assert ack3["status"] == "applied"
        assert ctrl.config["overload_limit_w"] == 3500
        assert ctrl.config["peak_limit_w"] == 2000

        # set_tariff
        new_bands = [{"band": "peak", "start_time": "00:00", "end_time": "23:59", "price_per_kwh": 12}]
        ack4 = ctrl.cmd_handler.handle({
            "cmd_id": "cmd-5",
            "type": "set_tariff",
            "sent_ts": _now_iso(),
            "ttl_s": 300,
            "payload": {"bands": new_bands},
        })
        assert ack4["status"] == "applied"
        assert ctrl.tariff == new_bands
        ctrl.stop()


def test_command_handler_expired_ttl(monkeypatch):
    monkeypatch.setenv("MOCK", "true")
    with tempfile.TemporaryDirectory() as tmpdir:
        config = load_config()
        config["db_path"] = os.path.join(tmpdir, "cmd_ttl.db")
        ctrl = EdgeController(config)

        ack = ctrl.cmd_handler.handle({
            "cmd_id": "cmd-old",
            "type": "clear_overrides",
            "sent_ts": "2020-01-01T00:00:00Z",
            "ttl_s": 60,
            "payload": {},
        })
        assert ack["status"] == "rejected"
        assert ack["reason"] == "expired"
        ctrl.stop()


def test_sensor_fault_holds_state_and_emits_event(monkeypatch):
    monkeypatch.setenv("MOCK", "true")
    with tempfile.TemporaryDirectory() as tmpdir:
        config = load_config()
        config["db_path"] = os.path.join(tmpdir, "fault_test.db")
        config["sensor_fault_threshold"] = 3
        ctrl = EdgeController(config)

        initial_states = ctrl.relays.get_states()
        ctrl.sensor.set_fault(True)

        # 3 consecutive failed ticks
        for _ in range(3):
            ctrl.tick()

        assert ctrl.relays.get_states() == initial_states
        assert ctrl.kpi.get_summary()["sensor_faults"] == 3
        unacked = ctrl.outbox.get_unacked()
        fault_events = [u for u in unacked if u["kind"] == "relay_event" and u["data"]["reason"] == "sensor_fault"]
        assert len(fault_events) == 1
        ctrl.stop()


def test_kpi_collector_stats():
    kpi = KPICollector()
    assert kpi.get_failover_stats() == {"count": 0, "last_ms": None, "avg_ms": None, "max_ms": None}
    kpi.record_failover("ac", 100.0, 100.015, "peak", "2026-01-01T00:00:00Z", True)
    kpi.record_failover("ev_charger", 200.0, 200.025, "overload", "2026-01-01T00:00:01Z", True)
    stats = kpi.get_failover_stats()
    assert stats["count"] == 2
    assert stats["last_ms"] == 25.0
    assert stats["avg_ms"] == 20.0
    assert stats["max_ms"] == 25.0


def test_mock_false_fails_with_clear_message(monkeypatch):
    monkeypatch.setenv("MOCK", "false")
    with pytest.raises(RuntimeError, match="MOCK=true"):
        create_sensor_reader({"pzem004t": {"port": "/dev/nonexistent_port"}})
    with pytest.raises(RuntimeError, match="MOCK=true"):
        create_relay_bank({"gpio": {"pins": {"ac": 17, "ev_charger": 27, "water_heater": 22, "lighting": 23}}})
