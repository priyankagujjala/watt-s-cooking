# System Contracts (`watt-s-cooking`)

> **Shared Source of Truth** for Edge (Python), Cloud (Node.js), and Dashboard (React).  
> Finalized from Section 6 of the execution plan. Changes to this file require agreement from both Edge and Cloud maintainers.

---

## General Conventions

- **Timestamps:** ISO 8601 UTC strings (e.g., `"2026-12-01T18:30:00Z"`).
- **Units:**
  - Power: **watts** (`W`)
  - Energy: **kilowatt-hours** (`kWh`)
  - Prices / Tariffs: **INR per kWh** (`INR/kWh`)
  - Durations / Latencies: seconds (`_s`) or milliseconds (`_ms`) as indicated by field names
- **Device Identity:** `device_id` defaults to `"pi-home-01"`.
- **Sequence Numbers:** Every edge-to-cloud message (`telemetry` and `relay_event`) carries a monotonically increasing `seq` integer assigned by the edge outbox. Cloud ingest must be idempotent on `(device_id, seq)`.

---

## 1. MQTT Topics

All MQTT topics use **QoS 1** unless noted otherwise. `{id}` corresponds to the `device_id` (e.g., `pi-home-01`).

| Topic | Direction | Purpose | Notes |
|---|---|---|---|
| `home/{id}/up` | edge → cloud | Live envelopes (`telemetry`, `relay_event`) | Real-time stream |
| `home/{id}/sync` | edge → cloud | Backlog batches after reconnect | Store-and-forward flush |
| `home/{id}/ack` | cloud → edge | Cumulative acknowledgment | `{"up_to_seq": n, "ts": "..."}` |
| `home/{id}/cmd` | cloud → edge | Remote control & config commands | See Section 3 |
| `home/{id}/cmd_ack` | edge → cloud | Command execution result with timestamps | See Section 3 |
| `home/{id}/ping` | cloud → edge | Latency probe | `{"id": "...", "sent_ts": "..."}` |
| `home/{id}/pong` | edge → cloud | Echo of ping plus `edge_ts` | Latency measurement |
| `home/{id}/status` | edge → cloud | Device presence (retained; also MQTT Last Will) | `{"online": bool, "ts": "..."}` |
| `home/{id}/sim` | cloud → edge | Simulator-only fault injection | Honored **only** when `MOCK=true` |

---

## 2. Envelope Format (Edge → Cloud)

Used on `home/{id}/up` and as items inside `home/{id}/sync` batches. `seq` is **one shared counter** across both `telemetry` and `relay_event` kinds, assigned by the edge outbox.

### 2.1 Telemetry Envelope (`kind: "telemetry"`)

```json
{
  "device_id": "pi-home-01",
  "seq": 1042,
  "kind": "telemetry",
  "ts": "2026-12-01T18:30:00Z",
  "buffered": false,
  "data": {
    "total_power_w": 3200,
    "solar_power_w": 450,
    "net_load_w": 2750,
    "tariff_band": "peak",
    "limit_w": 2500,
    "relays": {
      "water_heater": true,
      "ev_charger": false,
      "ac": true,
      "lighting": true
    }
  }
}
```

### 2.2 Relay Event Envelope (`kind: "relay_event"`)

Top-level fields match the envelope structure (`device_id`, `seq`, `kind: "relay_event"`, `ts`, `buffered`), with `data`:

```json
{
  "relay": "ac",
  "state": false,
  "reason": "peak",
  "detected_ts": "2026-12-01T18:30:00.010Z",
  "actuated_ts": "2026-12-01T18:30:00.022Z",
  "detect_to_actuate_ms": 12
}
```

Valid values for `reason`:
- `overload`
- `peak`
- `restore`
- `manual`
- `command`
- `sensor_fault`
- `startup`

### 2.3 Sync Batch (`home/{id}/sync`)

Published upon reconnect in ascending `seq` order, with **at most 200 items per batch**, and every item marked `"buffered": true`:

```json
{
  "device_id": "pi-home-01",
  "from_seq": 1001,
  "to_seq": 1041,
  "items": [
    {
      "device_id": "pi-home-01",
      "seq": 1001,
      "kind": "telemetry",
      "ts": "2026-12-01T18:29:19Z",
      "buffered": true,
      "data": {}
    }
  ]
}
```

### 2.4 Cumulative Ack (`home/{id}/ack`)

Cloud acknowledges the highest **contiguous** `seq` persisted for `device_id`:

```json
{
  "up_to_seq": 1042,
  "ts": "2026-12-01T18:30:01Z"
}
```

### 2.5 Ping / Pong / Status

- **Ping (`home/{id}/ping`):**
  ```json
  { "id": "uuid", "sent_ts": "2026-12-01T18:30:00Z" }
  ```
- **Pong (`home/{id}/pong`):**
  ```json
  { "id": "uuid", "sent_ts": "2026-12-01T18:30:00Z", "edge_ts": "2026-12-01T18:30:00.015Z" }
  ```
- **Status (`home/{id}/status`, retained & LWT):**
  ```json
  { "online": true, "ts": "2026-12-01T18:30:00Z" }
  ```

---

## 3. Commands (Cloud → Edge)

### 3.1 Control Commands (`home/{id}/cmd`)

```json
{
  "cmd_id": "uuid",
  "type": "set_relay",
  "sent_ts": "2026-12-01T18:30:00Z",
  "ttl_s": 300,
  "payload": {
    "relay": "water_heater",
    "state": false
  }
}
```

Supported `type` values:
- `set_relay` — Payload `{ "relay": "<name>", "state": bool }`. **Never accepted** to turn `lighting` off.
- `set_limits` — Payload `{ "overload_limit_w": number, "peak_limit_w": number }`.
- `set_tariff` — Payload `{ "bands": [...] }` (array of tariff band objects).
- `clear_overrides` — Clears active manual/command relay overrides.

> **Safety Rule:** Overload protection always overrides remote commands. If an overload limit is exceeded, the edge sheds loads locally even if a cloud command requested keeping them on, and logs the action with reason `overload` (or `peak`).

### 3.2 Command Acknowledgment (`home/{id}/cmd_ack`)

Edge replies on `home/{id}/cmd_ack`:

```json
{
  "cmd_id": "uuid",
  "status": "applied",
  "reason": "",
  "sent_ts": "2026-12-01T18:30:00Z",
  "received_ts": "2026-12-01T18:30:00.020Z",
  "applied_ts": "2026-12-01T18:30:00.025Z"
}
```

- `status`: `"applied"` or `"rejected"`.

### 3.3 Simulator Fault-Injection Commands (`home/{id}/sim`)

Honored **only** when `MOCK=true`:

- **Network Cut:** disconnects from MQTT and refuses to reconnect for the duration while continuing autonomous local control and outbox buffering:
  ```json
  { "type": "network_cut", "duration_s": 30 }
  ```
- **Spike Load:** injects an additional simulated load for the duration:
  ```json
  { "type": "spike_load", "watts": 1500, "duration_s": 20 }
  ```
- **Force Tariff Band:** overrides the active tariff band for the duration:
  ```json
  { "type": "force_band", "band": "peak", "duration_s": 60 }
  ```
- **Time Scale:** adjusts simulator clock speed multiplier:
  ```json
  { "type": "time_scale", "value": 60 }
  ```

---

## 4. Load Priority (Edge Config, Overridable)

| Appliance (`relay`) | Shed Order (1 = First) | Sheddable | Rated W (Home Profile) | Rated W (Bench Profile) |
|---|---|---|---|---|
| `ac` | 1 | yes | 1500 | 100 |
| `ev_charger` | 2 | yes | 3300 | 60 |
| `water_heater` | 3 | yes | 2000 | 100 |
| `lighting` | none | **never** | 200 | 40 |

- **Restoration order:** reverse of shed order (`water_heater` → `ev_charger` → `ac`).
- **Essential Lighting (`lighting`):** never shed by any rule, command, or override.

---

## 5. Default Time-of-Use (ToU) Tariff (Placeholder, Editable)

| Band | Hours (Local Time) | Rate (INR/kWh) |
|---|---|---|
| `off_peak` | `22:00` to `06:00` | 4 |
| `normal` | `06:00` to `18:00` | 6 |
| `peak` | `18:00` to `22:00` | 9 |

---

## 6. Edge SQLite Schema

Stored locally on the edge (default path `EDGE_DB_PATH=./data/edge.db`):

```sql
CREATE TABLE outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  ts TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  acked INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_outbox_unacked ON outbox(acked, seq);
CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);  -- tariff + limits cache
```

- **Retention:** Prune `acked = 1` rows older than **24 hours**.

---

## 7. Cloud PostgreSQL Schema

```sql
CREATE TABLE devices (
  device_id TEXT PRIMARY KEY,
  name TEXT,
  online BOOLEAN NOT NULL DEFAULT FALSE,
  last_seen TIMESTAMPTZ
);

CREATE TABLE readings (
  device_id TEXT NOT NULL,
  seq BIGINT NOT NULL,
  ts TIMESTAMPTZ NOT NULL,
  total_power_w DOUBLE PRECISION NOT NULL,
  solar_power_w DOUBLE PRECISION NOT NULL,
  net_load_w DOUBLE PRECISION NOT NULL,
  tariff_band TEXT NOT NULL,
  limit_w DOUBLE PRECISION NOT NULL,
  relays JSONB NOT NULL,
  buffered BOOLEAN NOT NULL DEFAULT FALSE,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (device_id, seq)
);

CREATE TABLE relay_events (
  device_id TEXT NOT NULL,
  seq BIGINT NOT NULL,
  ts TIMESTAMPTZ NOT NULL,
  relay TEXT NOT NULL,
  state BOOLEAN NOT NULL,
  reason TEXT NOT NULL,
  detected_ts TIMESTAMPTZ,
  actuated_ts TIMESTAMPTZ,
  detect_to_actuate_ms INTEGER,
  buffered BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (device_id, seq)
);

CREATE TABLE sync_state (
  device_id TEXT PRIMARY KEY,
  last_contiguous_seq BIGINT NOT NULL DEFAULT 0,
  highest_seq BIGINT NOT NULL DEFAULT 0,
  total_received BIGINT NOT NULL DEFAULT 0,
  duplicates_dropped BIGINT NOT NULL DEFAULT 0,
  gaps_detected BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE tariffs (
  id SERIAL PRIMARY KEY,
  band TEXT NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  price_per_kwh DOUBLE PRECISION NOT NULL
);

CREATE TABLE commands (
  cmd_id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload JSONB NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL,
  acked_at TIMESTAMPTZ,
  status TEXT NOT NULL,
  rtt_ms INTEGER
);

CREATE TABLE latency_samples (
  id SERIAL PRIMARY KEY,
  device_id TEXT NOT NULL,
  ts TIMESTAMPTZ NOT NULL,
  rtt_ms INTEGER NOT NULL
);
```

- **Idempotent Ingest:** Use `INSERT ... ON CONFLICT (device_id, seq) DO NOTHING` on `readings` and `relay_events`, counting conflicts as duplicates in `sync_state.duplicates_dropped`.
- **Contiguous Ack:** Cloud publishes `home/{id}/ack` with `sync_state.last_contiguous_seq` (the highest **contiguous** `seq` received with no gaps).

---

## 8. Cloud API

### 8.1 REST Endpoints

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/live` | None | Current device status, latest telemetry, relay states, and sync state |
| `GET` | `/api/readings?from&to&limit` | None | Historical telemetry readings filtered by ISO 8601 time range and limit |
| `GET` | `/api/relays` | None | Current state and last change metadata for all four relays |
| `GET` | `/api/relay-events` | None | Historical relay actuation events (`relay_events`) |
| `POST` | `/api/commands` | `Authorization: Bearer <API_TOKEN>` | Publish a command to `home/{id}/cmd` (or sim command) and record in `commands` |
| `GET` | `/api/analytics/cost` | None | Actual vs. baseline electricity cost broken down by day and tariff band |
| `GET` | `/api/analytics/forecast` | None | Projected today cost and tomorrow estimate from hour-of-day averages |
| `GET` | `/api/analytics/savings` | None | Cost savings (%), peak reduction (%), and solar self-consumption (%) |
| `GET` | `/api/kpi` | None | Failover timing (`last`/`avg`/`max`), ping/command RTT (`avg`/`p95`), and sync integrity counters |

### 8.2 WebSocket (`/ws`)

Server pushes real-time JSON event frames to connected dashboard clients for:
- `telemetry` — live or synced reading envelope
- `relay_event` — relay actuation event
- `status` — device online/offline status change
- `kpi` — updated KPI metrics snapshot
