export const DEFAULT_TARIFF_RATES = {
  off_peak: 4.0,
  normal: 6.0,
  peak: 9.0,
};

const SHEDDABLE_RATED_HOME_W = {
  ac: 1500,
  ev_charger: 3300,
  water_heater: 2000,
};

const SHEDDABLE_RATED_BENCH_W = {
  ac: 100,
  ev_charger: 60,
  water_heater: 100,
};

/**
 * Determine tariff rate (INR/kWh) for a reading's band.
 */
export function rateForBand(band, rateMap = DEFAULT_TARIFF_RATES) {
  return Number(rateMap[band] ?? DEFAULT_TARIFF_RATES[band] ?? 6.0);
}

/**
 * Estimate baseline total load (without autonomous load shedding) for one reading.
 */
export function estimateBaselineWatts(reading) {
  const totalW = Number(reading.total_power_w || 0);
  const solarW = Number(reading.solar_power_w || 0);
  const limitW = Number(reading.limit_w || 4000);
  const relays = reading.relays || {};
  const ratedTable = limitW <= 500 ? SHEDDABLE_RATED_BENCH_W : SHEDDABLE_RATED_HOME_W;

  let shedWatts = 0;
  for (const [relay, rated] of Object.entries(ratedTable)) {
    if (relays[relay] === false) {
      shedWatts += rated;
    }
  }
  const baselineTotalW = totalW + shedWatts;
  const baselineNetW = Math.max(0, baselineTotalW - solarW);
  return { baselineTotalW, baselineNetW };
}

/**
 * Compute interval durations (in hours) for chronological readings.
 * Clamps large gaps to avoid inflating energy totals across offline windows.
 */
export function computeIntervalHours(readings) {
  if (readings.length === 0) return [];
  const rawDiffs = [];
  for (let i = 0; i < readings.length - 1; i += 1) {
    const dtMs = new Date(readings[i + 1].ts).getTime() - new Date(readings[i].ts).getTime();
    if (dtMs > 0 && dtMs <= 3600 * 1000) {
      rawDiffs.push(dtMs / 3600000);
    }
  }
  const sorted = [...rawDiffs].sort((a, b) => a - b);
  const fallbackHours = sorted.length > 0 ? sorted[Math.floor(sorted.length / 2)] : 1 / 3600;

  return readings.map((r, i) => {
    if (i === readings.length - 1) return fallbackHours;
    const dtMs = new Date(readings[i + 1].ts).getTime() - new Date(r.ts).getTime();
    if (dtMs <= 0) return 0;
    const hours = dtMs / 3600000;
    return Math.min(hours, 0.25);
  });
}

/**
 * Compute cost by day, cost by band, baseline comparison, and Bonus KPIs
 * from a chronological array of readings and a tariff rate map.
 */
export function computeCostAndSavings(readings, rateMap = DEFAULT_TARIFF_RATES) {
  const intervals = computeIntervalHours(readings);
  const dayMap = new Map();
  const bandMap = new Map([
    ['off_peak', { band: 'off_peak', kwh: 0, actual_inr: 0, baseline_inr: 0 }],
    ['normal', { band: 'normal', kwh: 0, actual_inr: 0, baseline_inr: 0 }],
    ['peak', { band: 'peak', kwh: 0, actual_inr: 0, baseline_inr: 0 }],
  ]);

  let actualCost = 0;
  let baselineCost = 0;
  let actualPeakKwh = 0;
  let baselinePeakKwh = 0;
  let solarGenKwh = 0;
  let solarUsedKwh = 0;

  for (let i = 0; i < readings.length; i += 1) {
    const r = readings[i];
    const dtHours = intervals[i];
    if (dtHours <= 0) continue;

    const band = r.tariff_band || 'normal';
    const rate = rateForBand(band, rateMap);
    const totalW = Number(r.total_power_w || 0);
    const solarW = Number(r.solar_power_w || 0);
    const netW = Number(r.net_load_w ?? Math.max(0, totalW - solarW));
    const { baselineNetW } = estimateBaselineWatts(r);

    const actualKwh = (netW / 1000) * dtHours;
    const baseKwh = (baselineNetW / 1000) * dtHours;
    const actInr = actualKwh * rate;
    const baseInr = baseKwh * rate;

    actualCost += actInr;
    baselineCost += baseInr;

    if (band === 'peak') {
      actualPeakKwh += actualKwh;
      baselinePeakKwh += baseKwh;
    }

    solarGenKwh += (solarW / 1000) * dtHours;
    solarUsedKwh += (Math.min(totalW, solarW) / 1000) * dtHours;

    const dateKey = new Date(r.ts).toISOString().slice(0, 10);
    if (!dayMap.has(dateKey)) {
      dayMap.set(dateKey, {
        date: dateKey,
        off_peak_inr: 0,
        normal_inr: 0,
        peak_inr: 0,
        total_inr: 0,
        baseline_inr: 0,
      });
    }
    const dayEntry = dayMap.get(dateKey);
    if (band === 'off_peak' || band === 'normal' || band === 'peak') {
      dayEntry[`${band}_inr`] += actInr;
    }
    dayEntry.total_inr += actInr;
    dayEntry.baseline_inr += baseInr;

    if (!bandMap.has(band)) {
      bandMap.set(band, { band, kwh: 0, actual_inr: 0, baseline_inr: 0 });
    }
    const bEntry = bandMap.get(band);
    bEntry.kwh += actualKwh;
    bEntry.actual_inr += actInr;
    bEntry.baseline_inr += baseInr;
  }

  const round2 = (n) => Math.round(n * 100) / 100;
  const savingsInr = Math.max(0, baselineCost - actualCost);
  const costSavingsPct = baselineCost > 0 ? (savingsInr / baselineCost) * 100 : 0;
  const peakReductionPct = baselinePeakKwh > 0
    ? Math.max(0, ((baselinePeakKwh - actualPeakKwh) / baselinePeakKwh) * 100)
    : 0;
  const solarSelfPct = solarGenKwh > 0
    ? Math.min(100, (solarUsedKwh / solarGenKwh) * 100)
    : 0;

  return {
    totals: {
      actual_cost_inr: round2(actualCost),
      baseline_cost_inr: round2(baselineCost),
      savings_inr: round2(savingsInr),
    },
    savings: {
      actual_cost_inr: round2(actualCost),
      baseline_cost_inr: round2(baselineCost),
      savings_inr: round2(savingsInr),
      cost_savings_pct: round2(costSavingsPct),
      peak_reduction_pct: round2(peakReductionPct),
      solar_self_consumption_pct: round2(solarSelfPct),
      actual_peak_kwh: round2(actualPeakKwh),
      baseline_peak_kwh: round2(baselinePeakKwh),
      solar_generated_kwh: round2(solarGenKwh),
      solar_used_kwh: round2(solarUsedKwh),
    },
    by_day: [...dayMap.values()].map((d) => ({
      date: d.date,
      off_peak_inr: round2(d.off_peak_inr),
      normal_inr: round2(d.normal_inr),
      peak_inr: round2(d.peak_inr),
      total_inr: round2(d.total_inr),
      baseline_inr: round2(d.baseline_inr),
    })),
    by_band: [...bandMap.values()].map((b) => ({
      band: b.band,
      kwh: round2(b.kwh),
      actual_inr: round2(b.actual_inr),
      baseline_inr: round2(b.baseline_inr),
    })),
  };
}

/**
 * Compute 24-hour forecast (today projected + tomorrow estimate) using hour-of-day averages.
 */
export function computeHourlyForecast(readings, rateMap = DEFAULT_TARIFF_RATES, now = new Date()) {
  const intervals = computeIntervalHours(readings);
  const buckets = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    kwhSum: 0,
    costSum: 0,
    hoursSum: 0,
    bandCounts: new Map(),
  }));

  const todayStr = now.toISOString().slice(0, 10);
  const currentHour = now.getUTCHours();
  let todayActualInr = 0;

  for (let i = 0; i < readings.length; i += 1) {
    const r = readings[i];
    const dtHours = intervals[i];
    if (dtHours <= 0) continue;

    const d = new Date(r.ts);
    const hour = d.getUTCHours();
    const band = r.tariff_band || 'normal';
    const rate = rateForBand(band, rateMap);
    const kwh = (Number(r.net_load_w || 0) / 1000) * dtHours;
    const cost = kwh * rate;

    const b = buckets[hour];
    b.kwhSum += kwh;
    b.costSum += cost;
    b.hoursSum += dtHours;
    b.bandCounts.set(band, (b.bandCounts.get(band) || 0) + 1);

    if (d.toISOString().slice(0, 10) === todayStr) {
      todayActualInr += cost;
    }
  }

  const defaultBandForHour = (h) => {
    if (h >= 18 && h < 22) return 'peak';
    if (h >= 22 || h < 6) return 'off_peak';
    return 'normal';
  };

  const hourly = buckets.map((b) => {
    let dominantBand = defaultBandForHour(b.hour);
    let maxCount = 0;
    for (const [band, count] of b.bandCounts.entries()) {
      if (count > maxCount) {
        maxCount = count;
        dominantBand = band;
      }
    }
    const avgKw = b.hoursSum > 0 ? b.kwhSum / b.hoursSum : 0;
    const avgCostPerHour = b.hoursSum > 0 ? b.costSum / b.hoursSum : 0;
    return {
      hour: b.hour,
      label: `${String(b.hour).padStart(2, '0')}:00`,
      band: dominantBand,
      avg_net_kw: Math.round(avgKw * 100) / 100,
      avg_cost_inr: Math.round(avgCostPerHour * 100) / 100,
    };
  });

  const remainingHoursEst = hourly
    .filter((h) => h.hour > currentHour)
    .reduce((acc, h) => acc + h.avg_cost_inr, 0);
  const tomorrowEst = hourly.reduce((acc, h) => acc + h.avg_cost_inr, 0);

  return {
    today_actual_cost_inr: Math.round(todayActualInr * 100) / 100,
    today_projected_cost_inr: Math.round((todayActualInr + remainingHoursEst) * 100) / 100,
    tomorrow_estimate_inr: Math.round(tomorrowEst * 100) / 100,
    hourly,
  };
}

/**
 * Load tariff rate map from PostgreSQL `tariffs` table.
 */
export async function loadTariffRateMap(pool) {
  const res = await pool.query('SELECT band, price_per_kwh FROM tariffs');
  const map = { ...DEFAULT_TARIFF_RATES };
  for (const row of res.rows) {
    map[row.band] = Number(row.price_per_kwh);
  }
  return map;
}

/**
 * Fetch chronological readings over the trailing N days for a device.
 */
export async function fetchReadingsForAnalytics(pool, deviceId, days = 14) {
  const since = new Date(Date.now() - Number(days) * 24 * 3600 * 1000).toISOString();
  const res = await pool.query(
    `SELECT ts, total_power_w, solar_power_w, net_load_w, tariff_band, limit_w, relays
     FROM readings
     WHERE device_id = $1 AND ts >= $2
     ORDER BY ts ASC, seq ASC`,
    [deviceId, since],
  );
  return res.rows;
}
