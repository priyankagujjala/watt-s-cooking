# Edge-to-Cloud Smart Home Energy Orchestrator

An edge-to-cloud system that autonomously manages household energy by monitoring solar production and grid consumption, performing local load shedding during peak pricing or overload conditions, and syncing data to a cloud analytics platform — all without depending on network connectivity for safety-critical decisions.

**Full execution plan:** [PLAN.md](PLAN.md)

## Quick Start

```bash
# 1. Clone and configure git hooks
git clone https://github.com/priyankagujjala/watt-s-cooking.git
cd watt-s-cooking
git config core.hooksPath .githooks

# 2. Copy env template and fill in your local values
cp .env.example .env

# 3. Edge (Python) — see edge/README.md (coming soon)
# 4. Cloud (Node.js) — see cloud/README.md (coming soon)
# 5. Dashboard (React) — see dashboard/README.md (coming soon)
```

## Architecture

- **Edge (Raspberry Pi, Python):** HAL-abstracted sensors & relays, rule-based load shedding, SQLite outbox for store-and-forward sync
- **Cloud (Node.js):** MQTT ingest with idempotent deduplication, PostgreSQL analytics, REST + WebSocket API
- **Dashboard (React + Vite + Recharts):** Live monitoring, analytics, system health & KPIs
