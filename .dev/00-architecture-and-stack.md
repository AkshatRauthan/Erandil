# Erandil — System Architecture & Locked Tech Stack

> **Project Goal:** A near-real-world virtual trading platform (similar to Zerodha Kite / Angel One) powered by live & historical market data across **India (Equity, Futures & Options)**, **US (Equity & Options)**, and **Crypto (Spot & Futures)**, built for realistic trading practice without risking real capital.

---

## 1. Locked-In Tech Stack

### Backend: **All-Rust Cargo Workspace**
Chosen over C++ (slow web/API/CRUD velocity, manual memory risk), Go (sub-ms GC pauses vs zero-GC determinism), and multi-language splits (eliminates gRPC/FFI serialization overhead and type drift).

| Crate / Layer | Responsibility | Key Crates |
| :--- | :--- | :--- |
| `erandil-domain` | Shared financial primitives (`Instrument`, `MarketTick`, `Order`, `Fill`, `Position`, `LedgerEntry`) | `rust_decimal`, `chrono`, `uuid`, `serde` |
| `erandil-feed` | Unified `MarketFeed` trait, WebSocket collectors, REST backfillers, Dynamic Subscription Manager, Replay Engine | `tokio-tungstenite`, `reqwest`, `prost`, `rmp-serde` |
| `erandil-engine` | In-memory L1/L2 order book cache, RMS (margin/buying power/lot checks), Market/Limit/SL matching & slippage simulation | `tokio`, `dashmap`, `rust_decimal` |
| `erandil-storage` | PostgreSQL / TimescaleDB persistence (append-only ledger, orders, candles) + Redis hot quote cache & Pub/Sub | `sqlx`, `redis` |
| `erandil-api` | REST API + WebSocket tick/order gateway to the frontend | `axum`, `tower-http`, `tracing` |

### Data & Caching Layer
* **PostgreSQL + TimescaleDB:** ACID financial ledger, user accounts, orders, positions, instrument master, plus TimescaleDB hypertables & continuous aggregates for `1m` → `5m`/`15m`/`1h`/`1d` OHLCV candles and recorded ticks.
* **Redis:** Ultra-fast in-memory store for latest LTP/Bid/Ask/OI (`quote:{instrument_id}`) and Pub/Sub fan-out.

### Frontend Terminal
* **React + TypeScript + Vite + Tailwind CSS**
* **TradingView Lightweight Charts (`lightweight-charts`):** 60fps canvas rendering for live candlesticks and historical replay.

---

## 2. How Real Indian Execution Engines Work (vs. Erandil)

Understanding real NSE/BSE infrastructure explains why Erandil is structured the way it is:

### Real Exchange & Broker Pipeline
1. **Exchange Floor (NSE/BSE Colocation):**
   * Exchanges broadcast every order add/modify/cancel/trade as raw binary **UDP Multicast** packets (**TBT — Tick-by-Tick**), paired with **TCP Recovery/Snapshot** servers for dropped-packet recovery.
   * Protocols: **NSE TBT / NNF** binary formats; **BSE EOBI** (market data) and **ETI** (order routing).
2. **Broker Feed Handler (C++ / Go / Rust):**
   * Sits in Co-lo or on dedicated fiber leased lines, parses binary UDP/snapshot feeds, reconstructs L2 order books, and publishes normalized ticks onto an internal message bus (Kafka / NATS / Redis / ZeroMQ).
3. **Broker OMS / RMS & WebSocket Gateway:**
   * Performs pre-trade margin/RMS checks, routes real orders to exchange gateways, and fans out ticks over WSS to retail apps (Kite, SmartAPI).

### How Erandil Mirrors This Architecture
Erandil replaces the paid Co-lo UDP feed with **\$0/₹0 broker/exchange WebSockets and replay adapters**, while keeping the **exact internal broker architecture**:

![Erandil All-Rust Trading Engine Architecture](./assets/erandil-architecture.jpg)
