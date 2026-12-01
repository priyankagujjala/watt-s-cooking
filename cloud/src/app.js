import express from 'express';
import cors from 'cors';
import { createApiRouter } from './routes/api.js';

/**
 * Create the Express application with health check, API routes, and safe error handling.
 */
export function createApp({ config, pool, mqttService, log }) {
  const app = express();

  const corsOptions = config.corsOrigin === '*'
    ? { origin: true }
    : { origin: config.corsOrigin.split(',').map((s) => s.trim()) };
  app.use(cors(corsOptions));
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
