/**
 * Validate the basic shape of an edge-to-cloud envelope.
 */
export function isValidEnvelope(env) {
  if (!env || typeof env !== 'object') return false;
  if (typeof env.device_id !== 'string' || !env.device_id) return false;
  if (!Number.isInteger(env.seq) || env.seq < 0) return false;
  if (env.kind !== 'telemetry' && env.kind !== 'relay_event') return false;
  if (typeof env.ts !== 'string' || !env.ts) return false;
  if (!env.data || typeof env.data !== 'object') return false;
  return true;
}

/**
 * Idempotently persist one telemetry or relay_event envelope into PostgreSQL.
 * Uses ON CONFLICT (device_id, seq) DO NOTHING so duplicates are safely ignored.
 */
export async function ingestEnvelope(client, env) {
  if (!isValidEnvelope(env)) {
    throw new Error('Invalid envelope payload');
  }

  const deviceId = env.device_id;
  const seq = env.seq;
  const buffered = Boolean(env.buffered);

  await client.query(
    `INSERT INTO devices (device_id, name, online, last_seen)
     VALUES ($1, $1, TRUE, NOW())
     ON CONFLICT (device_id) DO UPDATE
       SET online = TRUE, last_seen = NOW()`,
    [deviceId],
  );

  let rowCount = 0;
  if (env.kind === 'telemetry') {
    const d = env.data;
    const res = await client.query(
      `INSERT INTO readings (
         device_id, seq, ts, total_power_w, solar_power_w, net_load_w,
         tariff_band, limit_w, relays, buffered
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)
       ON CONFLICT (device_id, seq) DO NOTHING`,
      [
        deviceId,
        seq,
        env.ts,
        Number(d.total_power_w ?? 0),
        Number(d.solar_power_w ?? 0),
        Number(d.net_load_w ?? 0),
        String(d.tariff_band || 'normal'),
        Number(d.limit_w ?? 0),
        JSON.stringify(d.relays || {}),
        buffered,
      ],
    );
    rowCount = res.rowCount;
  } else {
    const d = env.data;
    const res = await client.query(
      `INSERT INTO relay_events (
         device_id, seq, ts, relay, state, reason,
         detected_ts, actuated_ts, detect_to_actuate_ms, buffered
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (device_id, seq) DO NOTHING`,
      [
        deviceId,
        seq,
        env.ts,
        String(d.relay || ''),
        Boolean(d.state),
        String(d.reason || 'unknown'),
        d.detected_ts || null,
        d.actuated_ts || null,
        d.detect_to_actuate_ms != null ? Math.round(Number(d.detect_to_actuate_ms)) : null,
        buffered,
      ],
    );
    rowCount = res.rowCount;
  }

  return {
    deviceId,
    seq,
    kind: env.kind,
    inserted: rowCount === 1,
    duplicate: rowCount === 0,
  };
}
