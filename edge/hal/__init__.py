"""HAL factory — selects mock or real implementations based on MOCK env var."""
import os
from typing import Any, Dict, Optional
from edge.hal.base import SensorReader, SensorReading, RelayBank


class CompositeSensorReader(SensorReader):
    """Combines PZEM-004T (total load) and INA219 (solar) into one reading."""

    def __init__(self, pzem: SensorReader, ina219: SensorReader) -> None:
        self._pzem = pzem
        self._ina219 = ina219

    def read(self) -> SensorReading:
        total_r = self._pzem.read()
        solar_r = self._ina219.read()
        if not total_r.success:
            return total_r
        return SensorReading(
            total_power_w=total_r.total_power_w,
            solar_power_w=solar_r.solar_power_w if solar_r.success else 0.0,
            success=True,
        )

    def close(self) -> None:
        self._pzem.close()
        self._ina219.close()


def create_sensor_reader(hw_config: Optional[Dict[str, Any]] = None) -> SensorReader:
    """Create the appropriate SensorReader based on environment."""
    if os.environ.get("MOCK", "true").lower() == "true":
        from edge.hal.mock import MockSensorReader
        return MockSensorReader()
    else:
        hw = hw_config or {}
        try:
            from edge.hal.pzem004t import PZEM004TSensor
            from edge.hal.ina219 import INA219SolarSensor
            pzem_cfg = hw.get("pzem004t", {})
            ina_cfg = hw.get("ina219", {})
            pzem = PZEM004TSensor(
                port=pzem_cfg.get("port", "/dev/ttyAMA0"),
                baudrate=int(pzem_cfg.get("baudrate", 9600)),
                address=int(pzem_cfg.get("address", 1)),
            )
            ina = INA219SolarSensor(
                bus_number=int(ina_cfg.get("bus", 1)),
                address=int(ina_cfg.get("address", 0x40)),
                shunt_ohms=float(ina_cfg.get("shunt_ohms", 0.1)),
                max_expected_amps=float(ina_cfg.get("max_amps", 3.2)),
            )
            return CompositeSensorReader(pzem, ina)
        except ImportError as e:
            raise RuntimeError(
                f"Hardware libraries not available: {e}. "
                "Install edge/requirements-pi.txt on the Raspberry Pi, "
                "or set MOCK=true for development."
            ) from e
        except Exception as e:
            raise RuntimeError(
                f"Failed to initialize hardware sensors: {e}. "
                "Is hardware connected? Set MOCK=true for software mode."
            ) from e


def create_relay_bank(hw_config: Optional[Dict[str, Any]] = None) -> RelayBank:
    """Create the appropriate RelayBank based on environment."""
    if os.environ.get("MOCK", "true").lower() == "true":
        from edge.hal.mock import MockRelayBank
        return MockRelayBank()
    else:
        hw = hw_config or {}
        try:
            from edge.hal.gpio_relays import GPIORelayBank
            gpio_cfg = hw.get("gpio", {})
            pin_map = gpio_cfg.get("pins", {
                "ac": 17, "ev_charger": 27, "water_heater": 22, "lighting": 23,
            })
            active_low = bool(gpio_cfg.get("active_low", True))
            return GPIORelayBank(pin_map=pin_map, active_low=active_low)
        except ImportError as e:
            raise RuntimeError(
                f"Hardware libraries not available: {e}. "
                "Install edge/requirements-pi.txt on the Raspberry Pi, "
                "or set MOCK=true for development."
            ) from e
        except Exception as e:
            raise RuntimeError(
                f"Failed to initialize GPIO relays: {e}. "
                "Are you running on a Raspberry Pi? Set MOCK=true for software mode."
            ) from e
