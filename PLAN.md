# Project Plan & Member A Progress

See the full execution plan in [wattscooking.md](../wattscooking.md) (kept outside the repo).

## Member A (Edge and Resilience) Status
- [x] **T0.1** Repo init & remote check
- [x] **T0.2** Git safety guard files & README
- [x] **T0.3** Git hooks enabled (`core.hooksPath .githooks`)
- [x] **T0.4** Guard self-test verified
- [ ] **T0.5** Push bootstrap commit to `main` (committed locally; awaiting human confirmation to push)
- [ ] **T1.1** `docs/contracts.md` drafted (awaiting A+B approval)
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
