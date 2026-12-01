"""Edge controller — main entry point.

Runs the sensor → rule engine → relay → outbox → publish loop.
"""
import json
import logging
import os
import signal
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, Optional

# Ensure the edge package is importable
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from edge.config_loader import load_config, load_tariff, get_tariff_band
from edge.hal import create_sensor_reader, create_relay_bank
from edge.hal.mock import MockSensorReader
from edge.engine.rules import decide, Action
from edge.sync.outbox import Outbox
from edge.sync.publisher import Publisher
from edge.sync.commands import CommandHandler
from edge.simulator.household import HouseholdSimulator
from edge.kpi.collector import KPICollector

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(name)s] %(levelname)s %(message)s",
)
logger = logging.getLogger("edge.main")


def _utcnow() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class EdgeController:
    """Main edge controller orchestrating all subsystems."""

    def __init__(self, config: dict) -> None:
        self.config = config
        self.device_id = config.get("device_id", "pi-home-01")
        self.running = False

        # HAL
        hw_config = config.get("hardware", {})
        self.sensor = create_sensor_reader(hw_config)
        self.relays = create_relay_bank(hw_config)

        # Simulator (only if MOCK)
        self.simulator: Optional[HouseholdSimulator] = None
        if config.get("mock", True) and isinstance(self.sensor, MockSensorReader):
            self.simulator = HouseholdSimulator(
                sensor=self.sensor,
                appliances=config.get("appliances", {}),
            )

        # Outbox
        db_path = config.get("db_path", "./data/edge.db")
        self.outbox = Outbox(db_path)

        # Load tariff into KV cache on first run
        self.tariff = load_tariff()
        cached = self.outbox.kv_get("tariff")
        if cached is None:
            self.outbox.kv_set("tariff", json.dumps(self.tariff))
        else:
            self.tariff = json.loads(cached)

        # State tracking
        self.overrides: Dict[str, dict] = {}
        self.last_change_ts: Dict[str, float] = {}
        self.sensor_fault_count = 0
        self.sensor_fault_active = False
        self.last_reading = None
        self._was_connected = False
        self._last_sync_attempt_ts = 0.0
        self._sync_cursor_seq = 0

        # KPI
        self.kpi = KPICollector()

        # Publisher (connect later)
        self.publisher = Publisher(
            device_id=self.device_id,
            mqtt_config=config.get("mqtt", {}),
            on_command=self._on_command,
            on_ack=self._on_ack,
            on_ping=self._on_ping,
            on_sim_command=self._on_sim_command,
        )

        # Command handler
        self.cmd_handler = CommandHandler(
            config=config,
            relay_bank=self.relays,
            outbox=self.outbox,
            set_override=self._set_override,
            update_limits=self._update_limits,
            update_tariff=self._update_tariff,
            clear_overrides=self._clear_overrides,
        )

    def _set_override(self, relay: str, state: bool, expires_at: float) -> None:
        self.overrides[relay] = {"state": state, "expires_at": expires_at}

    def _update_limits(self, payload: dict) -> None:
        if "overload_limit_w" in payload:
            self.config["overload_limit_w"] = int(payload["overload_limit_w"])
        if "peak_limit_w" in payload:
            self.config["peak_limit_w"] = int(payload["peak_limit_w"])
        self.outbox.kv_set("limits", json.dumps({
            "overload_limit_w": self.config["overload_limit_w"],
            "peak_limit_w": self.config["peak_limit_w"],
        }))

    def _update_tariff(self, payload: dict) -> None:
        if "bands" in payload:
            self.tariff = payload["bands"]
            self.outbox.kv_set("tariff", json.dumps(self.tariff))

    def _clear_overrides(self) -> None:
        self.overrides.clear()

    def _on_command(self, payload: dict) -> None:
        logger.info("Received command: %s", payload.get("cmd_id"))
        ack = self.cmd_handler.handle(payload)
        self.publisher.publish_cmd_ack(self.device_id, ack)
        if ack.get("sent_ts") and ack.get("applied_ts"):
            try:
                sent_dt = datetime.fromisoformat(ack["sent_ts"].replace("Z", "+00:00"))
                app_dt = datetime.fromisoformat(ack["applied_ts"].replace("Z", "+00:00"))
                self.kpi.record_command_rtt((app_dt - sent_dt).total_seconds() * 1000.0)
            except (ValueError, TypeError):
                pass

    def _on_ack(self, payload: dict) -> None:
        up_to = payload.get("up_to_seq", 0)
        count = self.outbox.ack_up_to(up_to)
        if up_to > self._sync_cursor_seq:
            self._sync_cursor_seq = up_to
        logger.info("Acked up to seq %d (%d rows)", up_to, count)

    def _on_ping(self, payload: dict) -> None:
        self.publisher.publish_pong(self.device_id, payload)

    def _on_sim_command(self, payload: dict) -> None:
        if not self.config.get("mock", True):
            logger.warning("Ignoring sim command in non-mock mode")
            return
        cmd_type = payload.get("type")
        if cmd_type == "network_cut" and self.simulator:
            duration = payload.get("duration_s", 30)
            self.publisher.simulate_network_cut(duration)
        elif cmd_type == "spike_load" and self.simulator:
            self.simulator.inject_spike(
                payload.get("watts", 1500),
                payload.get("duration_s", 20),
            )
        elif cmd_type == "force_band" and self.simulator:
            self.simulator.force_band(
                payload.get("band", "peak"),
                payload.get("duration_s", 60),
            )
        elif cmd_type == "time_scale" and self.simulator:
            self.simulator.time_scale = payload.get("value", 1)
        else:
            logger.warning("Unknown sim command: %s", cmd_type)

    def tick(self) -> None:
        """One iteration of the control loop."""
        now = time.time()

        # Update simulator if present
        if self.simulator:
            relay_states = self.relays.get_states()
            self.simulator.update(relay_states)

        # Read sensors
        reading = self.sensor.read()
        if not reading.success:
            self.sensor_fault_count += 1
            self.kpi.record_sensor_fault()
            threshold = self.config.get("sensor_fault_threshold", 3)
            if self.sensor_fault_count >= threshold and not self.sensor_fault_active:
                self.sensor_fault_active = True
                logger.error("Sensor fault threshold (%d) reached, holding states", threshold)
                ts = _utcnow()
                event_data = {
                    "relay": "all",
                    "state": True,
                    "reason": "sensor_fault",
                    "detected_ts": ts,
                    "actuated_ts": ts,
                    "detect_to_actuate_ms": 0.0,
                }
                seq = self.outbox.append("relay_event", ts, event_data)
                self.publisher.publish_envelope(
                    self.device_id, seq, "relay_event", ts, event_data,
                )
                self.kpi.record_outbox_send()
            return
        self.sensor_fault_count = 0
        self.sensor_fault_active = False
        self.last_reading = reading

        # Determine tariff band
        if self.simulator and self.simulator.get_forced_band():
            tariff_band = self.simulator.get_forced_band()
        else:
            sim_hour = self.simulator.sim_hour() if self.simulator else datetime.now().hour
            tariff_band = get_tariff_band(self.tariff, int(sim_hour))

        relay_states = self.relays.get_states()
        limit_w = (
            self.config["peak_limit_w"]
            if tariff_band == "peak"
            else self.config["overload_limit_w"]
        )
        net_load_w = max(0.0, reading.total_power_w - reading.solar_power_w)

        # Clean expired overrides
        self.overrides = {
            k: v for k, v in self.overrides.items()
            if v.get("expires_at", 0) > now
        }

        # Run rule engine
        detect_time = time.time()
        actions = decide(
            total_power_w=reading.total_power_w,
            solar_power_w=reading.solar_power_w,
            tariff_band=tariff_band,
            relay_states=relay_states,
            overrides=self.overrides,
            last_change_ts=self.last_change_ts,
            config=self.config,
            now=now,
        )

        # Execute actions
        for action in actions:
            try:
                self.relays.set_relay(action.relay, action.state)
                actuate_time = time.time()
                self.last_change_ts[action.relay] = actuate_time

                # Record KPI
                dt_ms = self.kpi.record_failover(
                    relay=action.relay,
                    detected_ts=detect_time,
                    actuated_ts=actuate_time,
                    reason=action.reason,
                    ts=_utcnow(),
                    network_down=not self.publisher.connected,
                )

                # Write relay event to outbox
                event_data = {
                    "relay": action.relay,
                    "state": action.state,
                    "reason": action.reason,
                    "detected_ts": datetime.fromtimestamp(
                        detect_time, tz=timezone.utc
                    ).strftime("%Y-%m-%dT%H:%M:%SZ"),
                    "actuated_ts": datetime.fromtimestamp(
                        actuate_time, tz=timezone.utc
                    ).strftime("%Y-%m-%dT%H:%M:%SZ"),
                    "detect_to_actuate_ms": round(dt_ms, 1),
                }
                ts = _utcnow()
                seq = self.outbox.append("relay_event", ts, event_data)
                self.publisher.publish_envelope(
                    self.device_id, seq, "relay_event", ts, event_data,
                )
                self.kpi.record_outbox_send()

            except ValueError as e:
                logger.error("Cannot execute action %s: %s", action, e)

        # Write telemetry to outbox
        relay_states = self.relays.get_states()  # re-read after actions
        telemetry = {
            "total_power_w": round(reading.total_power_w, 1),
            "solar_power_w": round(reading.solar_power_w, 1),
            "net_load_w": round(net_load_w, 1),
            "tariff_band": tariff_band,
            "limit_w": limit_w,
            "relays": relay_states,
        }
        ts = _utcnow()
        seq = self.outbox.append("telemetry", ts, telemetry)
        self.publisher.publish_envelope(
            self.device_id, seq, "telemetry", ts, telemetry,
        )
        self.kpi.record_outbox_send()

        # Flush sync backlog on reconnect or periodically for unacked backlog
        is_connected = self.publisher.connected
        if is_connected:
            if not self._was_connected:
                # Just reconnected: reset sync cursor so all unacked rows get flushed
                self._sync_cursor_seq = 0
            self._flush_sync(current_live_seq=seq)
        self._was_connected = is_connected

        # Periodic pruning (every 100 ticks ~ 100s)
        if seq % 100 == 0:
            pruned = self.outbox.prune()
            if pruned > 0:
                logger.info("Pruned %d old acked outbox rows", pruned)

    def _flush_sync(self, current_live_seq: int) -> None:
        """Send unacked outbox entries (prior to current live tick) as sync batches."""
        now = time.time()
        # On reconnect (_sync_cursor_seq == 0), flush immediately; otherwise wait 5s between retries
        if self._sync_cursor_seq > 0 and (now - self._last_sync_attempt_ts) < 5.0:
            return
        cursor = 0 if (now - self._last_sync_attempt_ts) >= 5.0 else self._sync_cursor_seq
        while True:
            unacked = self.outbox.get_unacked(limit=200, min_seq=cursor + 1)
            batch = [item for item in unacked if item["seq"] < current_live_seq]
            if not batch:
                break
            sent = self.publisher.publish_sync_batch(self.device_id, batch)
            if not sent:
                break
            self._last_sync_attempt_ts = now
            cursor = batch[-1]["seq"]
            self._sync_cursor_seq = cursor
            if len(unacked) < 200:
                break

    def run(self) -> None:
        """Main control loop."""
        self.running = True
        logger.info("Edge controller starting (device=%s, mock=%s)",
                     self.device_id, self.config.get("mock", True))

        # Try to connect (non-blocking, will retry in tick)
        self.publisher.connect()

        tick_interval = self.config.get("tick_interval_s", 1)
        try:
            while self.running:
                start = time.time()
                try:
                    self.publisher.loop_tick()
                    self.tick()
                except Exception as e:
                    logger.error("Tick error: %s", e, exc_info=True)
                elapsed = time.time() - start
                sleep_time = max(0, tick_interval - elapsed)
                if sleep_time > 0:
                    time.sleep(sleep_time)
        except KeyboardInterrupt:
            logger.info("Interrupted")
        finally:
            self.stop()

    def stop(self) -> None:
        self.running = False
        self.publisher.disconnect()
        self.outbox.close()
        self.sensor.close()
        self.relays.close()
        logger.info("Edge controller stopped")


def main() -> None:
    config = load_config()
    controller = EdgeController(config)

    def _signal_handler(sig, frame):
        logger.info("Signal %s received, stopping...", sig)
        controller.running = False

    signal.signal(signal.SIGINT, _signal_handler)
    signal.signal(signal.SIGTERM, _signal_handler)

    controller.run()


if __name__ == "__main__":
    main()
