"""Rule engine — pure decision logic for load shedding and restoration.

The core function `decide()` is a pure function: it takes the current state
and config, and returns a list of Actions. No I/O inside.
"""
from dataclasses import dataclass
from typing import Dict, List, Optional


@dataclass
class Action:
    """An action the engine wants the controller to take."""
    relay: str
    state: bool          # True = on, False = off
    reason: str          # overload, peak, restore, manual, command, sensor_fault, startup


def decide(
    total_power_w: float,
    solar_power_w: float,
    tariff_band: str,
    relay_states: Dict[str, bool],
    overrides: Dict[str, dict],   # relay -> {state: bool, expires_at: float}
    last_change_ts: Dict[str, float],  # relay -> timestamp of last change
    config: dict,
    now: float,                   # current time as unix timestamp
) -> List[Action]:
    """Decide which relays to shed or restore.

    Returns a list of Action objects. The caller is responsible for
    executing them and recording events.
    """
    actions: List[Action] = []
    appliances = config.get("appliances", {})
    overload_limit_w = config.get("overload_limit_w", 4000)
    peak_limit_w = config.get("peak_limit_w", 2500)
    hysteresis_w = config.get("hysteresis_w", 200)
    min_on_s = config.get("min_on_s", 30)
    min_off_s = config.get("min_off_s", 60)

    # Determine effective limit
    limit_w = peak_limit_w if tariff_band == "peak" else overload_limit_w

    # Net load = total consumption minus solar offset (floor at 0)
    net_load_w = max(0.0, total_power_w - solar_power_w)

    # Build shed-ordered list of sheddable relays
    shed_order = sorted(
        [(name, info) for name, info in appliances.items()
         if info.get("sheddable", False)],
        key=lambda x: x[1].get("shed_order", 999),
    )

    # --- SHED PHASE ---
    # If net load exceeds the limit, shed relays in priority order
    if net_load_w > limit_w:
        reason = "peak" if tariff_band == "peak" else "overload"
        for name, info in shed_order:
            if net_load_w <= limit_w:
                break
            if not relay_states.get(name, False):
                continue  # already off

            # Check active override — but overload overrides manual
            override = overrides.get(name)
            if override and override.get("state") is True:
                # Manual override says "keep on", but safety beats commands
                if reason == "overload" or reason == "peak":
                    pass  # proceed with shedding — safety wins
                # note: we always shed for peak and overload regardless of overrides

            # Check min_on_s
            last_ts = last_change_ts.get(name, 0.0)
            if relay_states.get(name, False) and (now - last_ts) < min_on_s:
                continue  # hasn't been on long enough

            actions.append(Action(relay=name, state=False, reason=reason))
            # Estimate new net load after shedding this appliance
            net_load_w -= info.get("rated_w", 0)

    # --- RESTORE PHASE ---
    # Restore relays in reverse shed order if there's headroom
    else:
        restore_order = list(reversed(shed_order))
        for name, info in restore_order:
            if relay_states.get(name, True):
                continue  # already on

            # Check active override — if override says "keep off", respect it
            override = overrides.get(name)
            if override and override.get("state") is False:
                if override.get("expires_at", 0) > now:
                    continue  # manual override still active

            # Check min_off_s
            last_ts = last_change_ts.get(name, 0.0)
            if not relay_states.get(name, True) and (now - last_ts) < min_off_s:
                continue  # hasn't been off long enough

            rated_w = info.get("rated_w", 0)
            # Restore only if adding this load stays within limit minus hysteresis
            if net_load_w + rated_w <= limit_w - hysteresis_w:
                actions.append(Action(relay=name, state=True, reason="restore"))
                net_load_w += rated_w

    # --- OVERRIDE APPLICATION (non-safety) ---
    # Apply unexpired overrides that don't conflict with shed actions
    shed_relays = {a.relay for a in actions if not a.state}
    for name, override in overrides.items():
        if name == "lighting" and override.get("state") is False:
            continue  # Lighting can NEVER be turned off
        if override.get("expires_at", 0) <= now:
            continue  # expired
        if name in shed_relays:
            continue  # safety takes priority
        desired = override.get("state")
        if desired is not None and relay_states.get(name) != desired:
            # Don't duplicate an action we already emitted
            already_acted = any(a.relay == name for a in actions)
            if not already_acted:
                actions.append(Action(
                    relay=name,
                    state=desired,
                    reason="manual",
                ))

    return actions
