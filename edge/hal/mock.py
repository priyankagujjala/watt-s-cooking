"""Mock HAL implementations for development and testing.

These simulate sensors and relays in-process without any real hardware.
The MockSensorReader is driven externally (by the simulator) through
set_values(). The MockRelayBank tracks relay states in memory.
"""
from typing import Dict, Optional
from edge.hal.base import SensorReader, SensorReading, RelayBank


class MockSensorReader(SensorReader):
    """In-memory sensor that returns values set by the simulator."""

    def __init__(self) -> None:
        self._total_power_w: float = 0.0
        self._solar_power_w: float = 0.0
        self._should_fail: bool = False

    def set_values(self, total_power_w: float, solar_power_w: float) -> None:
        """Called by the simulator to inject current readings."""
        self._total_power_w = total_power_w
        self._solar_power_w = solar_power_w

    def set_fault(self, fail: bool) -> None:
        """Simulate a sensor fault."""
        self._should_fail = fail

    def read(self) -> SensorReading:
        if self._should_fail:
            return SensorReading(
                total_power_w=0.0,
                solar_power_w=0.0,
                success=False,
                error="simulated sensor fault",
            )
        return SensorReading(
            total_power_w=self._total_power_w,
            solar_power_w=self._solar_power_w,
        )

    def close(self) -> None:
        pass


class MockRelayBank(RelayBank):
    """In-memory relay bank. Lighting is always on and cannot be turned off."""

    def __init__(self) -> None:
        self._states: Dict[str, bool] = {
            "ac": True,
            "ev_charger": True,
            "water_heater": True,
            "lighting": True,
        }

    def get_states(self) -> Dict[str, bool]:
        return dict(self._states)

    def set_relay(self, name: str, state: bool) -> None:
        if name not in self._states:
            raise ValueError(f"Unknown relay: {name}")
        if name == "lighting" and not state:
            raise ValueError("Essential lighting cannot be turned off")
        self._states[name] = state

    def close(self) -> None:
        pass
