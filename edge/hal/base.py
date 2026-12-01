"""Hardware Abstraction Layer — base interfaces.

All hardware access goes through these interfaces. Real drivers are imported
lazily so the code runs on any machine with MOCK=true.
"""
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Dict


@dataclass
class SensorReading:
    """A single snapshot from the power sensors."""
    total_power_w: float
    solar_power_w: float
    success: bool = True
    error: str | None = None


class SensorReader(ABC):
    """Read total household power and solar generation."""

    @abstractmethod
    def read(self) -> SensorReading:
        """Return current sensor values. Set success=False on failure."""
        ...

    @abstractmethod
    def close(self) -> None:
        ...


class RelayBank(ABC):
    """Control and query the state of appliance relays."""

    # Canonical relay names in shed priority order
    RELAY_NAMES = ("ac", "ev_charger", "water_heater", "lighting")

    @abstractmethod
    def get_states(self) -> Dict[str, bool]:
        """Return {relay_name: is_on} for every relay."""
        ...

    @abstractmethod
    def set_relay(self, name: str, state: bool) -> None:
        """Turn a single relay on (True) or off (False).

        Must refuse to turn lighting off.
        """
        ...

    @abstractmethod
    def close(self) -> None:
        ...
