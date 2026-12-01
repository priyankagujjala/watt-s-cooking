import React, { useEffect, useState, useCallback } from 'react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from 'recharts';
import './SystemHealthKpis.css';

/**
 * System Health & KPIs Page (Member A — T4.2)
 *
 * Displays:
 * - Autonomous Edge Failover stats (last, avg, max detect_to_actuate_ms)
 * - Network Latency chart (average and p95 RTT over time)
 * - Sync Integrity table (sent, received, duplicates dropped, missing, backlog)
 * - Simulator Fault-Injection buttons (cut network 30s, spike load, force peak)
 *
 * Consumes GET /api/kpi, optional WebSocket /ws updates, and POST /api/sim (or /api/commands).
 */
export default function SystemHealthKpis({
  apiBase = '',
  apiToken = '',
  deviceId = 'pi-home-01',
  wsUrl = null,
}) {
  const [kpi, setKpi] = useState({
    device_id: deviceId,
    online: true,
    failover: { count: 0, last_ms: null, avg_ms: null, max_ms: null },
    latency: { avg_rtt_ms: null, p95_rtt_ms: null, cmd_rtt_ms: null, history: [] },
    sync: {
      sent: 0,
      received: 0,
      duplicates_dropped: 0,
      missing: 0,
      backlog: 0,
      last_contiguous_seq: 0,
      highest_seq: 0,
    },
  });
  const [actionStatus, setActionStatus] = useState(null);
  const [loadingFault, setLoadingFault] = useState(null);

  const fetchKpi = useCallback(async () => {
    try {
      const res = await fetch(`${apiBase}/api/kpi?device_id=${encodeURIComponent(deviceId)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setKpi((prev) => ({
        ...prev,
        ...data,
        failover: { ...prev.failover, ...(data.failover || {}) },
        latency: { ...prev.latency, ...(data.latency || {}) },
        sync: { ...prev.sync, ...(data.sync || {}) },
      }));
    } catch (err) {
      setActionStatus({ type: 'error', message: `Failed to fetch KPIs: ${err.message}` });
    }
  }, [apiBase, deviceId]);

  useEffect(() => {
    fetchKpi();
    const timer = setInterval(fetchKpi, 3000);
    return () => clearInterval(timer);
  }, [fetchKpi]);

  useEffect(() => {
    if (!wsUrl) return undefined;
    let ws;
    try {
      ws = new WebSocket(wsUrl);
      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'kpi' && msg.data) {
            setKpi((prev) => ({ ...prev, ...msg.data }));
          }
        } catch {
          // ignore malformed frames
        }
      };
    } catch {
      // WebSocket optional when polling
    }
    return () => {
      if (ws) ws.close();
    };
  }, [wsUrl]);

  const triggerFault = async (faultType, payload) => {
    setLoadingFault(faultType);
    setActionStatus(null);
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (apiToken) {
        headers.Authorization = `Bearer ${apiToken}`;
      }
      const res = await fetch(`${apiBase}/api/commands`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          device_id: deviceId,
          topic: 'sim',
          type: faultType,
          payload,
        }),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(text || `HTTP ${res.status}`);
      }
      setActionStatus({
        type: 'success',
        message: `Triggered ${faultType} simulation.`,
      });
    } catch (err) {
      setActionStatus({
        type: 'error',
        message: `Fault injection failed: ${err.message}`,
      });
    } finally {
      setLoadingFault(null);
    }
  };

  const formatMs = (val) => (val === null || val === undefined ? '—' : `${Number(val).toFixed(1)} ms`);

  return (
    <div className="shk-container">
      <header className="shk-header">
        <div>
          <h1>System Health &amp; KPIs</h1>
          <p className="shk-subtitle">
            Edge Device: <code>{kpi.device_id || deviceId}</code>
          </p>
        </div>
        <span className={`shk-badge ${kpi.online ? 'online' : 'offline'}`}>
          {kpi.online ? 'ONLINE' : 'OFFLINE (Autonomous Mode)'}
        </span>
      </header>

      {actionStatus && (
        <div className={`shk-alert ${actionStatus.type}`}>
          {actionStatus.message}
        </div>
      )}

      {/* Failover Stats */}
      <section className="shk-section">
        <h2>Autonomous Edge Failover Latency (Target &lt; 1000 ms)</h2>
        <div className="shk-cards">
          <div className="shk-card">
            <span className="shk-label">Last Failover</span>
            <strong className="shk-value">{formatMs(kpi.failover.last_ms)}</strong>
          </div>
          <div className="shk-card">
            <span className="shk-label">Average Failover</span>
            <strong className="shk-value">{formatMs(kpi.failover.avg_ms)}</strong>
          </div>
          <div className="shk-card">
            <span className="shk-label">Max Failover</span>
            <strong className="shk-value">{formatMs(kpi.failover.max_ms)}</strong>
          </div>
          <div className="shk-card">
            <span className="shk-label">Shed Events</span>
            <strong className="shk-value">{kpi.failover.count ?? 0}</strong>
          </div>
        </div>
      </section>

      {/* Latency Chart */}
      <section className="shk-section">
        <div className="shk-section-row">
          <h2>Network Latency (Ping/Pong RTT &amp; Command RTT)</h2>
          <div className="shk-inline-stats">
            <span>Avg RTT: <strong>{formatMs(kpi.latency.avg_rtt_ms)}</strong></span>
            <span>p95 RTT: <strong>{formatMs(kpi.latency.p95_rtt_ms)}</strong></span>
            <span>Cmd RTT: <strong>{formatMs(kpi.latency.cmd_rtt_ms)}</strong></span>
          </div>
        </div>
        <div className="shk-chart-box">
          <ResponsiveContainer width="100%" height={260}>
            <LineChart data={kpi.latency.history || []}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="ts" tick={{ fontSize: 12 }} />
              <YAxis unit=" ms" tick={{ fontSize: 12 }} />
              <Tooltip />
              <Legend />
              <Line
                type="monotone"
                dataKey="avg_rtt_ms"
                name="Avg RTT (ms)"
                stroke="#2563eb"
                strokeWidth={2}
                dot={false}
              />
              <Line
                type="monotone"
                dataKey="p95_rtt_ms"
                name="p95 RTT (ms)"
                stroke="#f59e0b"
                strokeWidth={2}
                dot={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </section>

      {/* Sync Integrity Table */}
      <section className="shk-section">
        <h2>Data Integrity &amp; Store-and-Forward Sync</h2>
        <div className="shk-table-wrap">
          <table className="shk-table">
            <thead>
              <tr>
                <th>Sent (Edge Outbox)</th>
                <th>Received (Cloud Unique)</th>
                <th>Duplicates Dropped</th>
                <th>Missing Sequences</th>
                <th>Pending Backlog</th>
                <th>Contiguous / Highest Seq</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>{kpi.sync.sent}</td>
                <td>{kpi.sync.received}</td>
                <td>{kpi.sync.duplicates_dropped}</td>
                <td className={kpi.sync.missing === 0 ? 'shk-ok' : 'shk-err'}>
                  {kpi.sync.missing}
                </td>
                <td>{kpi.sync.backlog}</td>
                <td>
                  {kpi.sync.last_contiguous_seq} / {kpi.sync.highest_seq}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* Simulator Fault Injection Controls */}
      <section className="shk-section">
        <h2>Fault Injection Controls (Simulator Mode Only)</h2>
        <div className="shk-actions">
          <button
            type="button"
            className="shk-btn danger"
            disabled={loadingFault !== null}
            onClick={() => triggerFault('network_cut', { duration_s: 30 })}
          >
            {loadingFault === 'network_cut' ? 'Cutting Network...' : 'Cut Network (30 s)'}
          </button>
          <button
            type="button"
            className="shk-btn warning"
            disabled={loadingFault !== null}
            onClick={() => triggerFault('spike_load', { watts: 3000, duration_s: 20 })}
          >
            {loadingFault === 'spike_load' ? 'Injecting Spike...' : 'Spike Load (+3000 W, 20 s)'}
          </button>
          <button
            type="button"
            className="shk-btn primary"
            disabled={loadingFault !== null}
            onClick={() => triggerFault('force_band', { band: 'peak', duration_s: 60 })}
          >
            {loadingFault === 'force_band' ? 'Forcing Peak...' : 'Force Peak Tariff (60 s)'}
          </button>
        </div>
      </section>
    </div>
  );
}
