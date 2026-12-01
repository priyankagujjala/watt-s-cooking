"""Tests for the HAL mock implementations."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

import pytest
from edge.hal.mock import MockSensorReader, MockRelayBank


class TestMockSensorReader:
    def test_initial_values(self):
        s = MockSensorReader()
        r = s.read()
        assert r.success
        assert r.total_power_w == 0.0
        assert r.solar_power_w == 0.0

    def test_set_values(self):
        s = MockSensorReader()
        s.set_values(3200, 450)
        r = s.read()
        assert r.total_power_w == 3200
        assert r.solar_power_w == 450

    def test_fault(self):
        s = MockSensorReader()
        s.set_fault(True)
        r = s.read()
        assert not r.success
        assert r.error is not None

    def test_clear_fault(self):
        s = MockSensorReader()
        s.set_fault(True)
        s.set_fault(False)
        r = s.read()
        assert r.success


class TestMockRelayBank:
    def test_initial_all_on(self):
        rb = MockRelayBank()
        states = rb.get_states()
        assert all(states.values())

    def test_set_relay(self):
        rb = MockRelayBank()
        rb.set_relay("ac", False)
        assert rb.get_states()["ac"] is False
        rb.set_relay("ac", True)
        assert rb.get_states()["ac"] is True

    def test_lighting_cannot_be_turned_off(self):
        rb = MockRelayBank()
        with pytest.raises(ValueError, match="lighting"):
            rb.set_relay("lighting", False)

    def test_unknown_relay_raises(self):
        rb = MockRelayBank()
        with pytest.raises(ValueError, match="Unknown relay"):
            rb.set_relay("dishwasher", True)

    def test_get_states_returns_copy(self):
        rb = MockRelayBank()
        s = rb.get_states()
        s["ac"] = False  # modify the copy
        assert rb.get_states()["ac"] is True  # original unchanged
