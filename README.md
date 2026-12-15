# Erandil ⚡

> An **All-Rust**, zero-GC virtual trading engine and real-time market simulator across **India (Equity, Futures & Options)**, **US (Equity & Options)**, and **Crypto (Spot & Perpetuals)** — built to mirror real broker execution infrastructure without risking real capital.

---

## What Erandil Is (and Very Much Is Not)

Erandil is **not** a toy paper-trading app that fills every Market order at `LTP` using `f64` floats and a single global mutex. It does not route real money to exchanges or promise institutional OPRA NBBO feeds on a \$0 budget.

It **is** a production-aspiring, near-real-world trading platform built around the exact engineering problems that make execution engines hard:

- **zero-GC deterministic latency** on the matching path using an All-Rust modular monolith;
- **real bid/ask spread, L2 depth slippage, lot sizes, and margin/RMS checks** before an order ever touches the book;
- **high-frequency tick floods** (10,000+ ticks/sec) hitting the engine unfiltered while slow browser tabs get **50ms conflated updates**;
- **two concurrent orders** racing the same account balance without ever double-spending virtual cash;
- **free-tier market-data constraints** (30-symbol US caps, 5,000-symbol India caps, daily broker token expiry, market hours) solved with a Dynamic Subscription Manager and a Historical Replay Engine;
- **observability from Day 1** — Prometheus latency histograms, OpenTelemetry traces, stale-feed circuit breakers, and a continuous Ledger Invariant Auditor.

---

## The Project in One Picture

![Erandil — All-Rust Trading Engine Architecture](.dev/assets/erandil-architecture.jpg)

---

## Architecture at a Glance

| Area                    | Choice                                                  | Why It Matters                                                                                                                                                   |
| :---------------------- | :------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Core Backend**        | **Rust** (Modular Monolith)                             | Zero GC pauses, `rust_decimal` exact money math, compile-time order state machines, and microsecond in-memory channels with zero network hop overhead.           |
| **Concurrency Model**   | **Sharded Actors** (`SymbolId % N`, `AccountId % N`)    | Single-writer lock-free instrument books and serialized account RMS—no global `Mutex` bottlenecks.                                                               |
| **Market Data Feeds**   | **Upstox V3 / Angel One WS / Binance WS / Alpaca WS**   | Unified `MarketFeed` trait normalizing Indian Equity/F&O, US Equity/Options, and 24/7 Crypto at **₹0 / \$0** API cost.                                           |
| **OLTP & Ledger**       | **PostgreSQL 16** (Native)                              | ACID transactions, idempotent orders (`Idempotency-Key`), strictly append-only `ledger_entries`, and Transactional Outbox.                                       |
| **Time-Series**         | **TimescaleDB 2.32+** (Native)                          | `candles_1m` & `recorded_ticks` hypertables with Continuous Aggregates (`5m`/`15m`/`1h`/`1d`) and ~90% chunk compression.                                        |
| **Hot Cache & Fan-Out** | **Redis 7**                                             | Sub-millisecond L1 quote cache, rate-limit counters, and cross-instance WebSocket fan-out. _(Upgrade path: **Redpanda** if splitting into multi-node services.)_ |
| **API & Streaming**     | **`axum` REST + WebSockets**                            | REST `/api/v1` + `/ws/stream` with 50ms latest-wins edge tick conflation per client.                                                                             |
| **Observability**       | **Prometheus + Grafana + `tracing`**                    | Real-time `us`-level latency histograms, shard queue depths, feed staleness alerts, and structured logs.                                                         |
| **Terminal UI**         | **React + TypeScript + TradingView Lightweight Charts** | Zerodha Kite-inspired layout with watchlists, 60fps charts, live Option Chain with Greeks, and Replay controls.                                                  |

---

## Workspace Crates & Ownership

```text
crates/
├── erandil-domain      # Interned u32 SymbolId, Decimal money, Instruments, Orders, MarketTick
├── erandil-feed        # MarketFeed trait, Binance/Upstox/Angel/Alpaca/Replay adapters, Dynamic Sub Mgr
├── erandil-rms         # Pre-trade margin, lot/tick/price-band checks, MIS auto-square-off, Liquidations
├── erandil-engine      # Sharded L1/L2 order book, Market/Limit/SL matching, Slippage & Fee simulator
├── erandil-storage     # Postgres/TimescaleDB bulk COPY, ACID ledger, Redis L1 cache, Outbox
├── erandil-telemetry   # Prometheus metrics, OpenTelemetry tracing, Ledger Invariant Auditor
└── erandil-api         # axum HTTP + Conflated WebSocket Gateway + Auth/JWT + Rate Limiter
```

---

## The Hard Problems Erandil Is Built to Solve

### 1. Sub-Millisecond Matching & Zero-Contention RMS

![Erandil — End-to-End Execution & Tick Flow](.dev/assets/erandil-system-flow.jpg)

- Orders pass **Static Validation** (`lot_size`, `tick_size`, feed health) and **Account RMS Shard** margin reservation before entering the **Instrument Shard**.
- **Market orders** walk live L2 book depth (or L1 `bid`/`ask` + impact slippage); **Limit & Stop-Loss orders** rest in the shard's `BTreeMap` trigger book and evaluate on every incoming unfiltered tick.

### 2. High-Frequency Streams vs. Free-Tier Rate Limits

![Erandil — High-Frequency vs. Rate-Limited Data Map](.dev/assets/erandil-hf-vs-ratelimits.jpg)

- **True HF (Unthrottled):** Crypto Spot & Futures (`Binance Public WS`, 24/7) and India Equity/F&O (`Upstox V3 Protobuf` / `Angel One SmartAPI WS v2` within ~5,000-symbol caps).
- **Capped / Throttled:** US Equities & Indicative Options (`Alpaca Free` 30-symbol cap, `Finnhub` 50-symbol cap) and all REST historical APIs.
- **Solutions:** A reference-counted **Dynamic Subscription Manager** (`Watchlists + Open Orders + ATM ± 10` strikes), a **Token-Bucket Backfiller**, and a **Local Tick Recorder** ("capture once, replay forever").

### 3. Optimizations, Monitoring & Financial Safety

![Erandil — Optimizations & Observability Stack](.dev/assets/erandil-observability-scaling.jpg)

- **Zero-Alloc Hot Path:** Strings like `NFO:NIFTY26DEC24500CE` are interned once into `Copy` `u32` `SymbolId`s at ingest.
- **Edge Tick Conflation:** Slow mobile/browser WebSockets receive `50ms` latest-wins batches while the matching engine processes 100% raw ticks.
- **Circuit Breakers & Invariant Auditor:** Rejects Market orders if `feed_staleness_ms > 5000ms` and continuously verifies:
  `Initial Capital + Realized PnL - Fees == Available Cash + Blocked Margin`.

---

## Repository Layout

```text
Erandil/
├── Cargo.toml                  # All-Rust 7-crate workspace
├── docker-compose.yml          # Redis 7, Prometheus, Grafana
├── migrations/                 # Native PostgreSQL 16 + TimescaleDB SQL migrations
├── infra/prometheus/           # Scrape configuration
├── crates/                     # Modular monolith Rust crates
└── .dev/                       # Full architecture specs, data plans & Excalidraw diagrams
```

---

## Local Setup

### Prerequisites

- **Rust** (`stable`, `1.97+` / Edition `2024`)
- **PostgreSQL 16 + TimescaleDB** (native installation on port `5433`, keeping default `5432` free)
- **Docker & Docker Compose** (for Redis, Prometheus, and Grafana)

### 1. Start Redis & Observability Stack

```bash
cp .env.example .env
docker compose up -d
```

This starts:

- **Redis:** `localhost:6379`
- **Prometheus:** `http://localhost:9090`
- **Grafana:** `http://localhost:3000` (`admin` / `erandil`)

### 2. Build, Test & Run `erandil-api`

```bash
cargo test --workspace
cargo run -p erandil-api
```

Verify health & Prometheus metrics:

- `GET http://localhost:8080/health`
- `GET http://localhost:8080/metrics`

---

## Documentation

All deep-dive engineering specs live in [`.dev/`](.dev/README.md):

- **[Architecture & Tech Stack](.dev/00-architecture-and-stack.md)** — Modular monolith rationale and how Erandil mirrors real NSE/BSE co-lo & broker pipelines
- **[Data Fetching Plan (₹0 / \$0)](.dev/01-data-fetching-plan.md)** — Real-time + historical sources across India, US, and Crypto
- **[HF vs. Rate-Limits Map](.dev/02-hf-vs-rate-limits-map.md)** — Unthrottled streams vs. symbol caps and Dynamic Subscription design
- **[Major Problems & Solutions](.dev/03-problems-and-solutions.md)** — 10 core trading-system failure modes and fixes
- **[Complete System Architecture](.dev/04-complete-system-architecture.md)** — Sharded actors, segment mechanics (Equity/Futures/Options/Crypto), optimizations, and monitoring
- **[Execution Flows & Stages 0–6](.dev/05-execution-flows-and-stages.md)** — Tick, Order/RMS, and MTM/Liquidation flows + production roadmap
- **[Database Schema & Ledger](.dev/06-database-schema-and-ledger.md)** — OLTP tables, append-only ledger, Outbox, and TimescaleDB hypertables
- **[REST API, WebSocket & UI Blueprint](.dev/07-api-and-ws-protocol.md)** — Endpoint contracts, `/ws/stream` protocol, and Kite-style terminal layout
- **[Security, Testing & Runbooks](.dev/08-security-deployment-and-runbooks.md)** — Argon2id/AES-256-GCM, invariant tests, and `erandil-bench` SLOs

---

## Development Roadmap

- **Stage 0** _(Complete)_ — All-Rust 7-crate workspace, native PG16 + TimescaleDB, Docker Redis/Prometheus/Grafana, `/health` & `/metrics`
- **Stage 1** — Live 24/7 Binance WS (`@bookTicker` + `@trade` + `@depth`), historical `1m` kline backfill, Redis L1 cache, `50ms` conflated `/ws/stream`
- **Stage 2** — Sharded Matching Engine, Account RMS, `rust_decimal` ACID Ledger, Market/Limit/SL execution, Ledger Invariant Auditor
- **Stage 3** — Indian Market Integration (`Upstox V3` Protobuf WS + Expired F&O Backfill, `Angel One` TOTP WS v2, Scrip Master Sync, Black-Scholes Greeks, `15:15 IST` MIS square-off)
- **Stage 4** — US Markets (`Alpaca` IEX + Indicative Options) & Crypto Perpetuals (`1x–20x` leverage, 8h funding, Liquidation Engine)
- **Stage 5** — `ReplayFeed` (`1x–10x` historical NSE F&O & US session replay for 24/7 practice)
- **Stage 6** — `erandil-bench` load testing (`10k+` ticks/sec, `5k+` WS clients, `<1ms` p99 match latency) & full React terminal polish

---

## A Final Note

A trading simulator is only as good as its worst-case behavior: stale ticks, concurrent margin races, partial fills across thin option books, and bursty market opens. Every crate and invariant in Erandil exists to handle those moments cleanly—and prove it with telemetry.
