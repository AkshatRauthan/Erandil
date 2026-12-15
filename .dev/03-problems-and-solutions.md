# Major Problems & Engineering Solutions

A detailed catalog of every major technical, regulatory, and market-data problem in building **Erandil**, paired with our concrete architectural solutions.

---

### Problem 1: No Free Legal Public WebSocket for NSE/BSE Without a Broker Account
* **Why it happens:** NSE/BSE charge heavy commercial data-vending fees. Unofficial scrapers hit Cloudflare/anti-bot blocks and break constantly.
* **Solution:**
  1. Build behind a unified **`MarketFeed` trait** in `erandil-feed`.
  2. Use **₹0 broker APIs** (**Upstox V3** or **Angel One SmartAPI**) with a personal demat account for genuine sub-second NSE/BSE/NFO ticks.
  3. Ship **zero-key adapters** (`BinanceFeed` for 24/7 live ticks, `YahooNsePoller` for basic `.NS` quotes, and `ReplayFeed` for historical NSE sessions) so the platform works out of the box even before broker keys are configured.

---

### Problem 2: Daily Broker Session Expiry Breaks Unattended Backends
* **Why it happens:** Indian broker OAuth tokens (Upstox, Kite, etc.) expire daily (typically overnight), normally requiring manual browser login + 2FA every morning before 09:15 IST.
* **Solution:**
  * **Primary unattended adapter (`AngelOneFeed`):** Angel One SmartAPI supports **fully programmatic login** using `API_KEY + CLIENT_ID + PIN + TOTP_SECRET`, allowing the Rust server to auto-refresh its JWT session every morning at `08:45 IST` with zero human intervention.
  * **Secondary (`UpstoxFeed`):** Provide a lightweight local `/admin/upstox-token` or CLI/OAuth callback flow to drop in the morning token when using Upstox's Protobuf V3 / Expired F&O APIs.

---

### Problem 3: Hard Symbol Caps on Free WebSockets (30 US / ~5,000 India) vs. 50,000+ F&O Strikes
* **Why it happens:** You cannot subscribe to an entire F&O option chain across all expiries or thousands of US tickers on a free WebSocket.
* **Solution — Dynamic Subscription Manager:**
  * Reference-count subscriptions per `InstrumentId`.
  * Keep permanent subscriptions only for: (a) open positions, (b) active pending Limit/Stop-Loss orders, and (c) currently open UI watchlists/charts.
  * For Option Chains, dynamically track underlying spot (`NIFTY`, `BANKNIFTY`, `AAPL`) and subscribe only to **`ATM ± 10` strikes** for the nearest active expiry—unsubscribing stale far-OTM strikes automatically.

---

### Problem 4: Indian & US Market Hours (Dead Charts at Night / Weekends)
* **Why it happens:** NSE is only live 09:15–15:30 IST (Mon–Fri) and US Equities 09:30–16:00 EST. A user opening the app at 10 PM IST or on Sunday sees frozen charts.
* **Solution:**
  * **Always-Live Crypto Segment:** `BinanceFeed` runs 24/7/365 with real order books.
  * **Market Replay Engine (`ReplayFeed`):** Replays real historical NSE/NFO (including expired options from Upstox) and US historical bars from TimescaleDB as synthetic live `MarketTick` streams with selectable playback speed (`1x`, `2x`, `5x`, `10x`) and pause/resume—so users can practice NSE F&O or US stocks anytime.

---

### Problem 5: Expired NSE F&O Contracts & US Options Data Gaps
* **Why it happens:**
  * On Angel One / Yahoo, expired NSE F&O contracts vanish or lose active tokens, breaking historical option backtesting/replay.
  * On Alpaca Free, US Options history only goes back to **Feb 2024** and live ticks are **Indicative** (not full OPRA NBBO).
* **Solution:**
  * Use **Upstox’s `/v2/expired-instruments/historical-candle/...` endpoint** specifically to capture historical Nifty/BankNifty expired F&O data.
  * Run a **Local Tick & Candle Recorder** during live market hours so Erandil accumulates its own continuous historical archive over time.
  * Tag feeds with quality metadata (`ExchangeFeed`, `IexPartial`, `Indicative`, `Replay`) so learners know when they are trading partial/indicative vs. full exchange data.

---

### Problem 6: High-Frequency Tick Floods Crashing the Database
* **Why it happens:** Binance or active NSE F&O feeds can push **hundreds to thousands of ticks per second**. Writing every tick synchronously to PostgreSQL destroys disk I/O and stalls the matching engine.
* **Solution — Strict Hot/Cold Path Separation:**
  * **Hot Path (Lock-free / In-Memory):** Ticks update `DashMap` + `tokio::sync::broadcast` in microseconds with **zero database I/O** on the critical matching path. Redis receives throttled/latest L1 snapshots.
  * **Cold Path (Batched Async Writer):** An independent background task aggregates ticks into `1m` OHLCV bars in memory and flushes batches to TimescaleDB every 2–5 seconds using bulk inserts (`UNNEST` / `COPY`), with a bounded channel so slow disk I/O never back-pressures the matching engine.

---

### Problem 7: Historical REST Rate Limits & IP Bans (HTTP 429)
* **Why it happens:** Fetching multi-year `1m` candles across dozens of symbols hits REST caps quickly (Upstox ~25 req/sec, Finnhub 60 req/min, Binance weight limits).
* **Solution:**
  * **Centralized Token-Bucket Rate Limiter** per external provider inside `erandil-feed` (e.g., 15 req/sec Upstox, weight-aware pacing for Binance, <50 req/min Finnhub).
  * **Cache-First Architecture:** Frontend charts **never** call external REST APIs directly. All chart requests read from TimescaleDB; only missing date ranges trigger a queued background backfill job.

---

### Problem 8: WebSocket Drops, Silent Freezes, and Stale-Quote Trading Exploits
* **Why it happens:** Binance disconnects sockets every 24h; network blips cause silent half-open TCP sockets; if a feed freezes for 30 seconds while the real market moves, a paper trader could "arbitrage" stale quotes.
* **Solution:**
  * **Auto-Reconnect & Heartbeat Watchdog:** Enforce `ping`/`pong` timers and exponential backoff reconnection (`1s → 2s → 4s → max 30s`).
  * **Stale-Quote Circuit Breaker:** Every `MarketTick` carries an exchange/ingest timestamp. If `now - tick.timestamp > STALE_THRESHOLD` (e.g., 5s during market hours), `erandil-engine` marks the feed `DEGRADED` and rejects new Market orders until fresh ticks resume.

---

### Problem 9: Unrealistic Paper-Trade Fills, Float Precision Bugs & Race Conditions
* **Why it happens:**
  * Filling Market buys/sells at `LTP` ignores the bid-ask spread and liquidity depth—making scalping unrealistically easy.
  * Using `f64` causes rounding drift (`0.1 + 0.2 != 0.3`).
  * Concurrent order requests can bypass buying-power checks (double-spending virtual cash).
* **Solution:**
  * **Exact Decimal Math:** `rust_decimal::Decimal` across all prices, quantities, fees, and P&L.
  * **Realistic Execution Model:**
    * Market `BUY` fills at **`ask`** (walking L2 ask levels for slippage when depth is available); Market `SELL` fills at **`bid`**.
    * Apply realistic simulated brokerage, exchange transaction charges, and STT/slippage models per segment (Equity vs F&O vs Crypto).
  * **ACID / Serialized RMS:** Check available margin & lot sizes inside a single-writer actor / PostgreSQL transaction (`SELECT ... FOR UPDATE`), recording every cash/margin movement in an **append-only ledger**.

---

### Problem 10: Daily Scrip Master Drift (Expiries, Lot Size Changes, Tick Sizes)
* **Why it happens:** Exchanges regularly revise F&O lot sizes, strike intervals, and weekly/monthly expiry tokens; Binance updates `tickSize` / `stepSize` filters.
* **Solution:**
  * Run a daily pre-market **Scrip Master Sync** (`08:30 IST` / `08:30 EST`) that upserts the latest instrument metadata into PostgreSQL and refreshes the engine’s in-memory `InstrumentRegistry` before markets open.
