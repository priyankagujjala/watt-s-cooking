"""PZEM-004T v3 power sensor driver (serial Modbus RTU).

Reads total household power from a PZEM-004T v3 module via serial RS-485.
Only imported when MOCK=false. Requires pyserial.
"""
import logging
from typing import Optional

logger = logging.getLogger(__name__)

try:
    import serial
    import struct
except ImportError:
    serial = None  # type: ignore

from edge.hal.base import SensorReader, SensorReading


class PZEM004TSensor(SensorReader):
    """Read total power from PZEM-004T v3 via serial Modbus RTU."""

    def __init__(self, port: str = "/dev/ttyAMA0", baudrate: int = 9600,
                 address: int = 0x01) -> None:
        if serial is None:
            raise ImportError(
                "pyserial is required for PZEM-004T. "
                "Install with: pip install pyserial"
            )
        self._port = port
        self._address = address
        self._ser: Optional[serial.Serial] = None
        try:
            self._ser = serial.Serial(
                port=port,
                baudrate=baudrate,
                bytesize=serial.EIGHTBITS,
                parity=serial.PARITY_NONE,
                stopbits=serial.STOPBITS_ONE,
                timeout=1.0,
            )
            logger.info("PZEM-004T opened on %s @ %d baud", port, baudrate)
        except serial.SerialException as e:
            raise RuntimeError(
                f"Cannot open PZEM-004T on {port}: {e}. "
                "Check wiring and serial config."
            ) from e

    def _modbus_crc16(self, data: bytes) -> int:
        """Calculate Modbus CRC16."""
        crc = 0xFFFF
        for byte in data:
            crc ^= byte
            for _ in range(8):
                if crc & 0x0001:
                    crc = (crc >> 1) ^ 0xA001
                else:
                    crc >>= 1
        return crc

    def _read_registers(self, start: int, count: int) -> Optional[bytes]:
        """Read holding registers from the PZEM."""
        if self._ser is None:
            return None
        # Build Modbus RTU request: addr, func(0x04), start_hi, start_lo, count_hi, count_lo, crc
        request = struct.pack(">BBHH", self._address, 0x04, start, count)
        crc = self._modbus_crc16(request)
        request += struct.pack("<H", crc)

        self._ser.write(request)
        # Response: addr(1) + func(1) + byte_count(1) + data(count*2) + crc(2)
        expected = 3 + count * 2 + 2
        response = self._ser.read(expected)

        if len(response) < expected:
            return None
        return response

    def read(self) -> SensorReading:
        """Read voltage, current, power from PZEM-004T.

        Register map (input registers, func 0x04):
          0x0000: Voltage (0.1V)
          0x0001: Current low (0.001A)
          0x0002: Current high
          0x0003: Power low (0.1W)
          0x0004: Power high
        """
        try:
            response = self._read_registers(0x0000, 10)
            if response is None:
                return SensorReading(0, 0, success=False,
                                     error="No response from PZEM-004T")

            # Parse power (registers 3-4, 32-bit, 0.1W resolution)
            byte_count = response[2]
            data = response[3:3 + byte_count]
            if len(data) < 10:
                return SensorReading(0, 0, success=False,
                                     error="Incomplete PZEM response")

            power_low = struct.unpack(">H", data[6:8])[0]
            power_high = struct.unpack(">H", data[8:10])[0]
            power_w = (power_high * 65536 + power_low) * 0.1

            return SensorReading(
                total_power_w=power_w,
                solar_power_w=0.0,  # Solar is read by INA219 separately
            )
        except Exception as e:
            logger.error("PZEM read error: %s", e)
            return SensorReading(0, 0, success=False, error=str(e))

    def close(self) -> None:
        if self._ser and self._ser.is_open:
            self._ser.close()
            logger.info("PZEM-004T serial closed")
