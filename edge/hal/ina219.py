"""INA219 solar panel current/power sensor (I2C).

Reads solar panel output power via INA219 breakout board.
Only imported when MOCK=false. Requires smbus2.
"""
import logging
from typing import Optional

logger = logging.getLogger(__name__)

try:
    import smbus2
except ImportError:
    smbus2 = None  # type: ignore

from edge.hal.base import SensorReader, SensorReading


# INA219 register addresses
_REG_CONFIG = 0x00
_REG_SHUNT_VOLTAGE = 0x01
_REG_BUS_VOLTAGE = 0x02
_REG_POWER = 0x03
_REG_CURRENT = 0x04
_REG_CALIBRATION = 0x05


class INA219SolarSensor(SensorReader):
    """Read solar panel power from INA219 via I2C (SMBus)."""

    def __init__(self, bus_number: int = 1, address: int = 0x40,
                 shunt_ohms: float = 0.1, max_expected_amps: float = 3.2) -> None:
        if smbus2 is None:
            raise ImportError(
                "smbus2 is required for INA219. "
                "Install with: pip install smbus2"
            )
        self._address = address
        self._shunt_ohms = shunt_ohms
        self._bus: Optional[smbus2.SMBus] = None
        try:
            self._bus = smbus2.SMBus(bus_number)
            self._configure(max_expected_amps)
            logger.info("INA219 opened on bus %d, address 0x%02X",
                        bus_number, address)
        except Exception as e:
            raise RuntimeError(
                f"Cannot open INA219 on bus {bus_number}: {e}. "
                "Check I2C wiring and enable I2C in raspi-config."
            ) from e

    def _configure(self, max_amps: float) -> None:
        """Set INA219 calibration for the given shunt and max current."""
        if self._bus is None:
            return
        # Calibration: Cal = trunc(0.04096 / (current_lsb * shunt_ohms))
        current_lsb = max_amps / 32768.0
        cal = int(0.04096 / (current_lsb * self._shunt_ohms))
        self._current_lsb = current_lsb
        self._power_lsb = current_lsb * 20  # Power LSB = 20 × Current LSB

        # Write calibration
        self._bus.write_word_data(self._address, _REG_CALIBRATION,
                                  self._swap_bytes(cal))

        # Config: 32V bus range, ±320mV shunt range, 12-bit, continuous
        config = 0x399F
        self._bus.write_word_data(self._address, _REG_CONFIG,
                                  self._swap_bytes(config))

    @staticmethod
    def _swap_bytes(value: int) -> int:
        return ((value & 0xFF) << 8) | ((value >> 8) & 0xFF)

    def _read_register(self, reg: int) -> int:
        if self._bus is None:
            return 0
        raw = self._bus.read_word_data(self._address, reg)
        return self._swap_bytes(raw)

    def read(self) -> SensorReading:
        """Read solar power from INA219."""
        try:
            raw_power = self._read_register(_REG_POWER)
            solar_w = raw_power * self._power_lsb * 1000  # Convert to mW then W

            return SensorReading(
                total_power_w=0.0,  # Total is read by PZEM-004T
                solar_power_w=max(0.0, solar_w),
            )
        except Exception as e:
            logger.error("INA219 read error: %s", e)
            return SensorReading(0, 0, success=False, error=str(e))

    def close(self) -> None:
        if self._bus:
            self._bus.close()
            logger.info("INA219 I2C bus closed")
