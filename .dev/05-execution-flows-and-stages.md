# System Flows & Staged Development Roadmap

---

## 1. End-to-End System Flows

![Erandil End-to-End Execution & Tick Flow](./assets/erandil-system-flow.jpg)

### Flow A: Market Data Ingestion & Fan-Out Flow
1. **External Stream:** `erandil-feed` maintains persistent WebSocket connections (Binance, Upstox Protobuf V3, Angel One Binary WS, Alpaca IEX/Options) or `ReplayFeed`.
2. **Decode & Normalize:** Raw payload is parsed with zero/minimal allocations, mapped via `SymbolInterner` (`String → u32 SymbolId`), and stamped with `ingest_ts_ns`.
3. **Broadcast Split:**
   * **Engine Path (Unfiltered):** Raw `MarketTick` goes directly to the target `InstrumentShard` via `SymbolId % N`.
   * **WS Gateway Path (Conflated):** `erandil-api` updates its per-symbol latest-price slot and pushes conflated `50ms–100ms` frames to subscribed browser clients.
   * **Cold Storage Path (Batched):** Candle builder updates the active `1m` OHLCV + OI bar in memory and bulk-flushes closed/updated bars to TimescaleDB every 2–5 seconds.

---

### Flow B: Order Lifecycle, Pre-Trade RMS & Matching Flow
1. **Order Ingress (`erandil-api`):** Authenticated user submits `PlaceOrderRequest` (Exchange, Symbol, Side, Type: `MARKET | LIMIT | SL`, Product: `CNC | MIS | NRML | PERP`, Qty, Price/Trigger).
2. **Static Validation:** Verify `qty > 0`, `qty % lot_size == 0`, price aligns with `tick_size`, and feed for that exchange is `HEALTHY` (not stale/halted).
3. **Pre-Trade RMS (`AccountShard`):**
   * Compute required margin (100% cash for CNC/Option Buy; leveraged margin for MIS/Futures/Option Sell/Crypto Perps; margin benefit if offsetting an existing hedge position).
   * Atomically reserve margin in memory + append `MARGIN_BLOCK` intent. Reject immediately if insufficient buying power.
4. **Execution (`InstrumentShard`):**
   * **Market Order:**
     * If L2 depth book exists (Binance / Upstox depth): walk the opposite side of the book level-by-level to compute realistic multi-level average fill price + slippage.
     * If L1 only: `BUY` fills at `ask` (+ configured impact slippage for large orders vs `ask_qty`); `SELL` fills at `bid`.
   * **Limit Order:**
     * If immediately marketable (`buy_limit >= ask` or `sell_limit <= bid`), execute immediately at best book price.
     * Otherwise, insert into the shard's `BTreeMap` resting order book (`Price → VecDeque<Order>`). Evaluated on every incoming `MarketTick`!
   * **Stop-Loss (`SL` / `SL-M`):**
     * Held in the shard's trigger tree until `ltp >= trigger` (Buy SL) or `ltp <= trigger` (Sell SL), then promoted to a Market/Limit order.
5. **Post-Trade Settlement & Notification:**
   * Compute brokerage + exchange fees + taxes (`STT`, stamp duty, GST, or maker/taker bps).
   * Update `Position` (weighted avg entry price, net qty, realized P&L), release excess blocked margin, write `Fill` + immutable `LedgerEntry` via Outbox to Postgres, and push real-time execution event over WebSocket to the user's terminal.

---

### Flow C: Continuous Risk, Greeks & Auto-Liquidation Flow
* **On Spot/Underlying Tick:** Recompute Black-Scholes **IV & Greeks** (`Delta`, `Gamma`, `Theta`, `Vega`) for active option chains and update portfolio net Greeks.
* **On Derivative/Margin Tick:** Recalculate unrealized MTM across open leveraged positions (`MIS`, `Futures`, `Short Options`, `Crypto Perps`).
  * If `Equity < Maintenance Margin`: trigger auto-liquidation market order and record liquidation event.
  * **Intraday Timer (`15:15 IST` / `15:45 EST`):** Auto-square-off all open `MIS` intraday equity/F&O positions.
* **Expiry Engine (`15:30 IST` on Expiry Day):** Settle ITM options at intrinsic value, expire OTM options at `0`, and cash-settle expiring futures.

---

## 2. Staged Development Roadmap (From Zero to Real Product)

### Stage 0: Workspace, Infra & Telemetry Baseline
* **Scope:**
  * Initialize Rust Cargo workspace (`erandil-domain`, `erandil-feed`, `erandil-rms`, `erandil-engine`, `erandil-storage`, `erandil-telemetry`, `erandil-api`).
  * Docker Compose stack: **PostgreSQL + TimescaleDB**, **Redis**, **Prometheus**, **Grafana**, **Loki/Tempo**.
  * CI checks (`cargo fmt`, `cargo clippy`, `cargo test`), structured logging, `/health` & `/metrics` endpoints.
* **Done When:** Infra boots with one command, Rust workspace compiles cleanly, and Prometheus scrapes live metrics.

### Stage 1: Core Feed Handler + Historical Storage (24/7 Crypto First)
* **Scope:**
  * `SymbolInterner`, `MarketFeed` trait, `BinanceFeed` (`@bookTicker` + `@trade` + `@depth@100ms`).
  * Binance REST historical `1m` kline backfiller + TimescaleDB `candles` hypertable + continuous aggregates (`5m`, `15m`, `1h`, `1d`).
  * Redis L1 quote cache + `erandil-api` WebSocket gateway with **50ms edge tick conflation**.
* **Done When:** Live BTC/ETH/SOL ticks & L2 depth stream to a React + Lightweight Charts test UI at 60fps with historical candles loaded from TimescaleDB.

### Stage 2: Sharded Matching Engine, RMS & Spot/Crypto Ledger
* **Scope:**
  * Sharded `InstrumentShard` + `AccountShard` actors.
  * `rust_decimal` accounting + append-only PostgreSQL Ledger + Transactional Outbox.
  * Market, Limit, and Stop-Loss orders with L2 depth slippage + realistic fee model.
  * **Ledger Invariant Auditor** + Stale-Feed Circuit Breaker.
* **Done When:** Users can place/cancel Market, Limit, and SL orders on live Crypto Spot, see instant fills, live MTM P&L, and pass concurrency + invariant stress tests.

### Stage 3: Indian Market Integration (Equity + Futures + Options)
* **Scope:**
  * Daily `08:30 IST` **Scrip Master Sync** (Upstox/Angel One instruments, lot sizes, expiries, strikes).
  * `UpstoxFeed` (Protobuf V3 WS + Historical + **Expired F&O Backfill**) and `AngelOneFeed` (Automated TOTP login + SmartAPI WS v2).
  * **Dynamic Subscription Manager** (`Watchlists + Open Orders + ATM ± 10` Option Chain).
  * NSE/NFO RMS rules: `MIS` vs `CNC` vs `NRML`, lot-size validation, SPAN-style margin estimator, `15:15 IST` MIS auto-square-off, expiry settlement, and **Black-Scholes Option Greeks**.
* **Done When:** Full Zerodha Kite-style terminal works for NSE Equities, Nifty/BankNifty Futures, and live Option Chains with Greeks & OI.

### Stage 4: US Markets + Crypto Perpetuals & Liquidation Engine
* **Scope:**
  * `AlpacaFeed` (IEX Equities + Indicative Options under 30-symbol Dynamic Sub cap) + Historical backfill.
  * Crypto Perpetuals: `1x–20x` leverage, Isolated/Cross margin, 8h Funding Rate simulator, real-time **Liquidation Engine**.
* **Done When:** All 4 segments (**India Equity/F&O**, **US Equity/Options**, **Crypto Spot/Perps**) trade seamlessly in one unified multi-currency/segment terminal.

### Stage 5: Market Replay Engine (24/7 Practice Mode)
* **Scope:**
  * `ReplayFeed` reading TimescaleDB historical `1m` bars & recorded ticks (including expired Nifty options!).
  * Playback controls (`Play`, `Pause`, `1x / 2x / 5x / 10x`, jump to date/time like "Budget Day 2026" or "Expiry Day 2:30 PM").
  * Isolated "Replay Session" sandbox accounts so practice trades don't pollute live paper portfolios.
* **Done When:** Users can replay any historical NSE F&O expiry or US market session tick-by-tick on weekends.

### Stage 6: Production Hardening, Load Testing & Launch Readiness
* **Scope:**
  * Build `erandil-bench` load generator: simulate **10,000+ ticks/sec**, **5,000+ concurrent WS clients**, and burst order floods.
  * Tune `p99` order matching latency (<1ms in-engine, <15ms end-to-end), DB chunk compression, connection pools, and Grafana alert rules.
  * Full frontend polish: Kite-inspired layout (Watchlist sidebar, Multi-chart workspace, Option Chain builder, Order Book / Positions / Holdings / P&L Analytics & Trade Journal).
* **Done When:** Sustained load tests pass with zero dropped fills, zero ledger invariant errors, and green Grafana SLO dashboards.
