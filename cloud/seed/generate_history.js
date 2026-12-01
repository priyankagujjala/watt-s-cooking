import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db.js';
import { createLogger } from '../src/logger.js';

const __filename = fileURLToPath(import.meta.url);

/**
 * Generate 14 days of synthetic 15-minute readings, relay_events, and latency samples.
 * Uses negative sequence numbers (-N..-1) so live edge sequences (>= 1) never collide.
 */
export function buildSyntheticHistory({
  deviceId = 'pi-home-01',
  days = 14,
  now = new Date(),
} = {}) {
  const stepMs = 15 * 60 * 1000;
  const totalSteps = days * 24 * 4;
  const alignedEndMs = Math.floor(now.getTime() / stepMs) * stepMs;
  const startMs = alignedEndMs - totalSteps * stepMs;

  const readings = [];
  const relayEvents = [];
  const latencySamples = [];

  for (let i = 0; i < totalSteps; i += 1) {
    const seq = -(totalSteps - i);
    const tsDate = new Date(startMs + i * stepMs);
    const ts = tsDate.toISOString();
    const hour = tsDate.getUTCHours() + tsDate.getUTCMinutes() / 60;

    let tariffBand = 'normal';
    let limitW = 4000;
    if (hour >= 18 && hour < 22) {
      tariffBand = 'peak';
      limitW = 2500;
    } else if (hour >= 22 || hour < 6) {
      tariffBand = 'off_peak';
      limitW = 4000;
    }

    // Solar bell curve between 06:00 and 18:00
    const solarPowerW = hour >= 6 && hour <= 18
      ? Math.round(Math.max(0, Math.sin(((hour - 6) / 12) * Math.PI) * 2400))
      : 0;

    // Base household demand + appliance pattern
    const eveningFactor = hour >= 17 && hour <= 22 ? 1.35 : 0.85;
    const wave = Math.sin(i * 0.45) * 280;
    const acOn = tariffBand !== 'peak';
    const evOn = tariffBand === 'off_peak' && (hour >= 23 || hour < 4);
    const whOn = !(tariffBand === 'peak' && i % 3 === 0);

    const applianceW = (acOn ? 1500 : 0) + (evOn ? 1800 : 0) + (whOn ? 900 : 0) + 200;
    const totalPowerW = Math.max(200, Math.round((applianceW * eveningFactor * 0.65) + wave + 350));
    const netLoadW = Math.max(0, totalPowerW - solarPowerW);

    readings.push({
      device_id: deviceId,
      seq,
      ts,
      total_power_w: totalPowerW,
      solar_power_w: solarPowerW,
      net_load_w: netLoadW,
      tariff_band: tariffBand,
      limit_w: limitW,
      relays: {
        ac: acOn,
        ev_charger: evOn,
        water_heater: whOn,
        lighting: true,
      },
      buffered: false,
    });

    // Record representative shed/restore transitions at 18:00 and 22:00 UTC
    if (tsDate.getUTCMinutes() === 0 && tsDate.getUTCHours() === 18) {
      relayEvents.push({
        device_id: deviceId,
        seq: seq - 100000,
        ts,
        relay: 'ac',
        state: false,
        reason: 'peak',
        detected_ts: ts,
        actuated_ts: ts,
        detect_to_actuate_ms: 9 + (i % 7),
      });
    } else if (tsDate.getUTCMinutes() === 0 && tsDate.getUTCHours() === 22) {
      relayEvents.push({
        device_id: deviceId,
        seq: seq - 100000,
        ts,
        relay: 'ac',
        state: true,
        reason: 'restore',
        detected_ts: ts,
        actuated_ts: ts,
        detect_to_actuate_ms: 8 + (i % 5),
      });
    }

    if (i % 48 === 0) {
      const idx = Math.floor(i / 48);
      latencySamples.push({
        device_id: deviceId,
        ts,
        rtt_ms: 14 + ((idx * 7) % 19),
      });
    }
  }

  return { readings, relayEvents, latencySamples };
}

export async function seedHistory(pool, { deviceId = 'pi-home-01', days = 14 } = {}) {
  const { readings, relayEvents, latencySamples } = buildSyntheticHistory({ deviceId, days });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO devices (device_id, name, online, last_seen)
       VALUES ($1, $1, FALSE, NOW())
       ON CONFLICT (device_id) DO NOTHING`,
      [deviceId],
    );

    // Replace any prior synthetic negative-seq history cleanly
    await client.query('DELETE FROM readings WHERE device_id = $1 AND seq < 0', [deviceId]);
    await client.query('DELETE FROM relay_events WHERE device_id = $1 AND seq < 0', [deviceId]);
    await client.query('DELETE FROM latency_samples WHERE device_id = $1', [deviceId]);

    for (const r of readings) {
      await client.query(
        `INSERT INTO readings (
           device_id, seq, ts, total_power_w, solar_power_w, net_load_w,
           tariff_band, limit_w, relays, buffered
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)
         ON CONFLICT (device_id, seq) DO NOTHING`,
        [
          r.device_id, r.seq, r.ts, r.total_power_w, r.solar_power_w, r.net_load_w,
          r.tariff_band, r.limit_w, JSON.stringify(r.relays), r.buffered,
        ],
      );
    }

    for (const ev of relayEvents) {
      await client.query(
        `INSERT INTO relay_events (
           device_id, seq, ts, relay, state, reason,
           detected_ts, actuated_ts, detect_to_actuate_ms, buffered
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, FALSE)
         ON CONFLICT (device_id, seq) DO NOTHING`,
        [
          ev.device_id, ev.seq, ev.ts, ev.relay, ev.state, ev.reason,
          ev.detected_ts, ev.actuated_ts, ev.detect_to_actuate_ms,
        ],
      );
    }

    for (const s of latencySamples) {
      await client.query(
        'INSERT INTO latency_samples (device_id, ts, rtt_ms) VALUES ($1, $2, $3)',
        [s.device_id, s.ts, s.rtt_ms],
      );
    }

    await client.query('COMMIT');
    return {
      readingsInserted: readings.length,
      relayEventsInserted: relayEvents.length,
      latencySamplesInserted: latencySamples.length,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const config = loadConfig();
  const log = createLogger('seed');
  const pool = createPool(config.db);
  seedHistory(pool, { deviceId: config.deviceId, days: 14 })
    .then((summary) => {
      log.info('Seeded 14-day synthetic history', summary);
      return pool.end();
    })
    .catch((err) => {
      log.error('Seed failed', { error: err });
      pool.end().finally(() => process.exit(1));
    });
}
