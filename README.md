# Edge-to-Cloud Smart Home Energy Orchestrator

An edge-to-cloud system that autonomously manages household energy by monitoring solar production and grid consumption, performing local load shedding during peak pricing or overload conditions, and syncing data to a cloud analytics platform — all without depending on network connectivity for safety-critical decisions.

- **Execution Plan:** [PLAN.md](PLAN.md)
- **System Contracts:** [docs/contracts.md](docs/contracts.md)
- **API Reference:** [docs/api.md](docs/api.md)

---

## Architecture

```
 ┌──────────────── EDGE (Raspberry Pi, Python) ────────────────┐
 │ HAL: sensors + relays (mock/sim now, real drivers later)    │
 │ Rule engine: ToU tariff, overload, priority load shedding   │
 │ SQLite: outbox (store-and-forward), config + tariff cache   │
 └───────────────┬─────────────────────────────────────────────┘
                 │ MQTT (QoS 1)
 ┌───────────────▼──── CLOUD (Node.js + Mosquitto + Postgres) ─┐
 │ Mosquitto broker → idempotent ingest (dedupe on device+seq) │
 │ PostgreSQL → analytics (cost, forecast, savings, KPIs)      │
 │ Express REST + WebSocket (/ws) API                          │
 └───────────────┬─────────────────────────────────────────────┘
 ┌───────────────▼──── DASHBOARD (React + Vite + Recharts) ────┐
 │ Live | Analytics | System Health & KPIs                     │
 └─────────────────────────────────────────────────────────────┘
```

---

## Prerequisites

- **Python 3.11+**
- **Node.js 20+ (LTS)** and **npm**
- **Docker** + **Docker Compose** (for local Mosquitto & PostgreSQL)

---

## Setup & Run (Local Dev)

### 1. Clone & enable git secret-guard hooks
```bash
git clone https://github.com/priyankagujjala/watt-s-cooking.git
cd watt-s-cooking
git config core.hooksPath .githooks
```

### 2. Create local `.env` (never commit `.env`)
- **macOS / Linux:** `cp .env.example .env`
- **Windows PowerShell:** `Copy-Item .env.example .env`

### 3. Start Mosquitto & PostgreSQL, run migrations, and seed 14-day history
```bash
docker compose --env-file .env -f cloud/docker-compose.yml up -d --wait
cd cloud
npm install
npm run migrate
npm run seed
```

### 4. Start the Cloud API (`http://localhost:3000`)
```bash
# inside cloud/
npm start
```

### 5. Start the Edge Controller in Simulator Mode (`MOCK=true`)
- **macOS / Linux:**
  ```bash
  python3 -m venv .venv && source .venv/bin/activate
  pip install -r edge/requirements.txt
  MOCK=true python3 edge/main.py
  ```
- **Windows PowerShell:**
  ```powershell
  pip install -r edge/requirements.txt
  $env:MOCK = "true"; python edge/main.py
  ```

### 6. Start the React Dashboard (`http://localhost:5173`)
```bash
cd dashboard
npm install
npm run dev
```
Open `http://localhost:5173`. To trigger remote commands or simulator fault injection from the UI, click **Set API Token** in the navbar and enter your `API_TOKEN` from `.env`.

---

## Running Tests

### Cloud (Node built-in test runner)
```bash
cd cloud
npm test
```

### Edge (pytest)
```bash
python -m pytest edge/tests
```

### End-to-End Demo Scenario (Python standalone)
```bash
python scripts/e2e_scenario.py
```

### Secret Scan Check
```bash
python scripts/check_secrets.py --range HEAD
```

---

## 5-Step Demo Flow

1. **Normal operation:** Solar offsets household load; all relays run normally on the **Live** tab.
2. **Peak tariff shedding:** Force peak tariff or overload spike; Edge sheds `ac` → `ev_charger` → `water_heater` locally while **Essential Lighting** stays ON.
3. **Network outage:** Trigger **Cut Network (30 s)** on **System Health & KPIs**; Edge continues autonomous load shedding under `< 1000 ms` failover and buffers envelopes in SQLite.
4. **Reconnect & zero-loss sync:** Edge reconnects, flushes buffered batches on `home/{id}/sync`, receives cumulative `ack`, and KPIs show `0` missing sequences and `0` stored duplicates.
5. **Analytics & Forecast:** Inspect **Analytics** for 14-day cost by band, baseline vs. actual savings %, peak reduction %, solar self-consumption %, and 24-hour projected cost.
