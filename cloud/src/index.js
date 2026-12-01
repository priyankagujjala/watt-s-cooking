import http from 'node:http';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { createPool } from './db.js';
import { ingestEnvelope } from './ingest.js';
import { createMqttService } from './mqtt.js';
import { createApp } from './app.js';

async function main() {
  const config = loadConfig();
  const log = createLogger('cloud');
  const pool = createPool(config.db);

  const mqttService = createMqttService({
    config,
    log: createLogger('mqtt'),
    onUp: async (_deviceId, envelope) => {
      const result = await ingestEnvelope(pool, envelope);
      log.debug('Ingested up envelope', result);
    },
  });

  const app = createApp({ config, pool, mqttService });
  const server = http.createServer(app);

  server.listen(config.apiPort, () => {
    log.info('Cloud API listening', { port: config.apiPort, env: config.nodeEnv });
  });

  async function shutdown(sig) {
    log.info('Shutting down', { signal: sig });
    server.close();
    await mqttService.close();
    await pool.end();
    process.exit(0);
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  const log = createLogger('cloud');
  log.error('Fatal startup error', { error: err });
  process.exit(1);
});
