"""Tests for the config loader."""
import json
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from edge.config_loader import load_config, load_tariff, get_tariff_band


def test_get_tariff_band_peak():
    tariff = [
        {"band": "off_peak", "start_time": "22:00", "end_time": "06:00", "price_per_kwh": 4},
        {"band": "normal", "start_time": "06:00", "end_time": "18:00", "price_per_kwh": 6},
        {"band": "peak", "start_time": "18:00", "end_time": "22:00", "price_per_kwh": 9},
    ]
    assert get_tariff_band(tariff, 19) == "peak"
    assert get_tariff_band(tariff, 18) == "peak"
    assert get_tariff_band(tariff, 21) == "peak"


def test_get_tariff_band_normal():
    tariff = [
        {"band": "off_peak", "start_time": "22:00", "end_time": "06:00", "price_per_kwh": 4},
        {"band": "normal", "start_time": "06:00", "end_time": "18:00", "price_per_kwh": 6},
        {"band": "peak", "start_time": "18:00", "end_time": "22:00", "price_per_kwh": 9},
    ]
    assert get_tariff_band(tariff, 12) == "normal"
    assert get_tariff_band(tariff, 6) == "normal"
    assert get_tariff_band(tariff, 17) == "normal"


def test_get_tariff_band_off_peak():
    tariff = [
        {"band": "off_peak", "start_time": "22:00", "end_time": "06:00", "price_per_kwh": 4},
        {"band": "normal", "start_time": "06:00", "end_time": "18:00", "price_per_kwh": 6},
        {"band": "peak", "start_time": "18:00", "end_time": "22:00", "price_per_kwh": 9},
    ]
    assert get_tariff_band(tariff, 23) == "off_peak"
    assert get_tariff_band(tariff, 0) == "off_peak"
    assert get_tariff_band(tariff, 3) == "off_peak"
    assert get_tariff_band(tariff, 22) == "off_peak"


def test_load_tariff():
    tariff = load_tariff(
        str(Path(__file__).resolve().parent.parent / "config" / "tariff.default.json")
    )
    assert len(tariff) == 3
    bands = {t["band"] for t in tariff}
    assert bands == {"off_peak", "normal", "peak"}
