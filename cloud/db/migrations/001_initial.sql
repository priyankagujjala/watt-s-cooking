-- 001_initial.sql
-- Cloud PostgreSQL schema per docs/contracts.md Section 7

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS devices (
  device_id TEXT PRIMARY KEY,
  name TEXT,
  online BOOLEAN NOT NULL DEFAULT FALSE,
  last_seen TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS readings (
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

CREATE INDEX IF NOT EXISTS idx_readings_device_ts
  ON readings (device_id, ts DESC);

CREATE TABLE IF NOT EXISTS relay_events (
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

CREATE INDEX IF NOT EXISTS idx_relay_events_device_ts
  ON relay_events (device_id, ts DESC);

CREATE TABLE IF NOT EXISTS sync_state (
  device_id TEXT PRIMARY KEY,
  last_contiguous_seq BIGINT NOT NULL DEFAULT 0,
  highest_seq BIGINT NOT NULL DEFAULT 0,
  total_received BIGINT NOT NULL DEFAULT 0,
  duplicates_dropped BIGINT NOT NULL DEFAULT 0,
  gaps_detected BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tariffs (
  id SERIAL PRIMARY KEY,
  band TEXT NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  price_per_kwh DOUBLE PRECISION NOT NULL
);

CREATE TABLE IF NOT EXISTS commands (
  cmd_id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload JSONB NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL,
  acked_at TIMESTAMPTZ,
  status TEXT NOT NULL,
  rtt_ms INTEGER
);

CREATE INDEX IF NOT EXISTS idx_commands_device_sent
  ON commands (device_id, sent_at DESC);

CREATE TABLE IF NOT EXISTS latency_samples (
  id SERIAL PRIMARY KEY,
  device_id TEXT NOT NULL,
  ts TIMESTAMPTZ NOT NULL,
  rtt_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_latency_device_ts
  ON latency_samples (device_id, ts DESC);

-- Seed default ToU tariffs if empty (idempotent)
INSERT INTO tariffs (band, start_time, end_time, price_per_kwh)
SELECT v.band, v.start_time::TIME, v.end_time::TIME, v.price_per_kwh
FROM (VALUES
  ('off_peak', '22:00', '06:00', 4.0),
  ('normal',   '06:00', '18:00', 6.0),
  ('peak',     '18:00', '22:00', 9.0)
) AS v(band, start_time, end_time, price_per_kwh)
WHERE NOT EXISTS (SELECT 1 FROM tariffs);
