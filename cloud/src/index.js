import http from 'node:http';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { createPool } from './db.js';
import { ingestEnvelope } from './ingest.js';
import { createMqttService } from './mqtt.js';
import { createApp } from './app.js';
import { createWsHub } from './ws.js';

/**
 * Persist command acknowledgment and compute command RTT.
 */
export async function handleCmdAck(pool, ack) {
  if (!ack || !ack.cmd_id) return null;
  const ackedAt = ack.applied_ts || ack.received_ts || new Date().toISOString();
  const status = ack.status === 'rejected' ? 'rejected' : 'applied';

  const existing = await pool.query('SELECT sent_at FROM commands WHERE cmd_id = $1', [ack.cmd_id]);
  let rttMs = null;
  if (existing.rows[0]?.sent_at) {
    rttMs = Math.max(0, Math.round(new Date(ackedAt).getTime() - new Date(existing.rows[0].sent_at).getTime()));
  } else if (ack.sent_ts) {
    rttMs = Math.max(0, Math.round(new Date(ackedAt).getTime() - new Date(ack.sent_ts).getTime()));
  }

  await pool.query(
    `UPDATE commands
     SET acked_at = $2, status = $3, rtt_ms = $4
     WHERE cmd_id = $1`,
    [ack.cmd_id, ackedAt, status, rttMs],
  );
  return { cmdId: ack.cmd_id, status, rttMs };
}

async function main() {
  const config = loadConfig();
  const log = createLogger('cloud');
  const pool = createPool(config.db);

  let wsHub = null;

  const mqttService = createMqttService({
    config,
    log: createLogger('mqtt'),
    onUp: async (_deviceId, envelope) => {
      const result = await ingestEnvelope(pool, envelope);
      log.debug('Ingested up envelope', result);
      if (wsHub) {
        wsHub.broadcast(envelope.kind, envelope);
      }
    },
    onCmdAck: async (_deviceId, ack) => {
      const updated = await handleCmdAck(pool, ack);
      log.info('Processed cmd_ack', updated);
    },
  });

  const app = createApp({ config, pool, mqttService, log });
  const server = http.createServer(app);
  wsHub = createWsHub(server, log);

  server.listen(config.apiPort, () => {
    log.info('Cloud API + WS listening', { port: config.apiPort, env: config.nodeEnv });
  });

  async function shutdown(sig) {
    log.info('Shutting down', { signal: sig });
    await wsHub.close();
    server.close();
    await mqttService.close();
    await pool.end();
    process.exit(0);
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  main().catch((err) => {
    const log = createLogger('cloud');
    log.error('Fatal startup error', { error: err });
    process.exit(1);
  });
}
