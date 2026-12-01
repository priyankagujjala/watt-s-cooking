import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import './LivePage.css';

const RELAY_META = {
  ac: { label: 'Air Conditioner', shedOrder: 'Shed #1', essential: false },
  ev_charger: { label: 'EV Charger', shedOrder: 'Shed #2', essential: false },
  water_heater: { label: 'Water Heater', shedOrder: 'Shed #3', essential: false },
  lighting: { label: 'Essential Lighting', shedOrder: 'Never Shed', essential: true },
};

const TARIFF_LABELS = {
  off_peak: { label: 'Off-Peak', rate: '4 INR/kWh', cls: 'off-peak' },
  normal: { label: 'Normal', rate: '6 INR/kWh', cls: 'normal' },
  peak: { label: 'Peak', rate: '9 INR/kWh', cls: 'peak' },
};

function formatTimeShort(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export default function LivePage({
  apiBase = '',
  apiToken = '',
  deviceId = 'pi-home-01',
  wsUrl = null,
}) {
  const [live, setLive] = useState(null);
  const [history, setHistory] = useState([]);
  const [commands, setCommands] = useState([]);
  const [error, setError] = useState(null);
  const [cmdFeedback, setCmdFeedback] = useState(null);
  const [sendingKey, setSendingKey] = useState(null);

  const loadInitial = useCallback(async () => {
    try {
      const [liveRes, readRes, cmdRes] = await Promise.all([
        fetch(`${apiBase}/api/live?device_id=${encodeURIComponent(deviceId)}`),
        fetch(`${apiBase}/api/readings?device_id=${encodeURIComponent(deviceId)}&limit=90`),
        fetch(`${apiBase}/api/commands?device_id=${encodeURIComponent(deviceId)}&limit=15`),
      ]);
      if (!liveRes.ok) throw new Error(`/api/live HTTP ${liveRes.status}`);
      if (!readRes.ok) throw new Error(`/api/readings HTTP ${readRes.status}`);
      const liveJson = await liveRes.json();
      const readJson = await readRes.json();
      const cmdJson = cmdRes.ok ? await cmdRes.json() : { items: [] };
      setLive(liveJson);
      setHistory(readJson.items || []);
      setCommands(cmdJson.items || []);
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  }, [apiBase, deviceId]);

  useEffect(() => {
    loadInitial();
    const timer = setInterval(loadInitial, 5000);
    return () => clearInterval(timer);
  }, [loadInitial]);

  useEffect(() => {
    if (!wsUrl) return undefined;
    const ws = new WebSocket(wsUrl);
    ws.onmessage = (event) => {
      try {
        const frame = JSON.parse(event.data);
        if (frame.type === 'telemetry' && frame.data?.device_id === deviceId) {
          const env = frame.data;
          const row = {
            device_id: env.device_id,
            seq: env.seq,
            ts: env.ts,
            total_power_w: env.data.total_power_w,
            solar_power_w: env.data.solar_power_w,
            net_load_w: env.data.net_load_w,
            tariff_band: env.data.tariff_band,
            limit_w: env.data.limit_w,
            relays: env.data.relays,
            buffered: env.buffered,
          };
          setHistory((prev) => [...prev.slice(-89), row]);
          setLive((prev) => ({
            ...(prev || {}),
            device: { ...(prev?.device || { device_id: deviceId }), online: true, last_seen: env.ts },
            latest_reading: row,
            relays: Object.fromEntries(
              Object.keys(RELAY_META).map((name) => [
                name,
                {
                  ...(prev?.relays?.[name] || { relay: name, last_reason: 'startup' }),
                  state: Boolean(env.data.relays?.[name]),
                },
              ]),
            ),
          }));
        } else if (frame.type === 'relay_event' && frame.data?.device_id === deviceId) {
          const env = frame.data;
          const d = env.data || {};
          setLive((prev) => {
            if (!prev) return prev;
            const prevRelays = prev.relays || {};
            return {
              ...prev,
              relays: {
                ...prevRelays,
                [d.relay]: {
                  ...(prevRelays[d.relay] || { relay: d.relay }),
                  state: Boolean(d.state),
                  last_reason: d.reason,
                  last_changed_ts: env.ts,
                  detect_to_actuate_ms: d.detect_to_actuate_ms,
                },
              },
            };
          });
        } else if (frame.type === 'status' && frame.data?.device_id === deviceId) {
          setLive((prev) => ({
            ...(prev || {}),
            device: { ...(prev?.device || { device_id: deviceId }), ...frame.data },
          }));
        }
      } catch {
        // ignore malformed frames
      }
    };
    return () => ws.close();
  }, [deviceId, wsUrl]);

  const sendCommand = async (key, type, payload) => {
    setSendingKey(key);
    setCmdFeedback(null);
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (apiToken) {
        headers.Authorization = `Bearer ${apiToken}`;
      }
      const res = await fetch(`${apiBase}/api/commands`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ device_id: deviceId, type, payload }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      setCmdFeedback({ type: 'success', message: `Sent ${type} command (${json.status}).` });
      loadInitial();
    } catch (err) {
      setCmdFeedback({ type: 'error', message: `Command failed: ${err.message}` });
    } finally {
      setSendingKey(null);
    }
  };

  const chartData = useMemo(
    () =>
      history.map((r) => ({
        ...r,
        timeLabel: formatTimeShort(r.ts),
      })),
    [history],
  );

  const latest = live?.latest_reading;
  const sync = live?.sync_state || {};
  const bandKey = latest?.tariff_band || 'normal';
  const bandInfo = TARIFF_LABELS[bandKey] || TARIFF_LABELS.normal;
  const online = Boolean(live?.device?.online);
  const backlog = Number(sync.backlog || 0);

  return (
    <div className="live-container">
      <header className="live-header">
        <div>
          <h1>Live Home Energy</h1>
          <p className="live-subtitle">
            Device <code>{deviceId}</code> · Seq <code>{latest?.seq ?? '—'}</code> · Last seen{' '}
            <span>{formatTimeShort(live?.device?.last_seen)}</span>
          </p>
        </div>
        <div className="live-chips">
          <span className={`live-chip tariff ${bandInfo.cls}`}>
            Tariff: {bandInfo.label} ({bandInfo.rate})
          </span>
          <span className={`live-chip sync ${backlog > 0 ? 'pending' : 'synced'}`}>
            {backlog > 0 ? `Sync Backlog: ${backlog}` : 'Synced (0 backlog)'}
          </span>
          <span className={`live-chip status ${online ? 'online' : 'offline'}`}>
            {online ? 'ONLINE' : 'OFFLINE'}
          </span>
        </div>
      </header>

      {error && <div className="live-alert error">Unable to load live data: {error}</div>}
      {cmdFeedback && <div className={`live-alert ${cmdFeedback.type}`}>{cmdFeedback.message}</div>}

      <section className="live-metrics">
        <div className="live-metric-card">
          <span className="live-metric-label">Total Load</span>
          <strong className="live-metric-val">
            {latest ? `${Math.round(latest.total_power_w)} W` : '—'}
          </strong>
        </div>
        <div className="live-metric-card">
          <span className="live-metric-label">Solar Output</span>
          <strong className="live-metric-val solar">
            {latest ? `${Math.round(latest.solar_power_w)} W` : '—'}
          </strong>
        </div>
        <div className="live-metric-card">
          <span className="live-metric-label">Net Grid Draw</span>
          <strong className="live-metric-val net">
            {latest ? `${Math.round(latest.net_load_w)} W` : '—'}
          </strong>
        </div>
        <div className="live-metric-card">
          <span className="live-metric-label">Active Limit</span>
          <strong className="live-metric-val limit">
            {latest ? `${Math.round(latest.limit_w)} W` : '—'}
          </strong>
        </div>
      </section>

      <section className="live-section">
        <h2>Power Telemetry (Total vs Solar vs Net vs Limit)</h2>
        <div className="live-chart-box">
          <ResponsiveContainer width="100%" height={290}>
            <LineChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="timeLabel" tick={{ fontSize: 12 }} />
              <YAxis unit=" W" tick={{ fontSize: 12 }} />
              <Tooltip />
              <Legend />
              <Line type="monotone" dataKey="total_power_w" name="Total Load (W)" stroke="#2563eb" strokeWidth={2} dot={false} />
              <Line type="monotone" dataKey="solar_power_w" name="Solar (W)" stroke="#16a34a" strokeWidth={2} dot={false} />
              <Line type="monotone" dataKey="net_load_w" name="Net Grid (W)" stroke="#7c3aed" strokeWidth={2} dot={false} />
              <Line type="stepAfter" dataKey="limit_w" name="Limit (W)" stroke="#dc2626" strokeDasharray="6 4" strokeWidth={2} dot={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </section>

      <section className="live-section">
        <div className="live-section-head">
          <h2>Appliance Relays &amp; Remote Control</h2>
          <button
            type="button"
            className="live-btn secondary"
            disabled={sendingKey !== null}
            onClick={() => sendCommand('clear', 'clear_overrides', {})}
          >
            {sendingKey === 'clear' ? 'Clearing...' : 'Clear Overrides'}
          </button>
        </div>
        <div className="live-relay-grid">
          {Object.entries(RELAY_META).map(([key, meta]) => {
            const info = live?.relays?.[key] || { state: true, last_reason: 'startup' };
            const isOn = Boolean(info.state);
            return (
              <div key={key} className={`live-relay-card ${isOn ? 'on' : 'off'}`}>
                <div className="live-relay-top">
                  <div>
                    <h3>{meta.label}</h3>
                    <span className="live-relay-order">{meta.shedOrder}</span>
                  </div>
                  <span className={`live-relay-pill ${isOn ? 'on' : 'off'}`}>
                    {isOn ? 'ON' : 'SHED / OFF'}
                  </span>
                </div>
                <div className="live-relay-meta">
                  <span>Last reason: <strong>{info.last_reason || 'startup'}</strong></span>
                  {info.last_changed_ts && (
                    <span>Updated: {formatTimeShort(info.last_changed_ts)}</span>
                  )}
                </div>
                {meta.essential ? (
                  <span className="live-protected-note">Protected — never shed</span>
                ) : (
                  <button
                    type="button"
                    className={`live-btn ${isOn ? 'turn-off' : 'turn-on'}`}
                    disabled={sendingKey !== null}
                    onClick={() => sendCommand(key, 'set_relay', { relay: key, state: !isOn })}
                  >
                    {sendingKey === key ? 'Sending...' : isOn ? 'Turn Off' : 'Turn On'}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section className="live-section">
        <h2>Recent Command History</h2>
        <div className="live-table-wrap">
          <table className="live-table">
            <thead>
              <tr>
                <th>Sent</th>
                <th>Type</th>
                <th>Payload</th>
                <th>Status</th>
                <th>RTT</th>
              </tr>
            </thead>
            <tbody>
              {commands.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', color: '#64748b' }}>
                    No remote commands sent yet.
                  </td>
                </tr>
              ) : (
                commands.map((c) => (
                  <tr key={c.cmd_id}>
                    <td>{formatTimeShort(c.sent_at)}</td>
                    <td><code>{c.type}</code></td>
                    <td><code>{JSON.stringify(c.payload)}</code></td>
                    <td>
                      <span className={`live-cmd-status ${c.status}`}>{c.status}</span>
                    </td>
                    <td>{c.rtt_ms != null ? `${c.rtt_ms} ms` : '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
