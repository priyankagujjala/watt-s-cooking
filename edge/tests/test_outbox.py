"""Tests for the outbox (edge/sync/outbox.py)."""
import json
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from edge.sync.outbox import Outbox


def _make_outbox():
    """Create a fresh outbox in a temp directory."""
    tmpdir = tempfile.mkdtemp()
    db_path = os.path.join(tmpdir, "test_edge.db")
    return Outbox(db_path)


def test_append_returns_incrementing_seq():
    outbox = _make_outbox()
    s1 = outbox.append("telemetry", "2026-01-01T00:00:00Z", {"v": 1})
    s2 = outbox.append("telemetry", "2026-01-01T00:00:01Z", {"v": 2})
    s3 = outbox.append("relay_event", "2026-01-01T00:00:02Z", {"v": 3})
    assert s2 > s1
    assert s3 > s2
    outbox.close()


def test_get_unacked_returns_all():
    outbox = _make_outbox()
    outbox.append("telemetry", "2026-01-01T00:00:00Z", {"v": 1})
    outbox.append("telemetry", "2026-01-01T00:00:01Z", {"v": 2})
    unacked = outbox.get_unacked()
    assert len(unacked) == 2
    assert unacked[0]["seq"] < unacked[1]["seq"]
    outbox.close()


def test_ack_up_to():
    outbox = _make_outbox()
    s1 = outbox.append("telemetry", "2026-01-01T00:00:00Z", {"v": 1})
    s2 = outbox.append("telemetry", "2026-01-01T00:00:01Z", {"v": 2})
    s3 = outbox.append("telemetry", "2026-01-01T00:00:02Z", {"v": 3})

    count = outbox.ack_up_to(s2)
    assert count == 2

    unacked = outbox.get_unacked()
    assert len(unacked) == 1
    assert unacked[0]["seq"] == s3
    outbox.close()


def test_unacked_count():
    outbox = _make_outbox()
    outbox.append("telemetry", "2026-01-01T00:00:00Z", {"v": 1})
    outbox.append("telemetry", "2026-01-01T00:00:01Z", {"v": 2})
    assert outbox.get_unacked_count() == 2

    outbox.ack_up_to(1)
    assert outbox.get_unacked_count() == 1
    outbox.close()


def test_kv_store():
    outbox = _make_outbox()
    assert outbox.kv_get("missing") is None

    outbox.kv_set("tariff", '[{"band":"peak"}]')
    assert outbox.kv_get("tariff") == '[{"band":"peak"}]'

    outbox.kv_set("tariff", '[{"band":"normal"}]')
    assert outbox.kv_get("tariff") == '[{"band":"normal"}]'
    outbox.close()


def test_data_roundtrip():
    outbox = _make_outbox()
    data = {"total_power_w": 3200, "solar_power_w": 450, "relays": {"ac": True}}
    seq = outbox.append("telemetry", "2026-01-01T00:00:00Z", data)

    unacked = outbox.get_unacked()
    assert len(unacked) == 1
    assert unacked[0]["data"] == data
    assert unacked[0]["kind"] == "telemetry"
    outbox.close()
