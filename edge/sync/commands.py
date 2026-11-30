"""Command handler for cloud-to-edge commands."""
import json
import logging
import time
from datetime import datetime, timezone
from typing import Any, Callable, Dict, Optional

logger = logging.getLogger(__name__)


def _utcnow() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class CommandHandler:
    """Processes incoming commands from the cloud."""

    def __init__(
        self,
        config: dict,
        relay_bank: Any,
        outbox: Any,
        set_override: Callable,
        update_limits: Callable,
        update_tariff: Callable,
        clear_overrides: Callable,
    ):
        self._config = config
        self._relay_bank = relay_bank
        self._outbox = outbox
        self._set_override = set_override
        self._update_limits = update_limits
        self._update_tariff = update_tariff
        self._clear_overrides = clear_overrides

    def handle(self, payload: dict) -> dict:
        """Handle a command and return the ack payload."""
        cmd_id = payload.get("cmd_id", "unknown")
        cmd_type = payload.get("type", "unknown")
        sent_ts = payload.get("sent_ts", "")
        ttl_s = payload.get("ttl_s", 300)
        received_ts = _utcnow()

        # Check TTL
        if sent_ts:
            try:
                sent_dt = datetime.fromisoformat(sent_ts.replace("Z", "+00:00"))
                age_s = (datetime.now(timezone.utc) - sent_dt).total_seconds()
                if age_s > ttl_s:
                    return _ack(cmd_id, "rejected", "expired", sent_ts, received_ts)
            except (ValueError, TypeError):
                pass

        cmd_payload = payload.get("payload", {})

        try:
            if cmd_type == "set_relay":
                return self._handle_set_relay(
                    cmd_id, cmd_payload, sent_ts, received_ts
                )
            elif cmd_type == "set_limits":
                return self._handle_set_limits(
                    cmd_id, cmd_payload, sent_ts, received_ts
                )
            elif cmd_type == "set_tariff":
                return self._handle_set_tariff(
                    cmd_id, cmd_payload, sent_ts, received_ts
                )
            elif cmd_type == "clear_overrides":
                return self._handle_clear_overrides(
                    cmd_id, sent_ts, received_ts
                )
            else:
                return _ack(cmd_id, "rejected", f"unknown type: {cmd_type}",
                            sent_ts, received_ts)
        except Exception as e:
            logger.error("Command %s failed: %s", cmd_id, e)
            return _ack(cmd_id, "rejected", str(e), sent_ts, received_ts)

    def _handle_set_relay(self, cmd_id: str, payload: dict,
                          sent_ts: str, received_ts: str) -> dict:
        relay = payload.get("relay")
        state = payload.get("state")

        if relay == "lighting" and state is False:
            return _ack(cmd_id, "rejected", "cannot turn off lighting",
                        sent_ts, received_ts)

        ttl_s = payload.get("ttl_s", 300)
        expires_at = time.time() + ttl_s
        self._set_override(relay, state, expires_at)

        applied_ts = _utcnow()
        return _ack(cmd_id, "applied", None, sent_ts, received_ts, applied_ts)

    def _handle_set_limits(self, cmd_id: str, payload: dict,
                           sent_ts: str, received_ts: str) -> dict:
        self._update_limits(payload)
        applied_ts = _utcnow()
        return _ack(cmd_id, "applied", None, sent_ts, received_ts, applied_ts)

    def _handle_set_tariff(self, cmd_id: str, payload: dict,
                           sent_ts: str, received_ts: str) -> dict:
        self._update_tariff(payload)
        applied_ts = _utcnow()
        return _ack(cmd_id, "applied", None, sent_ts, received_ts, applied_ts)

    def _handle_clear_overrides(self, cmd_id: str,
                                sent_ts: str, received_ts: str) -> dict:
        self._clear_overrides()
        applied_ts = _utcnow()
        return _ack(cmd_id, "applied", None, sent_ts, received_ts, applied_ts)


def _ack(cmd_id: str, status: str, reason: Optional[str],
         sent_ts: str, received_ts: str,
         applied_ts: Optional[str] = None) -> dict:
    ack = {
        "cmd_id": cmd_id,
        "status": status,
        "sent_ts": sent_ts,
        "received_ts": received_ts,
    }
    if reason:
        ack["reason"] = reason
    if applied_ts:
        ack["applied_ts"] = applied_ts
    return ack
