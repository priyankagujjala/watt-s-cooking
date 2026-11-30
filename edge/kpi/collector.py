"""KPI instrumentation for edge-side metrics."""
import time
import logging
from typing import Dict, List, Optional
from dataclasses import dataclass, field

logger = logging.getLogger(__name__)


@dataclass
class FailoverSample:
    relay: str
    detect_to_actuate_ms: float
    reason: str
    ts: str
    network_was_down: bool


class KPICollector:
    """Collects edge-side KPI metrics."""

    def __init__(self) -> None:
        self._failover_samples: List[FailoverSample] = []
        self._command_rtts: List[float] = []
        self._outbox_sent: int = 0
        self._sensor_faults: int = 0

    def record_failover(
        self,
        relay: str,
        detected_ts: float,
        actuated_ts: float,
        reason: str,
        ts: str,
        network_down: bool,
    ) -> float:
        """Record a shed event and return detect_to_actuate_ms."""
        dt_ms = (actuated_ts - detected_ts) * 1000.0
        self._failover_samples.append(FailoverSample(
            relay=relay,
            detect_to_actuate_ms=dt_ms,
            reason=reason,
            ts=ts,
            network_was_down=network_down,
        ))
        logger.info(
            "KPI failover: %s %s in %.1f ms (network_down=%s)",
            relay, reason, dt_ms, network_down,
        )
        return dt_ms

    def record_command_rtt(self, rtt_ms: float) -> None:
        self._command_rtts.append(rtt_ms)

    def record_outbox_send(self) -> None:
        self._outbox_sent += 1

    def record_sensor_fault(self) -> None:
        self._sensor_faults += 1

    def get_failover_stats(self) -> Dict:
        samples = self._failover_samples
        if not samples:
            return {"count": 0, "last_ms": None, "avg_ms": None, "max_ms": None}
        times = [s.detect_to_actuate_ms for s in samples]
        return {
            "count": len(samples),
            "last_ms": round(times[-1], 1),
            "avg_ms": round(sum(times) / len(times), 1),
            "max_ms": round(max(times), 1),
        }

    def get_summary(self) -> Dict:
        return {
            "failover": self.get_failover_stats(),
            "command_rtts": len(self._command_rtts),
            "outbox_sent": self._outbox_sent,
            "sensor_faults": self._sensor_faults,
        }
