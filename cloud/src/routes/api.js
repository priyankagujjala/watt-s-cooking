import crypto from 'node:crypto';
import express from 'express';
import {
  computeCostAndSavings,
  computeHourlyForecast,
  fetchReadingsForAnalytics,
  loadTariffRateMap,
} from '../analytics.js';
import { getDeviceKpi } from '../kpi.js';

const RELAY_NAMES = ['ac', 'ev_charger', 'water_heater', 'lighting'];
const ALLOWED_CMD_TYPES = new Set(['set_relay', 'set_limits', 'set_tariff', 'clear_overrides']);
const ALLOWED_SIM_TYPES = new Set(['network_cut', 'spike_load', 'force_band', 'time_scale']);

/**
 * Build Bearer token auth middleware for protected command routes.
 */
export function requireBearerToken(apiToken) {
  return (req, res, next) => {
    if (!apiToken) {
      return res.status(503).json({ error: 'API_TOKEN is not configured on server' });
    }
    const header = req.headers.authorization || '';
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match || match[1] !== apiToken) {
      return res.status(401).json({ error: 'Unauthorized: invalid or missing Bearer token' });
    }
    return next();
  };
}

/**
 * Merge latest reading relay states with the most recent relay_events metadata.
 */
export function buildRelaysMap(latestReading, recentEvents) {
  const states = latestReading?.relays || {
    ac: true,
    ev_charger: true,
    water_heater: true,
    lighting: true,
  };
  const latestEventByRelay = new Map();
  for (const ev of recentEvents) {
    if (!latestEventByRelay.has(ev.relay)) {
      latestEventByRelay.set(ev.relay, ev);
    }
  }

  const relays = {};
  for (const name of RELAY_NAMES) {
    const ev = latestEventByRelay.get(name);
    relays[name] = {
      relay: name,
      state: Boolean(states[name] ?? true),
      last_reason: ev ? ev.reason : 'startup',
      last_changed_ts: ev ? ev.ts : (latestReading?.ts || null),
      detect_to_actuate_ms: ev ? ev.detect_to_actuate_ms : null,
    };
  }
  return relays;
}

/**
 * Create the `/api` router for live state, historical readings, relays, and commands.
 */
export function createApiRouter({ config, pool, mqttService, log }) {
  const router = express.Router();
  const auth = requireBearerToken(config.apiToken);

  const getDeviceId = (req) => String(req.query.device_id || req.body?.device_id || config.deviceId);

  router.get('/live', async (req, res, next) => {
    try {
      const deviceId = getDeviceId(req);
      const [devRes, readRes, evRes, syncRes] = await Promise.all([
        pool.query('SELECT device_id, name, online, last_seen FROM devices WHERE device_id = $1', [deviceId]),
        pool.query(
          `SELECT device_id, seq, ts, total_power_w, solar_power_w, net_load_w,
                  tariff_band, limit_w, relays, buffered, received_at
           FROM readings WHERE device_id = $1 ORDER BY ts DESC, seq DESC LIMIT 1`,
          [deviceId],
        ),
        pool.query(
          `SELECT DISTINCT ON (relay) relay, state, reason, ts, detect_to_actuate_ms
           FROM relay_events WHERE device_id = $1
           ORDER BY relay, seq DESC`,
          [deviceId],
        ),
        pool.query('SELECT * FROM sync_state WHERE device_id = $1', [deviceId]),
      ]);

      const latestReading = readRes.rows[0] || null;
      const syncRow = syncRes.rows[0] || {
        device_id: deviceId,
        last_contiguous_seq: 0,
        highest_seq: 0,
        total_received: 0,
        duplicates_dropped: 0,
        gaps_detected: 0,
      };
      const backlog = Math.max(
        0,
        Number(syncRow.highest_seq || 0) - Number(syncRow.last_contiguous_seq || 0),
      );

      res.json({
        device: devRes.rows[0] || { device_id: deviceId, name: deviceId, online: false, last_seen: null },
        latest_reading: latestReading,
        relays: buildRelaysMap(latestReading, evRes.rows),
        sync_state: { ...syncRow, backlog },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/readings', async (req, res, next) => {
    try {
      const deviceId = getDeviceId(req);
      const limit = Math.min(2000, Math.max(1, Number(req.query.limit || 120)));
      const fromTs = req.query.from ? new Date(String(req.query.from)) : null;
      const toTs = req.query.to ? new Date(String(req.query.to)) : null;

      if ((fromTs && Number.isNaN(fromTs.getTime())) || (toTs && Number.isNaN(toTs.getTime()))) {
        return res.status(400).json({ error: 'Invalid ISO 8601 from/to query parameter' });
      }

      const conditions = ['device_id = $1'];
      const params = [deviceId];
      if (fromTs) {
        params.push(fromTs.toISOString());
        conditions.push(`ts >= $${params.length}`);
      }
      if (toTs) {
        params.push(toTs.toISOString());
        conditions.push(`ts <= $${params.length}`);
      }
      params.push(limit);

      const sql = `
        SELECT device_id, seq, ts, total_power_w, solar_power_w, net_load_w,
               tariff_band, limit_w, relays, buffered
        FROM readings
        WHERE ${conditions.join(' AND ')}
        ORDER BY ts DESC, seq DESC
        LIMIT $${params.length}
      `;
      const result = await pool.query(sql, params);
      return res.json({
        device_id: deviceId,
        items: result.rows.reverse(),
      });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/relays', async (req, res, next) => {
    try {
      const deviceId = getDeviceId(req);
      const [readRes, evRes] = await Promise.all([
        pool.query(
          'SELECT ts, relays FROM readings WHERE device_id = $1 ORDER BY ts DESC, seq DESC LIMIT 1',
          [deviceId],
        ),
        pool.query(
          `SELECT DISTINCT ON (relay) relay, state, reason, ts, detect_to_actuate_ms
           FROM relay_events WHERE device_id = $1
           ORDER BY relay, seq DESC`,
          [deviceId],
        ),
      ]);
      res.json({
        device_id: deviceId,
        relays: buildRelaysMap(readRes.rows[0] || null, evRes.rows),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/relay-events', async (req, res, next) => {
    try {
      const deviceId = getDeviceId(req);
      const limit = Math.min(500, Math.max(1, Number(req.query.limit || 50)));
      const result = await pool.query(
        `SELECT device_id, seq, ts, relay, state, reason,
                detected_ts, actuated_ts, detect_to_actuate_ms, buffered
         FROM relay_events
         WHERE device_id = $1
         ORDER BY ts DESC, seq DESC
         LIMIT $2`,
        [deviceId, limit],
      );
      res.json({ device_id: deviceId, items: result.rows });
    } catch (err) {
      next(err);
    }
  });

  router.get('/commands', async (req, res, next) => {
    try {
      const deviceId = getDeviceId(req);
      const limit = Math.min(200, Math.max(1, Number(req.query.limit || 25)));
      const result = await pool.query(
        `SELECT cmd_id, device_id, type, payload, sent_at, acked_at, status, rtt_ms
         FROM commands
         WHERE device_id = $1
         ORDER BY sent_at DESC
         LIMIT $2`,
        [deviceId, limit],
      );
      res.json({ device_id: deviceId, items: result.rows });
    } catch (err) {
      next(err);
    }
  });

  router.post('/commands', auth, async (req, res, next) => {
    try {
      const deviceId = getDeviceId(req);
      const { topic, type, payload = {}, ttl_s = 300 } = req.body || {};

      if (!type || typeof type !== 'string') {
        return res.status(400).json({ error: 'Missing command type' });
      }

      if (topic === 'sim') {
        if (!ALLOWED_SIM_TYPES.has(type)) {
          return res.status(400).json({ error: `Unsupported sim command type: ${type}` });
        }
        const cmdId = crypto.randomUUID();
        const sentAt = new Date().toISOString();
        const simMsg = { type, ...(payload || {}) };
        await mqttService.publish(`home/${deviceId}/sim`, simMsg, { qos: 1 });
        await pool.query(
          `INSERT INTO commands (cmd_id, device_id, type, payload, sent_at, acked_at, status, rtt_ms)
           VALUES ($1, $2, $3, $4::jsonb, $5, $5, 'sent_sim', 0)`,
          [cmdId, deviceId, `sim:${type}`, JSON.stringify(payload || {}), sentAt],
        );
        log?.info('Published sim command', { deviceId, type });
        return res.status(202).json({
          ok: true,
          cmd_id: cmdId,
          device_id: deviceId,
          topic: 'sim',
          type,
          status: 'sent_sim',
          sent_at: sentAt,
        });
      }

      if (!ALLOWED_CMD_TYPES.has(type)) {
        return res.status(400).json({ error: `Unsupported command type: ${type}` });
      }
      if (type === 'set_relay' && payload?.relay === 'lighting' && payload?.state === false) {
        return res.status(400).json({ error: 'Essential lighting cannot be shed or turned off' });
      }

      const cmdId = crypto.randomUUID();
      const sentTs = new Date().toISOString();
      const cmdMsg = {
        cmd_id: cmdId,
        type,
        sent_ts: sentTs,
        ttl_s: Number(ttl_s) || 300,
        payload: payload || {},
      };

      await pool.query(
        `INSERT INTO commands (cmd_id, device_id, type, payload, sent_at, status)
         VALUES ($1, $2, $3, $4::jsonb, $5, 'pending')`,
        [cmdId, deviceId, type, JSON.stringify(payload || {}), sentTs],
      );
      await mqttService.publish(`home/${deviceId}/cmd`, cmdMsg, { qos: 1 });
      log?.info('Published device command', { deviceId, cmdId, type });

      return res.status(202).json({
        ok: true,
        cmd_id: cmdId,
        device_id: deviceId,
        type,
        status: 'pending',
        sent_at: sentTs,
      });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/analytics/cost', async (req, res, next) => {
    try {
      const deviceId = getDeviceId(req);
      const days = Math.min(90, Math.max(1, Number(req.query.days || 14)));
      const [readings, rateMap] = await Promise.all([
        fetchReadingsForAnalytics(pool, deviceId, days),
        loadTariffRateMap(pool),
      ]);
      const result = computeCostAndSavings(readings, rateMap);
      res.json({
        device_id: deviceId,
        days,
        totals: result.totals,
        by_day: result.by_day,
        by_band: result.by_band,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/analytics/savings', async (req, res, next) => {
    try {
      const deviceId = getDeviceId(req);
      const days = Math.min(90, Math.max(1, Number(req.query.days || 14)));
      const [readings, rateMap] = await Promise.all([
        fetchReadingsForAnalytics(pool, deviceId, days),
        loadTariffRateMap(pool),
      ]);
      const result = computeCostAndSavings(readings, rateMap);
      res.json({
        device_id: deviceId,
        days,
        ...result.savings,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/analytics/forecast', async (req, res, next) => {
    try {
      const deviceId = getDeviceId(req);
      const days = Math.min(90, Math.max(1, Number(req.query.days || 14)));
      const [readings, rateMap] = await Promise.all([
        fetchReadingsForAnalytics(pool, deviceId, days),
        loadTariffRateMap(pool),
      ]);
      const forecast = computeHourlyForecast(readings, rateMap);
      res.json({
        device_id: deviceId,
        ...forecast,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/kpi', async (req, res, next) => {
    try {
      const deviceId = getDeviceId(req);
      const kpi = await getDeviceKpi(pool, deviceId);
      res.json(kpi);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
