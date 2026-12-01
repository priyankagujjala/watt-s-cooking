# Cloud REST & WebSocket API Reference

Base URL (local dev): `http://localhost:3000`

All device-scoped endpoints accept an optional `?device_id=<id>` query parameter (defaults to `DEVICE_ID`, typically `pi-home-01`).

---

## Health

### `GET /health`
Returns service, PostgreSQL, and MQTT broker connectivity status.

**Response (`200 OK` or `503 Service Unavailable`)**
```json
{
  "ok": true,
  "db": "up",
  "mqtt": "up",
  "ts": "2026-12-01T15:00:00.000Z"
}
```

---

## Live State & History

### `GET /api/live`
Returns current device online status, latest telemetry reading, merged relay states with last actuation reason, and sync integrity state.

### `GET /api/readings?from=<ISO8601>&to=<ISO8601>&limit=<1..2000>`
Returns chronological telemetry readings (`items[]`) filtered by optional `from` / `to` UTC timestamps and `limit` (default `120`).

### `GET /api/relays`
Returns current state, last reason, last change timestamp, and `detect_to_actuate_ms` for `ac`, `ev_charger`, `water_heater`, and `lighting`.

### `GET /api/relay-events?limit=<1..500>`
Returns recent relay actuation events ordered newest-first.

### `GET /api/commands?limit=<1..200>`
Returns recent remote and simulator commands sent to the device (`cmd_id`, `type`, `payload`, `sent_at`, `acked_at`, `status`, `rtt_ms`).

---

## Remote Commands & Simulator Fault Injection

### `POST /api/commands`
**Auth:** Required — `Authorization: Bearer <API_TOKEN>`

Publishes a control command to `home/{device_id}/cmd` or a simulator fault-injection command to `home/{device_id}/sim` when `topic: "sim"`.

**Control Command Body**
```json
{
  "device_id": "pi-home-01",
  "type": "set_relay",
  "ttl_s": 300,
  "payload": { "relay": "water_heater", "state": false }
}
```
Supported `type` values: `set_relay` (rejects turning `lighting` off with `400`), `set_limits`, `set_tariff`, `clear_overrides`.

**Simulator Fault-Injection Body (`MOCK=true` on Edge)**
```json
{
  "device_id": "pi-home-01",
  "topic": "sim",
  "type": "network_cut",
  "payload": { "duration_s": 30 }
}
```
Supported `sim` types: `network_cut`, `spike_load`, `force_band`, `time_scale`.

**Response (`202 Accepted`)**
```json
{
  "ok": true,
  "cmd_id": "uuid",
  "device_id": "pi-home-01",
  "type": "set_relay",
  "status": "pending",
  "sent_at": "2026-12-01T15:00:00.000Z"
}
```

---

## Analytics & KPIs

### `GET /api/analytics/cost?days=14`
Returns total actual vs. baseline electricity cost (`INR`), daily stacked cost by ToU tariff band (`by_day[]`), and per-band breakdown (`by_band[]`).

### `GET /api/analytics/savings?days=14`
Returns Bonus KPIs: `cost_savings_pct`, `peak_reduction_pct`, `solar_self_consumption_pct`, plus `actual_cost_inr`, `baseline_cost_inr`, and `savings_inr`.

### `GET /api/analytics/forecast?days=14`
Returns hour-of-day averages (`hourly[]` for hours `00:00`–`23:00`), `today_actual_cost_inr`, `today_projected_cost_inr`, and `tomorrow_estimate_inr`.

### `GET /api/kpi`
Returns live system health & KPI metrics:
```json
{
  "device_id": "pi-home-01",
  "online": true,
  "failover": { "count": 28, "last_ms": 8.0, "avg_ms": 11.0, "max_ms": 15.0 },
  "latency": {
    "avg_rtt_ms": 14.0,
    "p95_rtt_ms": 14.0,
    "cmd_rtt_ms": 22,
    "history": [{ "ts": "15:15:00", "avg_rtt_ms": 14.0, "p95_rtt_ms": 14.0 }]
  },
  "sync": {
    "sent": 13,
    "received": 13,
    "duplicates_dropped": 3,
    "missing": 0,
    "backlog": 0,
    "last_contiguous_seq": 13,
    "highest_seq": 13
  }
}
```

---

## WebSocket (`/ws`)

Connect to `ws://localhost:3000/ws`. Every message is a JSON frame:
```json
{
  "type": "telemetry | relay_event | status | kpi",
  "ts": "2026-12-01T15:00:00.000Z",
  "data": {}
}
```
