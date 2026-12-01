import React, { useCallback, useEffect, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import './AnalyticsPage.css';

function formatInr(val) {
  if (val === null || val === undefined) return '—';
  return `₹${Number(val).toFixed(2)}`;
}

function formatPct(val) {
  if (val === null || val === undefined) return '—';
  return `${Number(val).toFixed(1)}%`;
}

export default function AnalyticsPage({ apiBase = '', deviceId = 'pi-home-01' }) {
  const [cost, setCost] = useState(null);
  const [savings, setSavings] = useState(null);
  const [forecast, setForecast] = useState(null);
  const [error, setError] = useState(null);

  const loadAnalytics = useCallback(async () => {
    try {
      const q = `device_id=${encodeURIComponent(deviceId)}&days=14`;
      const [costRes, savRes, fcRes] = await Promise.all([
        fetch(`${apiBase}/api/analytics/cost?${q}`),
        fetch(`${apiBase}/api/analytics/savings?${q}`),
        fetch(`${apiBase}/api/analytics/forecast?${q}`),
      ]);
      if (!costRes.ok || !savRes.ok || !fcRes.ok) {
        throw new Error('Failed to fetch analytics endpoints');
      }
      const [costJson, savJson, fcJson] = await Promise.all([
        costRes.json(),
        savRes.json(),
        fcRes.json(),
      ]);
      setCost(costJson);
      setSavings(savJson);
      setForecast(fcJson);
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  }, [apiBase, deviceId]);

  useEffect(() => {
    loadAnalytics();
    const timer = setInterval(loadAnalytics, 15000);
    return () => clearInterval(timer);
  }, [loadAnalytics]);

  return (
    <div className="an-container">
      <header className="an-header">
        <div>
          <h1>Energy Analytics &amp; Forecast</h1>
          <p className="an-subtitle">
            14-day ToU tariff breakdown, baseline comparison &amp; hourly projection for{' '}
            <code>{deviceId}</code>
          </p>
        </div>
        <button type="button" className="an-refresh-btn" onClick={loadAnalytics}>
          Refresh
        </button>
      </header>

      {error && <div className="an-alert error">Unable to load analytics: {error}</div>}

      {/* Savings & Bonus KPI Tiles */}
      <section className="an-tiles">
        <div className="an-tile highlight">
          <span className="an-label">Cost Savings</span>
          <strong className="an-value">{formatPct(savings?.cost_savings_pct)}</strong>
          <span className="an-sub">
            Saved {formatInr(savings?.savings_inr)} vs {formatInr(savings?.baseline_cost_inr)} baseline
          </span>
        </div>
        <div className="an-tile">
          <span className="an-label">Peak Reduction</span>
          <strong className="an-value">{formatPct(savings?.peak_reduction_pct)}</strong>
          <span className="an-sub">
            {savings ? `${savings.actual_peak_kwh} / ${savings.baseline_peak_kwh} kWh peak` : '—'}
          </span>
        </div>
        <div className="an-tile">
          <span className="an-label">Solar Self-Consumption</span>
          <strong className="an-value solar">{formatPct(savings?.solar_self_consumption_pct)}</strong>
          <span className="an-sub">
            {savings ? `${savings.solar_used_kwh} / ${savings.solar_generated_kwh} kWh used locally` : '—'}
          </span>
        </div>
        <div className="an-tile">
          <span className="an-label">Today Projected / Tomorrow</span>
          <strong className="an-value">{formatInr(forecast?.today_projected_cost_inr)}</strong>
          <span className="an-sub">
            Tomorrow est: {formatInr(forecast?.tomorrow_estimate_inr)}
          </span>
        </div>
      </section>

      {/* Cost by Day */}
      <section className="an-section">
        <h2>Daily Cost by Tariff Band vs Baseline (INR)</h2>
        <div className="an-chart-box">
          <ResponsiveContainer width="100%" height={280}>
            <BarChart data={cost?.by_day || []}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="date" tick={{ fontSize: 11 }} />
              <YAxis unit=" ₹" tick={{ fontSize: 12 }} />
              <Tooltip />
              <Legend />
              <Bar dataKey="off_peak_inr" stackId="actual" name="Off-Peak (₹)" fill="#22c55e" />
              <Bar dataKey="normal_inr" stackId="actual" name="Normal (₹)" fill="#3b82f6" />
              <Bar dataKey="peak_inr" stackId="actual" name="Peak (₹)" fill="#f59e0b" />
              <Bar dataKey="baseline_inr" name="Baseline (No Shed, ₹)" fill="#cbd5e1" />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </section>

      <div className="an-two-col">
        {/* Cost by Band */}
        <section className="an-section">
          <h2>Cost &amp; Energy by Tariff Band</h2>
          <div className="an-chart-box-sm">
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={cost?.by_band || []}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="band" tick={{ fontSize: 12 }} />
                <YAxis unit=" ₹" tick={{ fontSize: 12 }} />
                <Tooltip />
                <Legend />
                <Bar dataKey="actual_inr" name="Actual (₹)" fill="#2563eb" />
                <Bar dataKey="baseline_inr" name="Baseline (₹)" fill="#94a3b8" />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <table className="an-table">
            <thead>
              <tr>
                <th>Band</th>
                <th>Energy (kWh)</th>
                <th>Actual</th>
                <th>Baseline</th>
              </tr>
            </thead>
            <tbody>
              {(cost?.by_band || []).map((b) => (
                <tr key={b.band}>
                  <td><code>{b.band}</code></td>
                  <td>{b.kwh}</td>
                  <td>{formatInr(b.actual_inr)}</td>
                  <td>{formatInr(b.baseline_inr)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        {/* 24-Hour Forecast */}
        <section className="an-section">
          <h2>Hourly Cost Forecast (Hour-of-Day Avg)</h2>
          <div className="an-chart-box-sm">
            <ResponsiveContainer width="100%" height={220}>
              <AreaChart data={forecast?.hourly || []}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} interval={2} />
                <YAxis unit=" ₹" tick={{ fontSize: 12 }} />
                <Tooltip />
                <Legend />
                <Area
                  type="monotone"
                  dataKey="avg_cost_inr"
                  name="Avg Hourly Cost (₹)"
                  stroke="#7c3aed"
                  fill="#ede9fe"
                  strokeWidth={2}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <div className="an-forecast-summary">
            <div>
              <span>Today so far:</span>{' '}
              <strong>{formatInr(forecast?.today_actual_cost_inr)}</strong>
            </div>
            <div>
              <span>Today projected:</span>{' '}
              <strong>{formatInr(forecast?.today_projected_cost_inr)}</strong>
            </div>
            <div>
              <span>Tomorrow estimate:</span>{' '}
              <strong>{formatInr(forecast?.tomorrow_estimate_inr)}</strong>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
