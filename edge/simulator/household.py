"""Household and solar simulator.

Drives the MockSensorReader with realistic (or bench-scale) power values
based on current relay states, time of day, and noise. Supports time_scale
for accelerated testing.
"""
import math
import random
import time
from typing import Dict, Optional

from edge.hal.mock import MockSensorReader


class HouseholdSimulator:
    """Simulate household load based on active relay states and solar curve."""

    def __init__(
        self,
        sensor: MockSensorReader,
        appliances: Dict[str, dict],
        time_scale: float = 1.0,
        noise_pct: float = 0.05,
    ):
        self._sensor = sensor
        self._appliances = appliances
        self._time_scale = time_scale
        self._noise_pct = noise_pct
        self._start_real = time.time()
        self._start_sim = time.time()
        self._spike_w: float = 0.0
        self._spike_until: float = 0.0
        self._forced_band: Optional[str] = None
        self._forced_band_until: float = 0.0

    @property
    def time_scale(self) -> float:
        return self._time_scale

    @time_scale.setter
    def time_scale(self, value: float) -> None:
        # Anchor the sim time before changing scale
        self._start_sim = self.sim_time()
        self._start_real = time.time()
        self._time_scale = max(1.0, value)

    def sim_time(self) -> float:
        """Return the simulated current time (unix timestamp)."""
        elapsed_real = time.time() - self._start_real
        return self._start_sim + elapsed_real * self._time_scale

    def sim_hour(self) -> float:
        """Return the simulated hour of day (0.0 - 23.99...)."""
        import datetime
        dt = datetime.datetime.fromtimestamp(self.sim_time())
        return dt.hour + dt.minute / 60.0

    def inject_spike(self, watts: float, duration_s: float) -> None:
        """Add a temporary load spike."""
        self._spike_w = watts
        self._spike_until = self.sim_time() + duration_s

    def force_band(self, band: str, duration_s: float) -> None:
        """Force a tariff band for testing."""
        self._forced_band = band
        self._forced_band_until = self.sim_time() + duration_s

    def get_forced_band(self) -> Optional[str]:
        """Return forced band if still active, else None."""
        if self._forced_band and self.sim_time() < self._forced_band_until:
            return self._forced_band
        self._forced_band = None
        return None

    def solar_output_w(self) -> float:
        """Simulated solar output based on time of day (bell curve peak at noon)."""
        hour = self.sim_hour()
        # Solar produces between 6am and 6pm, peak at noon
        if hour < 6.0 or hour > 18.0:
            return 0.0
        # Normalize to 0-1 (6am=0, noon=0.5, 6pm=1)
        t = (hour - 6.0) / 12.0
        # Bell curve: sin(pi * t) gives peak at 0.5
        raw = math.sin(math.pi * t)
        # Max solar depends on profile; use a fixed peak for now
        max_solar = 2000.0  # Peak solar watts (can be from config)
        solar = raw * max_solar
        # Add noise
        solar *= (1.0 + random.uniform(-self._noise_pct, self._noise_pct))
        return max(0.0, solar)

    def update(self, relay_states: Dict[str, bool]) -> None:
        """Recompute sensor values based on current relay states."""
        total = 0.0
        for name, info in self._appliances.items():
            if relay_states.get(name, False):
                rated = info.get("rated_w", 0)
                # Add noise per appliance
                noisy = rated * (1.0 + random.uniform(-self._noise_pct, self._noise_pct))
                total += noisy

        # Add spike if active
        sim_now = self.sim_time()
        if sim_now < self._spike_until:
            total += self._spike_w

        solar = self.solar_output_w()
        self._sensor.set_values(total, solar)
