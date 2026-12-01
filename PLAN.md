# Project Plan & Member A Progress

See the full execution plan in [wattscooking.md](../wattscooking.md) (kept outside the repo).

## Member A (Edge and Resilience) Status
- [x] **T0.1** Repo init & remote check
- [x] **T0.2** Git safety guard files & README
- [x] **T0.3** Git hooks enabled (`core.hooksPath .githooks`)
- [x] **T0.4** Guard self-test verified
- [x] **T0.5** Push bootstrap commit to `main` (`a0ef01e`)
- [x] **T1.1** `docs/contracts.md` drafted (approved by A+B)
- [x] **T1.2** HAL base interfaces & mocks (`edge/hal/`)
- [x] **T1.3** Household & solar simulator (`edge/simulator/household.py`)
- [x] **T1.4** Edge main loop, config loader (`edge/main.py`, `edge/config_loader.py`)
- [x] **T2.1** Pure rule engine + unit tests (`edge/engine/rules.py`, `edge/tests/test_rules.py`)
- [x] **T2.2** SQLite outbox & KV tariff/limits cache (`edge/sync/outbox.py`)
- [x] **T2.3** Command handler with `cmd_ack` (`edge/sync/commands.py`)
- [x] **T3.1** Outbox ack, non-blocking backoff+jitter, sync batch flush, pruning (`edge/sync/publisher.py`, `edge/main.py`)
- [x] **T3.2** `network_cut` & offline integration test (`edge/tests/test_offline_sync.py`)
- [x] **T4.1** Failover & RTT KPI instrumentation (`edge/kpi/collector.py`)
- [x] **T4.2** System Health & KPIs dashboard page (`dashboard/src/pages/SystemHealthKpis.jsx`)
- [x] **T5.1** End-to-end demo scenario script (`scripts/e2e_scenario.py`)
- [x] **T5.2** Real HAL drivers (`pzem004t.py`, `ina219.py`, `gpio_relays.py`) + `edge/edge-controller.service`

## Member B (Cloud and Analytics) Status
- [x] **T0.6** Clone repo, enable `.githooks`, copy `.env.example` to `.env`, create `b/` branch
- [x] **T1.1** Review and approve `docs/contracts.md` (A+B)
- [x] **T1.5** `cloud/docker-compose.yml` (Mosquitto + PostgreSQL from `.env`), SQL migrations (`cloud/db/migrations/001_initial.sql`), and migration runner (`cloud/db/migrate.js`)
- [x] **T1.6** Node service scaffold (`cloud/src/config.js`, redacting `cloud/src/logger.js`, `/health` endpoint)
- [x] **T1.7** MQTT subscriber (`cloud/src/mqtt.js`) and idempotent `up` ingest (`cloud/src/ingest.js`)
- [x] **T2.4** REST API (`/api/live`, `/api/readings`, `/api/relays`, `/api/relay-events`, `POST /api/commands`) and WebSocket `/ws`
- [x] **T2.5** Dashboard scaffold (Vite + React + Recharts router) and Live page
- [x] **T3.3** Idempotent `sync` batch ingest, `sync_state` tracking, gap detection, cumulative `ack` publisher
- [x] **T3.4** Device online/offline from Last Will + silence timeout, ping/pong RTT, Live page controls & command history
- [x] **T4.3** Cost, baseline vs actual, savings %, peak reduction %, solar self-consumption %, and `/api/kpi`
- [x] **T4.4** 14-day synthetic history seed script (`cloud/seed/generate_history.js`) and hour-of-day forecast
- [x] **T4.5** Dashboard Analytics page (cost by day/band, forecast chart, savings tiles)
- [ ] **T5.3** Production hardening & deployment prep (CORS locked, Bearer token required, `cloud/Dockerfile`; awaiting human confirmation to deploy)
- [x] **T5.4** Documentation (`README.md` + `docs/api.md`)
- [x] **T5.5** Final security review (`check_secrets.py --range HEAD`, `git ls-files` audit)
- [ ] **T5.6** End-to-end demo rehearsal, merge to `main` & tag `v1.0-software` (awaiting human confirmation)
