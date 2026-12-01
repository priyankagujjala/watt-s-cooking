"""Configuration loader for the edge controller.

Reads config.yaml, resolves env-var placeholders, and merges with
environment overrides.
"""
import json
import os
import re
from pathlib import Path
from typing import Any, Dict, List

import yaml


_ENV_PATTERN = re.compile(r"\$\{(\w+)(?::-(.*?))?\}")


def _resolve_env(value: str) -> str:
    """Replace ${VAR:-default} placeholders with environment values."""
    def _replacer(m: re.Match) -> str:
        var_name = m.group(1)
        default = m.group(2) if m.group(2) is not None else ""
        return os.environ.get(var_name, default)
    return _ENV_PATTERN.sub(_replacer, value)


def _walk_resolve(obj: Any) -> Any:
    """Recursively resolve env vars in strings within a config dict."""
    if isinstance(obj, str):
        return _resolve_env(obj)
    if isinstance(obj, dict):
        return {k: _walk_resolve(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_walk_resolve(item) for item in obj]
    return obj


def load_config(config_path: str | None = None) -> Dict[str, Any]:
    """Load and return the merged configuration dictionary."""
    if config_path is None:
        config_path = os.environ.get(
            "EDGE_CONFIG",
            str(Path(__file__).parent / "config" / "config.yaml"),
        )
    with open(config_path) as f:
        raw = yaml.safe_load(f)
    config = _walk_resolve(raw)

    # Env overrides for key settings
    if "DEVICE_ID" in os.environ:
        config["device_id"] = os.environ["DEVICE_ID"]
    if "MOCK" in os.environ:
        config["mock"] = os.environ["MOCK"].lower() == "true"
    else:
        config["mock"] = True

    # Ensure numeric types
    for key in ("overload_limit_w", "peak_limit_w", "hysteresis_w",
                "min_on_s", "min_off_s", "tick_interval_s",
                "sensor_fault_threshold"):
        if key in config:
            config[key] = int(config[key])

    # Resolve profile-specific rated watts
    profile = config.get("profile", "bench")
    rated_key = f"rated_w_{profile}"
    for name, app in config.get("appliances", {}).items():
        app["rated_w"] = app.get(rated_key, app.get("rated_w_bench", 0))

    return config


def load_tariff(tariff_path: str | None = None) -> List[Dict[str, Any]]:
    """Load the ToU tariff schedule."""
    if tariff_path is None:
        tariff_path = str(
            Path(__file__).parent / "config" / "tariff.default.json"
        )
    with open(tariff_path) as f:
        return json.load(f)


def get_tariff_band(tariff: List[Dict[str, Any]], hour: int) -> str:
    """Return the tariff band name for a given hour (0-23)."""
    time_str = f"{hour:02d}:00"
    for entry in tariff:
        start = entry["start_time"]
        end = entry["end_time"]
        # Handle overnight bands (e.g., 22:00 to 06:00)
        if start > end:
            if time_str >= start or time_str < end:
                return entry["band"]
        else:
            if start <= time_str < end:
                return entry["band"]
    return "normal"
