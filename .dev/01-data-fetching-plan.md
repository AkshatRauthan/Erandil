# Plan 1: Real-Time & Historical Data Fetching Plan (₹0 / \$0)

> **Constraint:** Zero paid market-data subscriptions. Every data source below costs **₹0 / \$0** in API/data fees.

---

## 1. Master Data Source Matrix

| Market & Segment | Real-Time Stream (Live) | Historical Data (OHLCV / Replay) | Cost & Requirements |
| :--- | :--- | :--- | :--- |
| **India: Equity (NSE/BSE)** | **Upstox Market Data Feed V3** (Protobuf WS) or **Angel One SmartAPI WS v2.0** (Binary WS) | **Upstox Historical V2/V3** or **Angel One `getCandleData`** | **₹0 API fee** (requires free Upstox or Angel One demat/trading account). |
| **India: Futures & Options (NFO/BFO)** | **Upstox V3 WS** (LTPC + Depth + OI) / **Angel One WS v2.0** / **DhanHQ WS** (up to 20/200-level depth) | **Upstox Expired Instruments API** (`/v2/expired-instruments/historical-candle/...`) + Active F&O historical endpoint | **₹0 API fee**. Upstox is critical here because it supports **expired F&O contracts** for backtesting/replay. |
| **India: Zero-Account Fallback** | **Yahoo Finance Poller** (`RELIANCE.NS`, `^NSEI`) + **Simulated/Replay Feed** | **Yahoo Finance REST** + **NSE Bhavcopy** (official daily EOD CSVs) | **Zero login/demat required**. Polling is delayed/throttled (not true sub-second WS). |
| **US: Equities (NASDAQ/NYSE)** | **Alpaca IEX WebSocket** (`wss://stream.data.alpaca.markets/v2/iex`) or **Finnhub WS** | **Alpaca Historical Bars API** (multi-year) or **Yahoo Finance** | **\$0** (free developer API key, no credit card). Alpaca caps WS at **30 symbols**; Finnhub at **50 symbols**. |
| **US: Options** | **Alpaca Options WebSocket** (MessagePack, Indicative feed) | **Alpaca Option Bars API** (available from **Feb 2024+**) | **\$0** (free account key). Uses **Indicative** feed (not full OPRA NBBO); capped at **30 symbols**. |
| **Crypto: Spot & Perpetual Futures** | **Binance Public WS** (`wss://stream.binance.com:443`, `wss://fstream.binance.com`, or `wss://data-stream.binance.vision`) | **Binance REST Klines** (`/api/v3/klines` & Futures `/fapi/v1/klines`) | **\$0 & Zero API Key**. Backups: **Coinbase**, **OKX**, **Kraken** public WebSockets. |

---

## 2. Normalized Domain Model

Every external provider is converted at the feed boundary into one unified schema so `erandil-engine` and the frontend work identically across NSE, US, and Crypto:

### `Instrument`
* `id`: `InstrumentId` (`NSE:RELIANCE`, `NFO:NIFTY26DEC24500CE`, `NASDAQ:AAPL`, `BINANCE:BTCUSDT`)
* `exchange`: `NSE | NFO | BSE | NASDAQ | NYSE | BINANCE`
* `asset_class`: `Equity | Future | Option | Crypto`
* `lot_size`: `Decimal` (e.g., `1` for Equity, `25`/`75` for Nifty F&O, fractional for Crypto)
* `tick_size`: `Decimal` (e.g., `0.05` for NSE, `0.01` for US/Binance)
* `expiry`, `strike`, `option_type` (`CE` / `PE`) for derivatives

### `MarketTick`
* `instrument_id`: `InstrumentId`
* `ltp`: `Decimal` (Last Traded Price)
* `bid`, `ask`, `bid_qty`, `ask_qty`: `Decimal` (Top-of-book L1; optional L2 `OrderBookSnapshot` for depth-enabled feeds)
* `last_qty`: `Decimal`
* `volume_24h`: `Option<Decimal>`
* `open_interest`: `Option<u64>` (crucial for F&O option chains)
* `timestamp`: `DateTime<Utc>`

---

## 3. Capture Pipelines

### A. Daily Instrument Master Sync (Scheduled Cron: `08:30 IST` & `08:30 EST`)
* **India:** Download Upstox instrument master JSON/CSV and/or Angel One `OpenAPIScripMaster.json` to map human-readable F&O symbols (`NIFTY`, strike, expiry, CE/PE) to numeric/string broker tokens and exact `lot_size`.
* **US:** Sync Alpaca `/v2/assets` & option contracts list.
* **Crypto:** Sync Binance `/api/v3/exchangeInfo` for `tickSize` and `stepSize` filters.

### B. Live WebSocket Capture (`erandil-feed`)
1. Implement a single async trait:
   ```rust
   #[async_trait]
   pub trait MarketFeed: Send + Sync {
       fn name(&self) -> &'static str;
       async fn run(&self, tx: broadcast::Sender<MarketTick>) -> Result<(), FeedError>;
   }
   ```
2. **Adapters to build:**
   * `BinanceFeed` — `@bookTicker` + `@trade` + optional `@depth@100ms` (24/7 live).
   * `UpstoxFeed` — WebSocket V3 binary Protobuf decoder (`prost`) for NSE/NFO/BSE.
   * `AngelOneFeed` — Automated morning TOTP auth + SmartAPI WS v2.0 binary packet parser.
   * `AlpacaFeed` — IEX Equity JSON WS + Indicative Options MessagePack WS.
   * `YahooNsePoller` — Zero-key REST poller for `.NS` / `.BO` tickers when no broker token is present.
   * `ReplayFeed` — Streams saved TimescaleDB historical candles/ticks as live `MarketTick`s.

### C. Hot/Cold Storage Pipeline
* **Hot Path (Microsecond):** Every incoming `MarketTick` updates an in-memory `DashMap` + Redis hash (`quote:{id}`) and broadcasts over `tokio::sync::broadcast` to `erandil-engine` (order matching) and `erandil-api` (user WebSockets).
* **Cold Path (Batched):**
  * **In-Memory Candle Builder:** Aggregates ticks into `1m` OHLCV + OI bars in RAM and batch-flushes to TimescaleDB every 2–5 seconds.
  * **TimescaleDB Continuous Aggregates:** Automatically computes `5m`, `15m`, `1h`, and `1d` candles from `1m` bars inside Postgres—zero redundant API calls.
  * **Raw Tick Recorder (Optional Toggle):** Buffers raw ticks and flushes asynchronously (or writes Apache Parquet files) for high-fidelity replay later.

### D. Historical Backfill Worker
* **Crypto:** Paginate `GET /api/v3/klines?limit=1000` backwards using `startTime` / `endTime` with a lightweight `200ms` pause.
* **India (Upstox):** Backfill active Equity/F&O via `/v2/historical-candle/...` and expired F&O via `/v2/expired-instruments/historical-candle/...`, paced at ~15 req/sec (safely below ~25 req/sec).
* **US (Alpaca):** Backfill Equities (multi-year) and Options (`2024-02-01` onward) with cursor pagination.

---

## 4. Phased Rollout

* **Phase 1 — Foundation + Zero-Key Live & Historical:**
  * Cargo workspace (`domain`, `feed`, `engine`, `storage`, `api`).
  * `BinanceFeed` (live 24/7 L1/L2) + Binance historical kline backfill + `SimulatedNseFeed` / `YahooNsePoller`.
  * Virtual order book, RMS, Market/Limit/Stop-Loss execution, ACID Postgres ledger.
* **Phase 2 — Live Indian Market & F&O:**
  * Integrate `UpstoxFeed` (Protobuf WS + Expired F&O historical) and `AngelOneFeed` (TOTP unattended login + SmartAPI WS v2).
  * Add Option Chain UI, Strike/Expiry selector, F&O lot-size validation, and margin rules.
* **Phase 3 — US Markets + Weekend Replay Simulator:**
  * Integrate `AlpacaFeed` (IEX Equities + Indicative Options).
  * Build `ReplayFeed` with speed controls (`1x`, `2x`, `5x`, `10x`) so users can practice Nifty F&O or US Equities anytime, 24/7.
