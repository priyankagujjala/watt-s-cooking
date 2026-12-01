import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCostAndSavings,
  computeHourlyForecast,
  DEFAULT_TARIFF_RATES,
} from '../src/analytics.js';
import { getDeviceKpi, percentile } from '../src/kpi.js';
import { buildSyntheticHistory } from '../seed/generate_history.js';

test('computeCostAndSavings computes actual, baseline, savings %, peak reduction %, and solar self-consumption %', () => {
  // Two 1-hour-spaced readings during peak where AC (1500W) was shed, solar=500W, total=2000W -> net=1500W
  // Note: interval is clamped to 0.25h per step for large gaps, so use 15-min steps (0.25h)
  const readings = [
    {
      ts: '2026-12-01T18:00:00Z',
      total_power_w: 2000,
      solar_power_w: 500,
      net_load_w: 1500,
      tariff_band: 'peak',
      limit_w: 2500,
      relays: { ac: false, ev_charger: true, water_heater: true, lighting: true },
    },
    {
      ts: '2026-12-01T18:15:00Z',
      total_power_w: 2000,
      solar_power_w: 500,
      net_load_w: 1500,
      tariff_band: 'peak',
      limit_w: 2500,
      relays: { ac: false, ev_charger: true, water_heater: true, lighting: true },
    },
  ];

  const out = computeCostAndSavings(readings, DEFAULT_TARIFF_RATES);
  // Each reading = 0.25h -> total 0.5h. Actual net = 1.5 kW * 0.5h = 0.75 kWh * 9 INR = 6.75 INR
  // Baseline adds 1500W (ac shed) -> 3.0 kW * 0.5h = 1.5 kWh * 9 INR = 13.50 INR -> 50% savings & peak reduction!
  assert.equal(out.totals.actual_cost_inr, 6.75);
  assert.equal(out.totals.baseline_cost_inr, 13.5);
  assert.equal(out.savings.cost_savings_pct, 50);
  assert.equal(out.savings.peak_reduction_pct, 50);
  assert.equal(out.savings.solar_self_consumption_pct, 100);
});

test('computeHourlyForecast generates 24 hourly buckets and tomorrow estimate', () => {
  const { readings } = buildSyntheticHistory({ days: 2, now: new Date('2026-12-01T12:00:00Z') });
  const fc = computeHourlyForecast(readings, DEFAULT_TARIFF_RATES, new Date('2026-12-01T12:00:00Z'));
  assert.equal(fc.hourly.length, 24);
  assert.ok(fc.tomorrow_estimate_inr > 0);
  assert.ok(fc.today_projected_cost_inr >= fc.today_actual_cost_inr);
});

test('buildSyntheticHistory produces 14 days with negative seqs and relay events', () => {
  const { readings, relayEvents, latencySamples } = buildSyntheticHistory({ days: 14 });
  assert.equal(readings.length, 14 * 24 * 4);
  assert.ok(readings.every((r) => r.seq < 0));
  assert.ok(relayEvents.length >= 14);
  assert.ok(latencySamples.length >= 10);
});

test('getDeviceKpi returns failover, latency avg/p95, and sync stats matching UI contract', async () => {
  const mockPool = {
    async query(sql) {
      if (sql.includes('FROM devices')) return { rows: [{ device_id: 'pi-home-01', online: true }] };
      if (sql.includes('FROM sync_state')) {
        return {
          rows: [{
            last_contiguous_seq: 50,
            highest_seq: 50,
            total_received: 50,
            duplicates_dropped: 2,
          }],
        };
      }
      if (sql.includes('FROM relay_events')) {
        return { rows: [{ detect_to_actuate_ms: 10 }, { detect_to_actuate_ms: 20 }] };
      }
      if (sql.includes('FROM latency_samples')) {
        return {
          rows: [
            { ts: '2026-12-01T15:00:10Z', rtt_ms: 30 },
            { ts: '2026-12-01T15:00:00Z', rtt_ms: 10 },
          ],
        };
      }
      if (sql.includes('FROM commands')) return { rows: [{ rtt_ms: 24 }] };
      return { rows: [] };
    },
  };

  assert.equal(percentile([10, 20, 30, 40, 100], 95), 100);
  const kpi = await getDeviceKpi(mockPool, 'pi-home-01');
  assert.equal(kpi.online, true);
  assert.deepEqual(kpi.failover, { count: 2, last_ms: 20, avg_ms: 15, max_ms: 20 });
  assert.equal(kpi.latency.avg_rtt_ms, 20);
  assert.equal(kpi.latency.p95_rtt_ms, 30);
  assert.equal(kpi.latency.cmd_rtt_ms, 24);
  assert.equal(kpi.latency.history.length, 2);
  assert.deepEqual(kpi.sync, {
    sent: 50,
    received: 50,
    duplicates_dropped: 2,
    missing: 0,
    backlog: 0,
    last_contiguous_seq: 50,
    highest_seq: 50,
  });
});
