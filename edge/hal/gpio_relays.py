"""GPIO relay bank driver for Raspberry Pi.

Controls a 4-channel opto-isolated relay module via GPIO pins.
Only imported when MOCK=false. Requires gpiozero.
"""
import logging
from typing import Dict

logger = logging.getLogger(__name__)

try:
    from gpiozero import OutputDevice
except ImportError:
    OutputDevice = None  # type: ignore

from edge.hal.base import RelayBank


class GPIORelayBank(RelayBank):
    """Control relays via Raspberry Pi GPIO pins.

    Supports active-low relay modules (common with opto-isolated boards).
    Pin mapping is loaded from config.yaml.
    """

    def __init__(self, pin_map: Dict[str, int], active_low: bool = True) -> None:
        """Initialize GPIO relay bank.

        Args:
            pin_map: Mapping of relay name to BCM GPIO pin number.
                     e.g. {"ac": 17, "ev_charger": 27, "water_heater": 22, "lighting": 23}
            active_low: If True, relay is ON when GPIO is LOW (common for
                        opto-isolated boards). Default True.
        """
        if OutputDevice is None:
            raise ImportError(
                "gpiozero is required for GPIO relays. "
                "Install with: pip install gpiozero"
            )
        self._active_low = active_low
        self._devices: Dict[str, OutputDevice] = {}

        for name in self.RELAY_NAMES:
            pin = pin_map.get(name)
            if pin is None:
                raise ValueError(f"No GPIO pin configured for relay '{name}' "
                                 f"in pin_map: {pin_map}")
            # active_high=not active_low: when active_low, relay ON = pin OFF
            self._devices[name] = OutputDevice(
                pin,
                active_high=not active_low,
                initial_value=True,  # Start with all relays ON
            )
            logger.info("Relay '%s' on GPIO %d (active_low=%s)", name, pin, active_low)

    def get_states(self) -> Dict[str, bool]:
        return {
            name: bool(dev.value)
            for name, dev in self._devices.items()
        }

    def set_relay(self, name: str, state: bool) -> None:
        if name not in self._devices:
            raise ValueError(f"Unknown relay: {name}")
        if name == "lighting" and not state:
            raise ValueError("Essential lighting cannot be turned off")

        dev = self._devices[name]
        if state:
            dev.on()
        else:
            dev.off()
        logger.info("Relay '%s' set to %s", name, "ON" if state else "OFF")

    def close(self) -> None:
        for name, dev in self._devices.items():
            dev.close()
        logger.info("GPIO relay bank closed")
