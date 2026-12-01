import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceContiguousSeq, ingestWithSyncTracking } from '../src/sync.js';
import { handleDeviceStatus, handlePong, sweepSilentDevices } from '../src/monitor.js';

function createStatefulSyncMockPool() {
  const readings = new Map();
  const relayEvents = new Map();
  const syncStates = new Map();
  const devices = new Map();
  const latencySamples = [];

  return {
    readings,
    relayEvents,
    syncStates,
    devices,
    latencySamples,
    async query(sql, params = []) {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
      if (sql.includes('INSERT INTO devices') && sql.includes('ON CONFLICT (device_id) DO UPDATE')) {
        if (params.length === 1) {
          devices.set(params[0], { device_id: params[0], online: true, last_seen: new Date().toISOString() });
        } else {
          devices.set(params[0], { device_id: params[0], online: params[1], last_seen: params[2] });
        }
        return { rowCount: 1 };
      }
      if (sql.includes('INSERT INTO readings')) {
        const key = `${params[0]}:${params[1]}`;
        if (readings.has(key)) return { rowCount: 0 };
        readings.set(key, { device_id: params[0], seq: params[1] });
        return { rowCount: 1 };
      }
      if (sql.includes('INSERT INTO relay_events')) {
        const key = `${params[0]}:${params[1]}`;
        if (relayEvents.has(key)) return { rowCount: 0 };
        relayEvents.set(key, { device_id: params[0], seq: params[1] });
        return { rowCount: 1 };
      }
      if (sql.includes('INSERT INTO sync_state')) {
        if (!syncStates.has(params[0])) {
          syncStates.set(params[0], {
            last_contiguous_seq: 0,
            highest_seq: 0,
            total_received: 0,
            duplicates_dropped: 0,
            gaps_detected: 0,
          });
        }
        return { rowCount: 1 };
      }
      if (sql.includes('SELECT last_contiguous_seq')) {
        return { rows: [syncStates.get(params[0])] };
      }
      if (sql.includes('FROM readings WHERE device_id = $1 AND seq > $2')) {
        const deviceId = params[0];
        const minSeq = params[1];
        const seqs = [];
        for (const r of readings.values()) {
          if (r.device_id === deviceId && r.seq > minSeq) seqs.push({ seq: r.seq });
        }
        for (const ev of relayEvents.values()) {
          if (ev.device_id === deviceId && ev.seq > minSeq) seqs.push({ seq: ev.seq });
        }
        seqs.sort((a, b) => a.seq - b.seq);
        return { rows: seqs };
      }
      if (sql.includes('UPDATE sync_state')) {
        syncStates.set(params[0], {
          last_contiguous_seq: params[1],
          highest_seq: params[2],
          total_received: params[3],
          duplicates_dropped: params[4],
          gaps_detected: params[5],
        });
        return { rowCount: 1 };
      }
      if (sql.includes('UPDATE devices') && sql.includes('SET online = FALSE')) {
        const cutoff = new Date(params[0]).getTime();
        const turnedOff = [];
        for (const d of devices.values()) {
          if (d.online && (!d.last_seen || new Date(d.last_seen).getTime() < cutoff)) {
            d.online = false;
            turnedOff.push({ device_id: d.device_id, last_seen: d.last_seen });
          }
        }
        return { rows: turnedOff };
      }
      if (sql.includes('INSERT INTO latency_samples')) {
        latencySamples.push({ device_id: params[0], ts: params[1], rtt_ms: params[2] });
        return { rowCount: 1 };
      }
      return { rows: [] };
    },
  };
}

function makeTel(seq, buffered = false) {
  return {
    device_id: 'pi-home-01',
    seq,
    kind: 'telemetry',
    ts: '2026-12-01T15:00:00Z',
    buffered,
    data: { total_power_w: 500, solar_power_w: 0, net_load_w: 500, tariff_band: 'normal', limit_w: 4000, relays: {} },
  };
}

test('advanceContiguousSeq advances only through consecutive integers', () => {
  assert.equal(advanceContiguousSeq(0, [1, 2, 3, 5, 6]), 3);
  assert.equal(advanceContiguousSeq(3, [4, 5, 6]), 6);
  assert.equal(advanceContiguousSeq(3, [5, 6]), 3);
});

test('ingestWithSyncTracking handles out-of-order gaps, batch replay, and duplicate counting', async () => {
  const pool = createStatefulSyncMockPool();

  // Receive seq 1, then seq 4 (gap at 2, 3)
  await ingestWithSyncTracking(pool, 'pi-home-01', [makeTel(1)]);
  const afterGap = await ingestWithSyncTracking(pool, 'pi-home-01', [makeTel(4)]);
  assert.equal(afterGap.syncState.last_contiguous_seq, 1);
  assert.equal(afterGap.syncState.highest_seq, 4);
  assert.equal(afterGap.syncState.gaps_detected, 1);
  assert.equal(afterGap.syncState.missing, 2);

  // Sync batch fills 2, 3 and re-sends 1, 4 (duplicates)
  const afterSync = await ingestWithSyncTracking(pool, 'pi-home-01', [
    makeTel(1, true),
    makeTel(2, true),
    makeTel(3, true),
    makeTel(4, true),
  ]);
  assert.equal(afterSync.syncState.last_contiguous_seq, 4);
  assert.equal(afterSync.syncState.total_received, 4);
  assert.equal(afterSync.syncState.duplicates_dropped, 2);
  assert.equal(afterSync.syncState.missing, 0);
  assert.equal(afterSync.syncState.backlog, 0);
});

test('handleDeviceStatus, sweepSilentDevices, and handlePong track presence and RTT', async () => {
  const pool = createStatefulSyncMockPool();
  const broadcasts = [];
  const wsHub = { broadcast: (type, data) => broadcasts.push({ type, data }) };

  const staleTs = new Date(Date.now() - 60000).toISOString();
  await handleDeviceStatus(pool, 'pi-home-01', { online: true, ts: staleTs }, wsHub);
  assert.equal(pool.devices.get('pi-home-01').online, true);

  const swept = await sweepSilentDevices(pool, 15000, wsHub);
  assert.equal(swept, 1);
  assert.equal(pool.devices.get('pi-home-01').online, false);
  assert.equal(broadcasts.at(-1).type, 'status');
  assert.equal(broadcasts.at(-1).data.online, false);

  const pong = await handlePong(pool, 'pi-home-01', {
    id: 'p1',
    sent_ts: new Date(Date.now() - 18).toISOString(),
  });
  assert.ok(pong.rtt_ms >= 0);
  assert.equal(pool.latencySamples.length, 1);
});
