"""HAL factory — selects mock or real implementations based on MOCK env var."""
import os
from edge.hal.base import SensorReader, RelayBank


def create_sensor_reader() -> SensorReader:
    """Create the appropriate SensorReader based on environment."""
    if os.environ.get("MOCK", "true").lower() == "true":
        from edge.hal.mock import MockSensorReader
        return MockSensorReader()
    else:
        try:
            from edge.hal.pzem004t import PZEM004TSensor
            from edge.hal.ina219 import INA219SolarSensor
            # Real drivers would compose these; for now fail clearly
            raise NotImplementedError(
                "Real sensor composition not yet implemented. "
                "Set MOCK=true or run on actual hardware."
            )
        except ImportError as e:
            raise RuntimeError(
                f"Hardware libraries not available: {e}. "
                "Install requirements-pi.txt on the Raspberry Pi, "
                "or set MOCK=true for development."
            ) from e


def create_relay_bank() -> RelayBank:
    """Create the appropriate RelayBank based on environment."""
    if os.environ.get("MOCK", "true").lower() == "true":
        from edge.hal.mock import MockRelayBank
        return MockRelayBank()
    else:
        try:
            from edge.hal.gpio_relays import GPIORelayBank
            raise NotImplementedError(
                "Real relay bank not yet implemented. "
                "Set MOCK=true or run on actual hardware."
            )
        except ImportError as e:
            raise RuntimeError(
                f"Hardware libraries not available: {e}. "
                "Install requirements-pi.txt on the Raspberry Pi, "
                "or set MOCK=true for development."
            ) from e
