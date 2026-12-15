# Security, Testing Strategy & Local Dev Runbook

## 1. Security & Secrets Hygiene

1. **Authentication:**
   * Passwords hashed with **Argon2id** (`argon2` crate).
   * Short-lived JWT access tokens (`15m`) + rotating HTTP-only `SameSite=Strict` refresh tokens.
2. **Broker Credentials Protection:**
   * Upstox / Angel One / Alpaca API secrets and TOTP seeds are **encrypted at rest (AES-256-GCM)** using a master key from environment/KMS (`ERANDIL_MASTER_KEY`).
   * Secrets are **never** printed in `tracing` logs or returned in API responses.
3. **Abuse & Rate-Limit Protection:**
   * Per-IP and per-account token-bucket rate limiters at `erandil-api` (e.g., max 20 order requests/sec per virtual account, max 5 concurrent WS tabs per user).
   * Strict CORS whitelist + input validation on all quantities/prices.


## 2. Testing & Load Benchmarking Pyramid

1. **Unit Tests (Per Crate):**
   * Exact `rust_decimal` rounding (`tick_size` & `lot_size` alignment).
   * Black-Scholes Option Greeks & Implied Volatility solver accuracy.
   * Margin calculation for Equity MIS, Futures SPAN, Hedged Option Spreads, and Crypto Perp Liquidation price.
2. **Property-Based & Invariant Tests:**
   * Feed thousands of randomized concurrent Buy/Sell/Cancel/Partial-Fill/Expiry events into `erandil-engine` and assert after every run:
     $$\text{Initial Capital} + \sum \text{Realized PnL} - \sum \text{Fees} \equiv \text{Available Cash} + \text{Blocked Margin}$$
3. **Integration Tests:**
   * Spin up ephemeral Postgres/TimescaleDB + Redis containers (`testcontainers` or local compose) to verify migrations, Transactional Outbox, and `candles_1m` continuous aggregates.
4. **Load & Chaos Benchmarking (`erandil-bench`):**
   * Target SLOs to verify in Stage 6:
     * **Tick Ingestion:** `>= 10,000 ticks/sec` sustained with `< 1ms` p99 engine processing lag.
     * **WS Fan-Out:** `5,000+` concurrent WebSocket connections with `50ms` conflation under `< 2GB` RAM.
     * **Chaos:** Kill Redis or drop Binance WS mid-load → verify auto-reconnect, Stale-Feed Circuit Breaker activation, and zero corrupted orders.


## 3. Local Development Stack (`Native Postgres + Docker Compose` — Stage 0)

PostgreSQL 16 + TimescaleDB runs **natively on Ubuntu** (`localhost:5433`, cluster `16/main`, leaving `5432` untouched), while `docker compose up -d` boots Redis and the observability stack:

| Service | Runtime | Port | Purpose |
| :--- | :--- | :--- | :--- |
| **PostgreSQL 16 + TimescaleDB** | Native (`apt` / `systemctl`) | `5433` | ACID ledger, orders, instruments + time-series candles/ticks |
| **Redis** | Docker (`redis:7-alpine`) | `6379` | L1 hot quote cache, rate limits, cross-instance Pub/Sub |
| **Prometheus** | Docker (`prom/prometheus`) | `9090` | Scrapes `erandil-api` `/metrics` every 5s |
| **Grafana** | Docker (`grafana/grafana`) | `3000` | Pre-provisioned latency, throughput, and feed-health dashboards |
| **Erandil Backend (Rust)** | `cargo run -p erandil-api` | `8080` | Modular monolith (API + WS + Engine + Feed + RMS) |
| **Erandil Terminal (React)** | `npm run dev` | `5173` | Vite dev server proxying `/api` & `/ws` to `:8080` |
