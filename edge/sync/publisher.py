"""MQTT publisher with store-and-forward support.

Publishes live telemetry on the 'up' topic and replays unacked outbox
entries on reconnect via the 'sync' topic.
"""
import json
import logging
import random
import time
from typing import Any, Callable, Dict, List, Optional

logger = logging.getLogger(__name__)


class Publisher:
    """MQTT publisher with reconnect, backoff, and sync flush."""

    def __init__(
        self,
        device_id: str,
        mqtt_config: dict,
        on_command: Optional[Callable] = None,
        on_ack: Optional[Callable] = None,
        on_ping: Optional[Callable] = None,
        on_sim_command: Optional[Callable] = None,
    ):
        self._device_id = device_id
        self._config = mqtt_config
        self._client = None
        self._connected = False
        self._on_command = on_command
        self._on_ack = on_ack
        self._on_ping = on_ping
        self._on_sim_command = on_sim_command
        self._network_cut = False
        self._network_cut_until = 0.0
        self._reconnect_delay = float(mqtt_config.get("reconnect_min_s", 1))
        self._reconnect_min = float(mqtt_config.get("reconnect_min_s", 1))
        self._reconnect_max = float(mqtt_config.get("reconnect_max_s", 30))
        self._next_reconnect_at = 0.0

    @property
    def connected(self) -> bool:
        return self._connected and not self._network_cut

    def is_network_cut(self) -> bool:
        if self._network_cut and time.time() >= self._network_cut_until:
            self._network_cut = False
            logger.info("Network cut ended, will reconnect")
        return self._network_cut

    def simulate_network_cut(self, duration_s: float) -> None:
        """Simulate a network outage."""
        self._network_cut = True
        self._network_cut_until = time.time() + duration_s
        if self._client and self._connected:
            self._client.disconnect()
            self._connected = False
        logger.warning("Network cut simulated for %.0f seconds", duration_s)

    def connect(self) -> bool:
        """Attempt to connect to the MQTT broker. Non-blocking backoff. Returns success."""
        if self.is_network_cut():
            return False
        if time.time() < self._next_reconnect_at:
            return False
        try:
            import paho.mqtt.client as mqtt
            if hasattr(mqtt, "CallbackAPIVersion"):
                self._client = mqtt.Client(
                    callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
                    client_id=self._device_id,
                    clean_session=False,
                )
            else:
                self._client = mqtt.Client(
                    client_id=self._device_id,
                    clean_session=False,
                )

            # Set Last Will
            will_payload = json.dumps({
                "online": False,
                "ts": _utcnow(),
            })
            self._client.will_set(
                f"home/{self._device_id}/status",
                will_payload,
                qos=1,
                retain=True,
            )

            username = self._config.get("username")
            password = self._config.get("password")
            if username:
                self._client.username_pw_set(username, password)

            self._client.on_connect = self._on_connect
            self._client.on_disconnect = self._on_disconnect
            self._client.on_message = self._on_message

            host = self._config.get("host", "localhost")
            port = int(self._config.get("port", 1883))
            self._client.connect(host, port,
                                 keepalive=int(self._config.get("keepalive_s", 30)))
            self._client.loop_start()
            self._reconnect_delay = self._reconnect_min
            self._next_reconnect_at = 0.0
            return True
        except Exception as e:
            logger.error("MQTT connect failed: %s", e)
            self._schedule_backoff()
            return False

    def _on_connect(self, client: Any, userdata: Any, flags: Any, rc: Any, properties: Any = None) -> None:
        self._connected = True
        self._reconnect_delay = self._reconnect_min
        logger.info("MQTT connected (rc=%s)", rc)
        # Subscribe to incoming topics
        topics = [
            (f"home/{self._device_id}/ack", 1),
            (f"home/{self._device_id}/cmd", 1),
            (f"home/{self._device_id}/ping", 1),
            (f"home/{self._device_id}/sim", 1),
        ]
        client.subscribe(topics)
        # Publish online status
        self._publish_status(True)

    def _on_disconnect(self, client: Any, userdata: Any, *args: Any) -> None:
        self._connected = False
        self._schedule_backoff()
        logger.warning("MQTT disconnected (args=%s)", args)

    def _on_message(self, client: Any, userdata: Any, msg: Any) -> None:
        try:
            payload = json.loads(msg.payload.decode())
            topic = msg.topic
            if topic.endswith("/ack") and self._on_ack:
                self._on_ack(payload)
            elif topic.endswith("/cmd") and self._on_command:
                self._on_command(payload)
            elif topic.endswith("/ping") and self._on_ping:
                self._on_ping(payload)
            elif topic.endswith("/sim") and self._on_sim_command:
                self._on_sim_command(payload)
        except Exception as e:
            logger.error("Error processing message on %s: %s", msg.topic, e)

    def publish_envelope(self, device_id: str, seq: int, kind: str,
                         ts: str, data: dict, buffered: bool = False) -> bool:
        """Publish a single envelope on the 'up' topic."""
        if not self.connected:
            return False
        envelope = {
            "device_id": device_id,
            "seq": seq,
            "kind": kind,
            "ts": ts,
            "buffered": buffered,
            "data": data,
        }
        topic = f"home/{device_id}/up"
        try:
            info = self._client.publish(topic, json.dumps(envelope), qos=1)
            return info.rc == 0
        except Exception as e:
            logger.error("Publish failed: %s", e)
            return False

    def publish_sync_batch(self, device_id: str, items: List[dict]) -> bool:
        """Publish a sync batch of buffered envelopes."""
        if not self.connected or not items:
            return False
        batch = {
            "device_id": device_id,
            "from_seq": items[0]["seq"],
            "to_seq": items[-1]["seq"],
            "items": [
                {
                    "device_id": device_id,
                    "seq": item["seq"],
                    "kind": item["kind"],
                    "ts": item["ts"],
                    "buffered": True,
                    "data": item["data"],
                }
                for item in items
            ],
        }
        topic = f"home/{device_id}/sync"
        try:
            info = self._client.publish(topic, json.dumps(batch), qos=1)
            return info.rc == 0
        except Exception as e:
            logger.error("Sync batch publish failed: %s", e)
            return False

    def publish_cmd_ack(self, device_id: str, ack: dict) -> bool:
        """Publish a command acknowledgment."""
        if not self.connected:
            return False
        topic = f"home/{device_id}/cmd_ack"
        try:
            info = self._client.publish(topic, json.dumps(ack), qos=1)
            return info.rc == 0
        except Exception as e:
            logger.error("Cmd ack publish failed: %s", e)
            return False

    def publish_pong(self, device_id: str, ping: dict) -> bool:
        """Echo a ping back as a pong with edge timestamp."""
        if not self.connected:
            return False
        pong = {**ping, "edge_ts": _utcnow()}
        topic = f"home/{device_id}/pong"
        try:
            info = self._client.publish(topic, json.dumps(pong), qos=1)
            return info.rc == 0
        except Exception as e:
            logger.error("Pong publish failed: %s", e)
            return False

    def _publish_status(self, online: bool) -> None:
        if self._client:
            payload = json.dumps({"online": online, "ts": _utcnow()})
            self._client.publish(
                f"home/{self._device_id}/status",
                payload, qos=1, retain=True,
            )

    def _schedule_backoff(self) -> None:
        """Schedule next reconnect attempt with exponential backoff and jitter (non-blocking)."""
        jitter = random.uniform(0, self._reconnect_delay * 0.1)
        self._next_reconnect_at = time.time() + self._reconnect_delay + jitter
        self._reconnect_delay = min(
            self._reconnect_delay * 2, self._reconnect_max
        )

    def disconnect(self) -> None:
        if self._client:
            self._publish_status(False)
            self._client.loop_stop()
            self._client.disconnect()
            self._connected = False

    def loop_tick(self) -> None:
        """Call periodically to handle reconnection if needed."""
        if not self._connected and not self.is_network_cut():
            self.connect()


def _utcnow() -> str:
    """Return current UTC time as ISO 8601 string."""
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
