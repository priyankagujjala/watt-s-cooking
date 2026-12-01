import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import { createWsHub } from '../src/ws.js';
import { buildRelaysMap } from '../src/routes/api.js';
import { handleCmdAck } from '../src/index.js';

function createMockPool() {
  const commands = new Map();
  return {
    commands,
    async query(sql, params = []) {
      if (sql === 'SELECT 1') return { rows: [{ '?column?': 1 }] };
      if (sql.includes('FROM devices')) {
        return { rows: [{ device_id: params[0], name: params[0], online: true, last_seen: '2026-12-01T15:00:00Z' }] };
      }
      if (sql.includes('FROM readings') && sql.includes('LIMIT 1')) {
        return {
          rows: [{
            device_id: params[0],
            seq: 10,
            ts: '2026-12-01T15:00:00Z',
            total_power_w: 2200,
            solar_power_w: 300,
            net_load_w: 1900,
            tariff_band: 'normal',
            limit_w: 4000,
            relays: { ac: true, ev_charger: false, water_heater: true, lighting: true },
            buffered: false,
          }],
        };
      }
      if (sql.includes('FROM readings')) {
        return {
          rows: [{
            device_id: params[0],
            seq: 10,
            ts: '2026-12-01T15:00:00Z',
            total_power_w: 2200,
            solar_power_w: 300,
            net_load_w: 1900,
            tariff_band: 'normal',
            limit_w: 4000,
            relays: { ac: true, ev_charger: false, water_heater: true, lighting: true },
            buffered: false,
          }],
        };
      }
      if (sql.includes('FROM relay_events')) {
        return {
          rows: [{
            device_id: params[0],
            seq: 9,
            ts: '2026-12-01T14:59:59Z',
            relay: 'ev_charger',
            state: false,
            reason: 'overload',
            detect_to_actuate_ms: 8,
          }],
        };
      }
      if (sql.includes('FROM sync_state')) {
        return {
          rows: [{
            device_id: params[0],
            last_contiguous_seq: 10,
            highest_seq: 10,
            total_received: 10,
            duplicates_dropped: 0,
            gaps_detected: 0,
          }],
        };
      }
      if (sql.includes('INSERT INTO commands')) {
        commands.set(params[0], {
          cmd_id: params[0],
          device_id: params[1],
          type: params[2],
          sent_at: params[4],
          status: sql.includes('sent_sim') ? 'sent_sim' : 'pending',
        });
        return { rowCount: 1 };
      }
      if (sql.includes('SELECT sent_at FROM commands')) {
        const row = commands.get(params[0]);
        return { rows: row ? [row] : [] };
      }
      if (sql.includes('UPDATE commands')) {
        const row = commands.get(params[0]);
        if (row) {
          row.acked_at = params[1];
          row.status = params[2];
          row.rtt_ms = params[3];
        }
        return { rowCount: row ? 1 : 0 };
      }
      return { rows: [] };
    },
  };
}

test('buildRelaysMap merges latest reading states with last relay event reasons', () => {
  const map = buildRelaysMap(
    { ts: '2026-12-01T15:00:00Z', relays: { ac: false, ev_charger: true, water_heater: true, lighting: true } },
    [{ relay: 'ac', reason: 'peak', ts: '2026-12-01T14:59:50Z', detect_to_actuate_ms: 11 }],
  );
  assert.equal(map.ac.state, false);
  assert.equal(map.ac.last_reason, 'peak');
  assert.equal(map.lighting.state, true);
  assert.equal(map.lighting.last_reason, 'startup');
});

test('REST API endpoints, Bearer auth, lighting guard, and WebSocket broadcast work', async () => {
  const pool = createMockPool();
  const published = [];
  const mqttService = {
    isConnected: () => true,
    publish: async (topic, obj) => { published.push({ topic, obj }); },
  };
  const config = {
    nodeEnv: 'test',
    deviceId: 'pi-home-01',
    apiPort: 0,
    apiToken: 'test-token-value', // nosecret
    corsOrigin: '*',
  };

  const app = createApp({ config, pool, mqttService });
  const server = http.createServer(app);
  const wsHub = createWsHub(server);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Live & readings endpoints
    const liveRes = await fetch(`${baseUrl}/api/live`);
    assert.equal(liveRes.status, 200);
    const live = await liveRes.json();
    assert.equal(live.latest_reading.seq, 10);
    assert.equal(live.relays.ev_charger.last_reason, 'overload');

    const readingsRes = await fetch(`${baseUrl}/api/readings?limit=10`);
    assert.equal(readingsRes.status, 200);
    const readings = await readingsRes.json();
    assert.equal(readings.items.length, 1);

    // 2. Unauthorized command rejected
    const unauthRes = await fetch(`${baseUrl}/api/commands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'clear_overrides' }),
    });
    assert.equal(unauthRes.status, 401);

    // 3. Lighting off command rejected even with auth
    const lightRes = await fetch(`${baseUrl}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiToken}`,
      },
      body: JSON.stringify({ type: 'set_relay', payload: { relay: 'lighting', state: false } }),
    });
    assert.equal(lightRes.status, 400);

    // 4. Valid command published and stored
    const cmdRes = await fetch(`${baseUrl}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiToken}`,
      },
      body: JSON.stringify({ type: 'set_relay', payload: { relay: 'ac', state: false } }),
    });
    assert.equal(cmdRes.status, 202);
    const cmdJson = await cmdRes.json();
    assert.equal(published.length, 1);
    assert.equal(published[0].topic, 'home/pi-home-01/cmd');

    // 5. Simulate cmd_ack RTT calculation
    const ackRes = await handleCmdAck(pool, {
      cmd_id: cmdJson.cmd_id,
      status: 'applied',
      applied_ts: new Date(Date.now() + 25).toISOString(),
    });
    assert.equal(ackRes.status, 'applied');
    assert.ok(ackRes.rttMs >= 0);

    // 6. Sim fault command routes to home/{id}/sim
    const simRes = await fetch(`${baseUrl}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiToken}`,
      },
      body: JSON.stringify({ topic: 'sim', type: 'network_cut', payload: { duration_s: 30 } }),
    });
    assert.equal(simRes.status, 202);
    assert.equal(published[1].topic, 'home/pi-home-01/sim');
    assert.equal(published[1].obj.duration_s, 30);

    // 7. WebSocket broadcast delivers telemetry frame
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const receivedFrame = await new Promise((resolve, reject) => {
      ws.on('open', () => wsHub.broadcast('telemetry', { seq: 11 }));
      ws.on('message', (buf) => resolve(JSON.parse(buf.toString('utf8'))));
      ws.on('error', reject);
    });
    assert.equal(receivedFrame.type, 'telemetry');
    assert.equal(receivedFrame.data.seq, 11);
    ws.close();
  } finally {
    await wsHub.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
