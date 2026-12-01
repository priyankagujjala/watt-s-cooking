import express from 'express';
import cors from 'cors';
import { createApiRouter } from './routes/api.js';

/**
 * Resolve CORS configuration: allow local dev origins, and lock strictly
 * to explicit dashboard origin(s) in production.
 */
export function resolveCorsOptions(config) {
  const raw = (config.corsOrigin || '').trim();
  if (config.nodeEnv === 'production') {
    if (!raw || raw === '*') {
      return { origin: false };
    }
    const allowed = new Set(raw.split(',').map((s) => s.trim()).filter(Boolean));
    return {
      origin(origin, callback) {
        if (!origin || allowed.has(origin)) {
          callback(null, true);
        } else {
          callback(null, false);
        }
      },
    };
  }
  if (!raw || raw === '*') {
    return { origin: true };
  }
  return { origin: raw.split(',').map((s) => s.trim()).filter(Boolean) };
}

/**
 * Create the Express application with health check, API routes, and safe error handling.
 */
export function createApp({ config, pool, mqttService, log }) {
  const app = express();

  app.use(cors(resolveCorsOptions(config)));
  app.use(express.json());

  app.get('/health', async (_req, res) => {
    let dbOk = false;
    try {
      await pool.query('SELECT 1');
      dbOk = true;
    } catch {
      dbOk = false;
    }
    const mqttOk = mqttService ? mqttService.isConnected() : false;
    const status = dbOk ? 200 : 503;
    res.status(status).json({
      ok: dbOk,
      db: dbOk ? 'up' : 'down',
      mqtt: mqttOk ? 'up' : 'down',
      ts: new Date().toISOString(),
    });
  });

  app.use('/api', createApiRouter({ config, pool, mqttService, log }));

  app.use((err, _req, res, _next) => {
    log?.error('Unhandled API error', { error: err });
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
