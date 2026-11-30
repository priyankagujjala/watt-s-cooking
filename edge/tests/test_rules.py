"""Tests for the rule engine (edge/engine/rules.py).

Required tests per Section 7:
- Overload shed order
- Peak limit lower than overload limit
- Hysteresis prevents flapping
- Min on/off times respected
- Lighting never shed
- Solar offset restores loads
- Override expiry
- Override cannot beat overload
- Sensor fault holds state (tested in test_main.py)
"""
import sys
from pathlib import Path

# Ensure edge package is importable
sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from edge.engine.rules import decide, Action

# Default test config (bench profile)
DEFAULT_CONFIG = {
    "overload_limit_w": 4000,
    "peak_limit_w": 2500,
    "hysteresis_w": 200,
    "min_on_s": 30,
    "min_off_s": 60,
    "appliances": {
        "ac": {"shed_order": 1, "sheddable": True, "rated_w": 100},
        "ev_charger": {"shed_order": 2, "sheddable": True, "rated_w": 60},
        "water_heater": {"shed_order": 3, "sheddable": True, "rated_w": 100},
        "lighting": {"shed_order": None, "sheddable": False, "rated_w": 40},
    },
}

ALL_ON = {"ac": True, "ev_charger": True, "water_heater": True, "lighting": True}
NOW = 1000000.0  # arbitrary base time
LONG_AGO = NOW - 3600  # well past min_on and min_off


def test_no_action_under_limit():
    """Under the limit: no actions needed."""
    actions = decide(
        total_power_w=2000, solar_power_w=0, tariff_band="normal",
        relay_states=ALL_ON, overrides={},
        last_change_ts={k: LONG_AGO for k in ALL_ON},
        config=DEFAULT_CONFIG, now=NOW,
    )
    assert actions == []


def test_overload_shed_order():
    """Overload sheds in order: ac first, then ev_charger, then water_heater."""
    # Net load 5000 > overload limit 4000
    actions = decide(
        total_power_w=5000, solar_power_w=0, tariff_band="normal",
        relay_states=ALL_ON, overrides={},
        last_change_ts={k: LONG_AGO for k in ALL_ON},
        config=DEFAULT_CONFIG, now=NOW,
    )
    shed_names = [a.relay for a in actions if not a.state]
    assert shed_names[0] == "ac"
    for a in actions:
        assert a.reason == "overload"
        assert a.state is False


def test_peak_limit_lower():
    """Peak tariff uses a lower limit than overload."""
    # 3000W with peak limit 2500 should shed; with overload limit 4000 would not
    actions_peak = decide(
        total_power_w=3000, solar_power_w=0, tariff_band="peak",
        relay_states=ALL_ON, overrides={},
        last_change_ts={k: LONG_AGO for k in ALL_ON},
        config=DEFAULT_CONFIG, now=NOW,
    )
    actions_normal = decide(
        total_power_w=3000, solar_power_w=0, tariff_band="normal",
        relay_states=ALL_ON, overrides={},
        last_change_ts={k: LONG_AGO for k in ALL_ON},
        config=DEFAULT_CONFIG, now=NOW,
    )
    assert len(actions_peak) > 0, "Peak should trigger shedding at 3000W"
    assert len(actions_normal) == 0, "Normal should not shed at 3000W"
    for a in actions_peak:
        assert a.reason == "peak"


def test_hysteresis_prevents_flapping():
    """Restore requires load + rated_w <= limit - hysteresis."""
    # Relay is off, net load is limit - 1 (just barely under)
    # With hysteresis 200, restore needs load + rated_w <= limit - 200
    config = {**DEFAULT_CONFIG}
    off_states = {**ALL_ON, "ac": False}
    limit_w = config["overload_limit_w"]  # 4000
    # net_load = 3950 → 3950 + 100 = 4050 > 4000 - 200 = 3800 → no restore
    actions = decide(
        total_power_w=3950, solar_power_w=0, tariff_band="normal",
        relay_states=off_states, overrides={},
        last_change_ts={k: LONG_AGO for k in off_states},
        config=config, now=NOW,
    )
    restore_actions = [a for a in actions if a.state and a.relay == "ac"]
    assert len(restore_actions) == 0, "Hysteresis should prevent restore"

    # net_load = 3600 → 3600 + 100 = 3700 <= 4000 - 200 = 3800 → restore OK
    actions2 = decide(
        total_power_w=3600, solar_power_w=0, tariff_band="normal",
        relay_states=off_states, overrides={},
        last_change_ts={k: LONG_AGO for k in off_states},
        config=config, now=NOW,
    )
    restore_actions2 = [a for a in actions2 if a.state and a.relay == "ac"]
    assert len(restore_actions2) > 0, "Should restore when under hysteresis threshold"


def test_min_on_time_respected():
    """Cannot shed a relay that hasn't been on for min_on_s."""
    # ac was turned on just 10 seconds ago (min_on_s is 30)
    recent = {k: LONG_AGO for k in ALL_ON}
    recent["ac"] = NOW - 10  # only 10 seconds ago

    actions = decide(
        total_power_w=5000, solar_power_w=0, tariff_band="normal",
        relay_states=ALL_ON, overrides={},
        last_change_ts=recent,
        config=DEFAULT_CONFIG, now=NOW,
    )
    # ac should NOT be shed (too recently turned on)
    ac_actions = [a for a in actions if a.relay == "ac"]
    assert len(ac_actions) == 0 or all(a.state for a in ac_actions), \
        "ac should not be shed (min_on_s not met)"
    # ev_charger should be shed instead (it's next in priority and was on long enough)
    ev_actions = [a for a in actions if a.relay == "ev_charger" and not a.state]
    assert len(ev_actions) > 0, "ev_charger should be shed instead"


def test_min_off_time_respected():
    """Cannot restore a relay that hasn't been off for min_off_s."""
    off_states = {**ALL_ON, "ac": False}
    recent = {k: LONG_AGO for k in ALL_ON}
    recent["ac"] = NOW - 10  # turned off only 10 seconds ago

    actions = decide(
        total_power_w=2000, solar_power_w=0, tariff_band="normal",
        relay_states=off_states, overrides={},
        last_change_ts=recent,
        config=DEFAULT_CONFIG, now=NOW,
    )
    ac_restore = [a for a in actions if a.relay == "ac" and a.state]
    assert len(ac_restore) == 0, "ac should not restore (min_off_s not met)"


def test_lighting_never_shed():
    """Lighting must never appear in shed actions, no matter the load."""
    actions = decide(
        total_power_w=99999, solar_power_w=0, tariff_band="peak",
        relay_states=ALL_ON, overrides={},
        last_change_ts={k: LONG_AGO for k in ALL_ON},
        config=DEFAULT_CONFIG, now=NOW,
    )
    lighting_shed = [a for a in actions if a.relay == "lighting" and not a.state]
    assert len(lighting_shed) == 0, "Lighting must NEVER be shed"


def test_solar_offset_restores_loads():
    """Solar production reduces net load, allowing restoration."""
    off_states = {**ALL_ON, "ac": False, "ev_charger": False}
    # Total = 3000, solar = 0 → net = 3000, limit = 4000
    # 3000 + 100 (ac rated) = 3100 <= 3800 (4000-200) → should restore ac
    actions = decide(
        total_power_w=3000, solar_power_w=0, tariff_band="normal",
        relay_states=off_states, overrides={},
        last_change_ts={k: LONG_AGO for k in off_states},
        config=DEFAULT_CONFIG, now=NOW,
    )
    # Restore in reverse shed order: water_heater first (already on), then ev_charger, then ac
    restore_relays = [a.relay for a in actions if a.state]
    assert "ev_charger" in restore_relays or "ac" in restore_relays

    # Now with high solar: total = 5000, solar = 3000 → net = 2000
    # 2000 + 60 (ev) = 2060 <= 3800 → restore ev_charger
    # 2060 + 100 (ac) = 2160 <= 3800 → restore ac too
    actions2 = decide(
        total_power_w=5000, solar_power_w=3000, tariff_band="normal",
        relay_states=off_states, overrides={},
        last_change_ts={k: LONG_AGO for k in off_states},
        config=DEFAULT_CONFIG, now=NOW,
    )
    restore_relays2 = [a.relay for a in actions2 if a.state]
    assert "ev_charger" in restore_relays2
    assert "ac" in restore_relays2


def test_override_expiry():
    """Expired overrides should not affect decisions."""
    # Override says "keep ac off" but it expired
    overrides = {"ac": {"state": False, "expires_at": NOW - 100}}
    off_states = {**ALL_ON, "ac": False}

    actions = decide(
        total_power_w=2000, solar_power_w=0, tariff_band="normal",
        relay_states=off_states, overrides=overrides,
        last_change_ts={k: LONG_AGO for k in off_states},
        config=DEFAULT_CONFIG, now=NOW,
    )
    # Expired override should not block restore
    ac_restore = [a for a in actions if a.relay == "ac" and a.state]
    assert len(ac_restore) > 0, "Expired override should not block restore"


def test_override_cannot_beat_overload():
    """Manual override to keep relay on cannot override overload shedding."""
    # Override says "keep ac on" but we're in overload
    overrides = {"ac": {"state": True, "expires_at": NOW + 1000}}

    actions = decide(
        total_power_w=5000, solar_power_w=0, tariff_band="normal",
        relay_states=ALL_ON, overrides=overrides,
        last_change_ts={k: LONG_AGO for k in ALL_ON},
        config=DEFAULT_CONFIG, now=NOW,
    )
    ac_shed = [a for a in actions if a.relay == "ac" and not a.state]
    assert len(ac_shed) > 0, "Safety (overload) must beat manual override"


def test_override_cannot_turn_lighting_off():
    """Even a manual override cannot turn lighting off."""
    overrides = {"lighting": {"state": False, "expires_at": NOW + 1000}}

    actions = decide(
        total_power_w=2000, solar_power_w=0, tariff_band="normal",
        relay_states=ALL_ON, overrides=overrides,
        last_change_ts={k: LONG_AGO for k in ALL_ON},
        config=DEFAULT_CONFIG, now=NOW,
    )
    lighting_off = [a for a in actions if a.relay == "lighting" and not a.state]
    assert len(lighting_off) == 0, "Override cannot turn off lighting"


def test_restore_order_is_reverse_shed():
    """Restore happens in reverse shed order: water_heater, ev_charger, ac."""
    off_states = {"ac": False, "ev_charger": False, "water_heater": False, "lighting": True}

    actions = decide(
        total_power_w=1000, solar_power_w=0, tariff_band="normal",
        relay_states=off_states, overrides={},
        last_change_ts={k: LONG_AGO for k in off_states},
        config=DEFAULT_CONFIG, now=NOW,
    )
    restore_relays = [a.relay for a in actions if a.state]
    # water_heater should come before ev_charger, which comes before ac
    if len(restore_relays) >= 2:
        wh_idx = restore_relays.index("water_heater") if "water_heater" in restore_relays else 999
        ev_idx = restore_relays.index("ev_charger") if "ev_charger" in restore_relays else 999
        ac_idx = restore_relays.index("ac") if "ac" in restore_relays else 999
        assert wh_idx < ev_idx, "water_heater should restore before ev_charger"
        assert ev_idx < ac_idx, "ev_charger should restore before ac"
