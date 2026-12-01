import http from 'node:http';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { createPool } from './db.js';
import { ingestWithSyncTracking } from './sync.js';
import { getDeviceKpi } from './kpi.js';
import {
  handleDeviceStatus,
  handlePong,
  pingOnlineDevices,
  sweepSilentDevices,
} from './monitor.js';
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
  let mqttService = null;

  async function broadcastKpi(deviceId) {
    if (!wsHub) return;
    try {
      const kpi = await getDeviceKpi(pool, deviceId);
      wsHub.broadcast('kpi', kpi);
    } catch (err) {
      log.debug('KPI broadcast skipped', { error: err });
    }
  }

  async function processEnvelopes(deviceId, rawItems) {
    const items = Array.isArray(rawItems) ? rawItems : [rawItems];
    const { results, syncState } = await ingestWithSyncTracking(pool, deviceId, items);
    if (!syncState) return;

    let hasRelayEvent = false;
    if (wsHub) {
      for (let i = 0; i < results.length; i += 1) {
        if (results[i].inserted && items[i]) {
          wsHub.broadcast(items[i].kind, items[i]);
          if (items[i].kind === 'relay_event') hasRelayEvent = true;
        }
      }
    }

    if (mqttService?.isConnected() && syncState.last_contiguous_seq > 0) {
      await mqttService.publish(`home/${deviceId}/ack`, {
        up_to_seq: syncState.last_contiguous_seq,
        ts: new Date().toISOString(),
      });
    }

    if (hasRelayEvent || items.length > 1) {
      await broadcastKpi(deviceId);
    }
  }

  mqttService = createMqttService({
    config,
    log: createLogger('mqtt'),
    onUp: async (deviceId, envelope) => {
      await processEnvelopes(envelope?.device_id || deviceId, [envelope]);
    },
    onSync: async (deviceId, batch) => {
      const targetDevice = batch?.device_id || deviceId;
      const items = Array.isArray(batch?.items) ? batch.items : [];
      log.info('Received sync batch', {
        deviceId: targetDevice,
        fromSeq: batch?.from_seq,
        toSeq: batch?.to_seq,
        count: items.length,
      });
      await processEnvelopes(targetDevice, items);
    },
    onStatus: async (deviceId, payload) => {
      await handleDeviceStatus(pool, deviceId, payload, wsHub, log);
    },
    onCmdAck: async (deviceId, ack) => {
      const updated = await handleCmdAck(pool, ack);
      log.info('Processed cmd_ack', updated);
      await broadcastKpi(deviceId);
    },
    onPong: async (deviceId, payload) => {
      const sample = await handlePong(pool, deviceId, payload);
      if (sample) {
        log.debug('Recorded pong RTT', sample);
        await broadcastKpi(deviceId);
      }
    },
  });

  const app = createApp({ config, pool, mqttService, log });
  const server = http.createServer(app);
  wsHub = createWsHub(server, log);

  const sweepTimer = setInterval(() => {
    sweepSilentDevices(pool, config.offlineTimeoutMs, wsHub, log).catch((err) => {
      log.error('Silence timeout sweep error', { error: err });
    });
  }, 5000);

  const pingTimer = setInterval(() => {
    pingOnlineDevices(pool, mqttService, log).catch((err) => {
      log.error('Ping probe error', { error: err });
    });
  }, config.pingIntervalMs);

  server.listen(config.apiPort, () => {
    log.info('Cloud API + WS listening', { port: config.apiPort, env: config.nodeEnv });
  });

  async function shutdown(sig) {
    log.info('Shutting down', { signal: sig });
    clearInterval(sweepTimer);
    clearInterval(pingTimer);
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
