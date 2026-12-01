import express from 'express';
import cors from 'cors';

/**
 * Create the Express application with health check and API routes.
 */
export function createApp({ config, pool, mqttService }) {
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

  return app;
}
