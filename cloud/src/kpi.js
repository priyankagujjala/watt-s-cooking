/**
 * Compute percentile value from an array of numbers.
 */
export function percentile(values, p) {
  if (!values || values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx] * 10) / 10;
}

/**
 * Build the /api/kpi response payload matching dashboard/src/pages/SystemHealthKpis.jsx.
 */
export async function getDeviceKpi(pool, deviceId) {
  const [devRes, syncRes, failoverRes, latencyRes, cmdRes] = await Promise.all([
    pool.query('SELECT device_id, online, last_seen FROM devices WHERE device_id = $1', [deviceId]),
    pool.query('SELECT * FROM sync_state WHERE device_id = $1', [deviceId]),
    pool.query(
      `SELECT detect_to_actuate_ms
       FROM relay_events
       WHERE device_id = $1 AND detect_to_actuate_ms IS NOT NULL
       ORDER BY ts ASC, seq ASC`,
      [deviceId],
    ),
    pool.query(
      `SELECT ts, rtt_ms
       FROM latency_samples
       WHERE device_id = $1
       ORDER BY ts DESC
       LIMIT 60`,
      [deviceId],
    ),
    pool.query(
      `SELECT rtt_ms
       FROM commands
       WHERE device_id = $1 AND rtt_ms IS NOT NULL
       ORDER BY sent_at DESC
       LIMIT 1`,
      [deviceId],
    ),
  ]);

  const dev = devRes.rows[0] || { device_id: deviceId, online: false };
  const syncRow = syncRes.rows[0] || {
    last_contiguous_seq: 0,
    highest_seq: 0,
    total_received: 0,
    duplicates_dropped: 0,
    gaps_detected: 0,
  };

  const failoverMs = failoverRes.rows.map((r) => Number(r.detect_to_actuate_ms));
  const failover = failoverMs.length === 0
    ? { count: 0, last_ms: null, avg_ms: null, max_ms: null }
    : {
        count: failoverMs.length,
        last_ms: Math.round(failoverMs[failoverMs.length - 1] * 10) / 10,
        avg_ms: Math.round((failoverMs.reduce((a, b) => a + b, 0) / failoverMs.length) * 10) / 10,
        max_ms: Math.round(Math.max(...failoverMs) * 10) / 10,
      };

  const samplesChrono = [...latencyRes.rows].reverse();
  const rtts = samplesChrono.map((r) => Number(r.rtt_ms));
  const avgRtt = rtts.length > 0
    ? Math.round((rtts.reduce((a, b) => a + b, 0) / rtts.length) * 10) / 10
    : null;
  const p95Rtt = percentile(rtts, 95);

  const rollingWindow = [];
  const history = samplesChrono.map((s) => {
    rollingWindow.push(Number(s.rtt_ms));
    if (rollingWindow.length > 20) rollingWindow.shift();
    const wAvg = rollingWindow.reduce((a, b) => a + b, 0) / rollingWindow.length;
    const wP95 = percentile(rollingWindow, 95);
    return {
      ts: new Date(s.ts).toISOString().slice(11, 19),
      avg_rtt_ms: Math.round(wAvg * 10) / 10,
      p95_rtt_ms: wP95,
    };
  });

  const highestSeq = Number(syncRow.highest_seq || 0);
  const totalReceived = Number(syncRow.total_received || 0);
  const lastContiguous = Number(syncRow.last_contiguous_seq || 0);
  const missing = Math.max(0, highestSeq - totalReceived);
  const backlog = Math.max(0, highestSeq - lastContiguous);

  return {
    device_id: deviceId,
    online: Boolean(dev.online),
    failover,
    latency: {
      avg_rtt_ms: avgRtt,
      p95_rtt_ms: p95Rtt,
      cmd_rtt_ms: cmdRes.rows[0]?.rtt_ms != null ? Number(cmdRes.rows[0].rtt_ms) : null,
      history,
    },
    sync: {
      sent: highestSeq,
      received: totalReceived,
      duplicates_dropped: Number(syncRow.duplicates_dropped || 0),
      missing,
      backlog,
      last_contiguous_seq: lastContiguous,
      highest_seq: highestSeq,
    },
  };
}
