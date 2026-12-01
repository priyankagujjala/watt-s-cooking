import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp, resolveCorsOptions } from '../src/app.js';

test('resolveCorsOptions blocks wildcard in production and restricts to configured origins', () => {
  const locked = resolveCorsOptions({ nodeEnv: 'production', corsOrigin: '*' });
  assert.equal(locked.origin, false);

  const restricted = resolveCorsOptions({
    nodeEnv: 'production',
    corsOrigin: 'https://wattscooking.example.com',
  });
  let allowedResult = null;
  restricted.origin('https://wattscooking.example.com', (_err, ok) => { allowedResult = ok; });
  assert.equal(allowedResult, true);

  let blockedResult = null;
  restricted.origin('https://evil.example.com', (_err, ok) => { blockedResult = ok; });
  assert.equal(blockedResult, false);
});

test('production app does not emit Access-Control-Allow-Origin for untrusted origins', async () => {
  const pool = { async query() { return { rows: [{ '?column?': 1 }] }; } };
  const mqttService = { isConnected: () => true };
  const app = createApp({
    config: {
      nodeEnv: 'production',
      deviceId: 'pi-home-01',
      apiToken: 'prod-token-val', // nosecret
      corsOrigin: 'https://wattscooking.example.com',
    },
    pool,
    mqttService,
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const resAllowed = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { Origin: 'https://wattscooking.example.com' },
    });
    assert.equal(resAllowed.headers.get('access-control-allow-origin'), 'https://wattscooking.example.com');

    const resBlocked = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(resBlocked.headers.get('access-control-allow-origin'), null);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
