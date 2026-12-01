import crypto from 'node:crypto';

/**
 * Update device online/offline state from MQTT retained status or LWT messages.
 */
export async function handleDeviceStatus(pool, deviceId, payload, wsHub, log) {
  const online = Boolean(payload?.online);
  const ts = payload?.ts || new Date().toISOString();
  await pool.query(
    `INSERT INTO devices (device_id, name, online, last_seen)
     VALUES ($1, $1, $2, $3)
     ON CONFLICT (device_id) DO UPDATE
       SET online = EXCLUDED.online,
           last_seen = GREATEST(COALESCE(devices.last_seen, EXCLUDED.last_seen), EXCLUDED.last_seen)`,
    [deviceId, online, ts],
  );
  log?.info('Device status updated', { deviceId, online });
  wsHub?.broadcast('status', { device_id: deviceId, online, last_seen: ts });
}

/**
 * Mark devices offline when they exceed the silence timeout without messages.
 */
export async function sweepSilentDevices(pool, offlineTimeoutMs, wsHub, log) {
  const cutoffIso = new Date(Date.now() - offlineTimeoutMs).toISOString();
  const res = await pool.query(
    `UPDATE devices
     SET online = FALSE
     WHERE online = TRUE AND (last_seen IS NULL OR last_seen < $1)
     RETURNING device_id, last_seen`,
    [cutoffIso],
  );
  for (const row of res.rows) {
    log?.warn('Device marked offline due to silence timeout', { deviceId: row.device_id });
    wsHub?.broadcast('status', {
      device_id: row.device_id,
      online: false,
      last_seen: row.last_seen,
    });
  }
  return res.rows.length;
}

/**
 * Record a pong response into latency_samples and return RTT in ms.
 */
export async function handlePong(pool, deviceId, payload) {
  if (!payload?.sent_ts) return null;
  const sentMs = new Date(payload.sent_ts).getTime();
  if (Number.isNaN(sentMs)) return null;
  const rttMs = Math.max(0, Math.round(Date.now() - sentMs));
  const ts = new Date().toISOString();
  await pool.query(
    `INSERT INTO latency_samples (device_id, ts, rtt_ms)
     VALUES ($1, $2, $3)`,
    [deviceId, ts, rttMs],
  );
  return { device_id: deviceId, ts, rtt_ms: rttMs };
}

/**
 * Publish ping probes to all currently online devices.
 */
export async function pingOnlineDevices(pool, mqttService, log) {
  if (!mqttService?.isConnected()) return 0;
  const res = await pool.query('SELECT device_id FROM devices WHERE online = TRUE');
  const sentTs = new Date().toISOString();
  for (const row of res.rows) {
    const ping = { id: crypto.randomUUID(), sent_ts: sentTs };
    await mqttService.publish(`home/${row.device_id}/ping`, ping, { qos: 1 });
  }
  log?.debug('Sent ping probes', { count: res.rows.length });
  return res.rows.length;
}
