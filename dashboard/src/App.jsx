import React, { useMemo, useState } from 'react';
import { NavLink, Route, Routes } from 'react-router-dom';
import LivePage from './pages/LivePage.jsx';
import AnalyticsPage from './pages/AnalyticsPage.jsx';
import SystemHealthKpis from './pages/SystemHealthKpis.jsx';

function resolveWsUrl(apiBase) {
  if (import.meta.env.VITE_WS_URL) {
    return import.meta.env.VITE_WS_URL;
  }
  if (apiBase) {
    return `${apiBase.replace(/^http/, 'ws').replace(/\/$/, '')}/ws`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

export default function App() {
  const apiBase = (import.meta.env.VITE_API_BASE || '').replace(/\/$/, '');
  const wsUrl = useMemo(() => resolveWsUrl(apiBase), [apiBase]);
  const [deviceId] = useState(import.meta.env.VITE_DEVICE_ID || 'pi-home-01');
  const [apiToken, setApiToken] = useState(
    () => window.sessionStorage.getItem('wc_api_token') || import.meta.env.VITE_API_TOKEN || '',
  );
  const [tokenInput, setTokenInput] = useState(apiToken);
  const [showTokenBar, setShowTokenBar] = useState(false);

  const saveToken = (e) => {
    e.preventDefault();
    const cleaned = tokenInput.trim();
    setApiToken(cleaned);
    if (cleaned) {
      window.sessionStorage.setItem('wc_api_token', cleaned);
    } else {
      window.sessionStorage.removeItem('wc_api_token');
    }
    setShowTokenBar(false);
  };

  return (
    <div className="app-shell">
      <nav className="app-nav">
        <div className="app-nav-inner">
          <div className="app-brand">
            <span className="app-brand-mark">⚡</span>
            <span>Watt&apos;s Cooking</span>
          </div>

          <div className="app-links">
            <NavLink to="/" end className={({ isActive }) => (isActive ? 'app-link active' : 'app-link')}>
              Live
            </NavLink>
            <NavLink to="/analytics" className={({ isActive }) => (isActive ? 'app-link active' : 'app-link')}>
              Analytics
            </NavLink>
            <NavLink to="/health" className={({ isActive }) => (isActive ? 'app-link active' : 'app-link')}>
              System Health &amp; KPIs
            </NavLink>
          </div>

          <div className="app-nav-right">
            <button
              type="button"
              className={`app-token-btn ${apiToken ? 'configured' : ''}`}
              onClick={() => setShowTokenBar((v) => !v)}
              title="Configure API Bearer token for remote commands"
            >
              {apiToken ? '🔑 Token Set' : '🔒 Set API Token'}
            </button>
          </div>
        </div>

        {showTokenBar && (
          <form className="app-token-bar" onSubmit={saveToken}>
            <label htmlFor="api-token-input">API Bearer Token (stored in browser session only):</label>
            <input
              id="api-token-input"
              type="password"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="Paste API_TOKEN from .env"
            />
            <button type="submit">Save</button>
          </form>
        )}
      </nav>

      <main className="app-main">
        <Routes>
          <Route
            path="/"
            element={<LivePage apiBase={apiBase} apiToken={apiToken} deviceId={deviceId} wsUrl={wsUrl} />}
          />
          <Route
            path="/analytics"
            element={<AnalyticsPage apiBase={apiBase} deviceId={deviceId} />}
          />
          <Route
            path="/health"
            element={<SystemHealthKpis apiBase={apiBase} apiToken={apiToken} deviceId={deviceId} wsUrl={wsUrl} />}
          />
        </Routes>
      </main>
    </div>
  );
}
