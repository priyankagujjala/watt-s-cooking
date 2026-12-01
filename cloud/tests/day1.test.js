import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { redactString, redactValue } from '../src/logger.js';
import { isValidEnvelope, ingestEnvelope } from '../src/ingest.js';
import { parseTopic } from '../src/mqtt.js';

test('loadConfig reads provided environment without defaults leaking real secrets', () => {
  const cfg = loadConfig({
    DEVICE_ID: 'pi-test-01',
    API_PORT: '4000',
    DB_HOST: 'db.local',
    DB_PORT: '5433',
    DB_NAME: 'energy_test',
    DB_USER: 'tester',
    DB_PASSWORD: 'fake-test-value', // nosecret
    MQTT_HOST: 'broker.local',
    MQTT_PORT: '1884',
    API_TOKEN: 'tok-test-value', // nosecret
  });
  assert.equal(cfg.deviceId, 'pi-test-01');
  assert.equal(cfg.apiPort, 4000);
  assert.equal(cfg.db.host, 'db.local');
  assert.equal(cfg.db.port, 5433);
  assert.equal(cfg.mqtt.url, 'mqtt://broker.local:1884');
});

test('logger redacts credentials in URLs, Bearer tokens, and secret keys', () => {
  const s = redactString('postgres://energy:supersecret@db.host:5432/energy Bearer abc.def.ghi'); // nosecret
  assert.ok(!s.includes('supersecret'));
  assert.ok(!s.includes('abc.def.ghi'));
  assert.ok(s.includes('postgres://***:***@db.host:5432/energy')); // nosecret
  assert.ok(s.includes('Bearer [REDACTED]'));

  const obj = redactValue({
    host: 'localhost',
    password: 'my-secret-password', // nosecret
    nested: { api_token: 'xyz123456', note: 'mqtt://u:p@broker:1883' }, // nosecret
  });
  assert.equal(obj.host, 'localhost');
  assert.equal(obj.password, '[REDACTED]');
  assert.equal(obj.nested.api_token, '[REDACTED]');
  assert.equal(obj.nested.note, 'mqtt://***:***@broker:1883'); // nosecret
});

test('parseTopic extracts deviceId and channel', () => {
  assert.deepEqual(parseTopic('home/pi-home-01/up'), { deviceId: 'pi-home-01', channel: 'up' });
  assert.deepEqual(parseTopic('home/pi-home-01/sync'), { deviceId: 'pi-home-01', channel: 'sync' });
  assert.equal(parseTopic('other/topic'), null);
});

test('isValidEnvelope validates telemetry and relay_event envelopes', () => {
  assert.equal(isValidEnvelope({
    device_id: 'pi-home-01',
    seq: 1,
    kind: 'telemetry',
    ts: '2026-12-01T18:30:00Z',
    data: { total_power_w: 500 },
  }), true);
  assert.equal(isValidEnvelope({ device_id: 'pi-home-01', seq: -1, kind: 'telemetry' }), false);
  assert.equal(isValidEnvelope({ device_id: 'pi-home-01', seq: 1, kind: 'bad', ts: 'x', data: {} }), false);
});

test('ingestEnvelope inserts telemetry and detects duplicates via ON CONFLICT', async () => {
  const seen = new Set();
  const mockClient = {
    async query(sql, params) {
      if (sql.includes('INSERT INTO readings')) {
        const key = `${params[0]}:${params[1]}`;
        if (seen.has(key)) return { rowCount: 0 };
        seen.add(key);
        return { rowCount: 1 };
      }
      return { rowCount: 1 };
    },
  };

  const env = {
    device_id: 'pi-home-01',
    seq: 42,
    kind: 'telemetry',
    ts: '2026-12-01T18:30:00Z',
    buffered: false,
    data: {
      total_power_w: 1200,
      solar_power_w: 200,
      net_load_w: 1000,
      tariff_band: 'normal',
      limit_w: 4000,
      relays: { ac: true, ev_charger: false, water_heater: true, lighting: true },
    },
  };

  const first = await ingestEnvelope(mockClient, env);
  assert.equal(first.inserted, true);
  assert.equal(first.duplicate, false);

  const second = await ingestEnvelope(mockClient, env);
  assert.equal(second.inserted, false);
  assert.equal(second.duplicate, true);
});
