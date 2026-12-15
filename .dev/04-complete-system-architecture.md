# Complete System Architecture, Optimizations & Monitoring

> **Design Standard:** Built as a real, production-grade retail & pro trading platform supporting **Equity**, **Futures**, **Options (CE/PE)**, and **Crypto (Spot & Perpetuals)** under high-frequency tick loads and high concurrent user traffic.

---

## 1. High-Load Sharded Core Architecture

A naive backend with a `Mutex<HashMap<OrderId, Order>>` or synchronous database calls inside the tick loop will collapse under burst load. Erandil uses a **Sharded Actor / LMAX-Inspired Single-Writer Topology**:

### A. Two Independent Sharding Axes
1. **Instrument Shards (`hash(SymbolId) % N_ENGINE_SHARDS`):**
   * Each shard runs as an independent, pinned async/OS worker reading from a bounded lock-free ring/MPSC channel.
   * Owns:
     * Live L1 (`bid`/`ask`/`ltp`/`oi`) and L2 depth book (`BTreeMap<Price, Decimal>`)
     * Active resting **Limit** and **Stop-Loss** trigger books (`BTreeMap<Price, VecDeque<Order>>`)
   * **Zero lock contention:** All ticks and order triggers for `NIFTY26DEC24500CE` or `BTCUSDT` are processed sequentially on one shard—giving deterministic price-time priority without locks.
2. **Account / RMS Shards (`hash(AccountId) % N_ACCOUNT_SHARDS`):**
   * Each shard owns the authoritative in-memory state of an account's **Cash Balance**, **Blocked Margin**, **Open Positions**, and **Realized/Unrealized P&L**.
   * **Zero double-spends:** Concurrent orders from the same user serialize cleanly through their Account Shard before being persisted via ACID PostgreSQL transactions / Outbox.

### B. Multi-Crate / Service Topology
```text
erandil/
├── crates/
│   ├── erandil-domain       # Interned SymbolId, fixed-point/Decimal money, Orders, Instruments, Greeks
│   ├── erandil-feed         # MarketFeed trait, Upstox/Angel/Binance/Alpaca/Replay adapters, Dynamic Sub Mgr
│   ├── erandil-rms          # Pre-trade margin, lot/tick/price-band checks, MIS auto-square-off, Liquidations
│   ├── erandil-engine       # Sharded L2 order book, Market/Limit/SL matching, Slippage & Fee simulator
│   ├── erandil-storage      # Postgres/TimescaleDB bulk COPY, ACID ledger, Redis L1 cache, Outbox
│   ├── erandil-telemetry    # Prometheus metrics, OpenTelemetry tracing, Ledger Invariant Auditor
│   └── erandil-api          # axum REST + Conflated WebSocket Gateway + Auth/JWT + Rate Limiter
└── web/                     # React + TypeScript + Vite + Tailwind + TradingView Lightweight Charts
```
*Note: In early stages, all crates compile into a single ultra-fast binary with in-memory channels. At high scale, `erandil-feed`, `erandil-engine`, and `erandil-api` can split cleanly into independent microservices communicating over NATS/gRPC without rewriting domain logic.*

---

## 2. Asset-Class Mechanics (Equity, Futures, Options & Crypto)

Erandil enforces real exchange rules for each segment rather than treating everything like a generic stock:

| Segment | Order & Sizing Rules | Margin & Leverage | Execution & Settlement |
| :--- | :--- | :--- | :--- |
| **Equity (NSE / US)** | • `lot_size = 1`<br>• NSE tick size `₹0.05` (or dynamic)<br>• Upper/Lower circuit bands | • **CNC (Delivery):** 100% cash upfront, no overnight shorting<br>• **MIS (Intraday):** Configurable leverage (e.g., 5x) + auto-square-off at `15:15 IST` | • Fill BUY at `ask`, SELL at `bid`<br>• Simulated STT, exchange txn fees, stamp duty, GST/SEBI fees |
| **Futures (NFO / Index / Stock)** | • Strict `qty % lot_size == 0`<br>• Contract expiry date & rollover alerts<br>• Freeze quantity caps per order | • **SPAN + Exposure Initial Margin** (~12–20% of notional)<br>• Live **Mark-to-Market (MTM)** credit/debit on every tick | • Real-time MTM & liquidation check if equity drops below Maintenance Margin<br>• Cash/expiry settlement at `15:30 IST` on expiry day |
| **Options (CE / PE — NFO & US)** | • Strike, Expiry, `CE`/`PE`, `lot_size`<br>• Real-time **Option Chain** with OI & Change in OI<br>• **Black-Scholes Greeks** (`IV`, `Δ`, `Γ`, `Θ`, `ν`) computed on spot/option ticks | • **Option Buyer:** Pays full `Premium × Qty` upfront (zero leverage)<br>• **Option Seller (Writer):** Blocked SPAN + Exposure margin (reduced for hedged spreads like Iron Condor / Bull Call Spread!) | • Bid-ask spread & depth slippage modeled carefully (critical for illiquid OTM strikes)<br>• Expiry engine: ITM options settle at intrinsic value (`max(0, S-K)` / `max(0, K-S)`); OTM options expire `0` |
| **Crypto (Spot & Perp Futures)** | • 24/7 continuous trading<br>• Fractional `stepSize` (up to 8 decimals)<br>• `tickSize` precision filters | • **Spot:** 100% quote/base asset balance<br>• **Perpetuals:** User-selectable leverage (`1x–20x`), Isolated or Cross margin, **8h Funding Rate** simulation | • Walks full Binance `@depth@100ms` L2 levels for exact multi-level slippage<br>• **Liquidation Engine** monitors Mark Price continuously |

---

## 3. High-Frequency & High-Load Optimizations

![Erandil Optimizations & Observability Stack](./assets/erandil-observability-scaling.jpg)

### A. Zero-Allocation Hot Path
1. **Interned `u32` `SymbolId`:** External strings like `"NFO:NIFTY26DEC24500CE"` are mapped once at ingest via `SymbolInterner` to a `Copy` `u32` ID. Inside the engine, ticks and order books **never allocate or clone `String`s**.
2. **Allocator & Locking:** Use `mimalloc` or `jemalloc` as the Rust `#[global_allocator]`. Avoid `std::sync::Mutex` across `.await` points; prefer single-owner shard tasks + `crossbeam`/`tokio::sync::mpsc` bounded channels.
3. **Fast Parsing:** Use `sonic-rs` or `simd-json` for Binance/Alpaca JSON streams, and zero-copy `prost` / byte-slice unpacking for Upstox Protobuf & Angel One binary packets.

### B. WebSocket Fan-Out Scaling (Protecting the Core from Slow Clients)
* **Problem:** If 10,000 users subscribe to `BTCUSDT` at 200 ticks/sec, broadcasting 2,000,000 raw JSON messages/sec over slow mobile networks will exhaust RAM and stall the server.
* **Solution — Edge Tick Conflation (Latest-Wins):**
  * `erandil-engine` receives **100% unfiltered raw ticks** for exact Limit/SL triggering.
  * `erandil-api` maintains a per-connection **conflation map** flushed every `50ms–100ms` (sending only the *latest* price/bid/ask per subscribed symbol, or delta updates) via a bounded send queue. If a client queue overflows, drop stale price frames—never block the broadcaster.
  * Support **Binary/MessagePack framing** as an optional high-performance mode for pro terminals.

### C. Database & Cache Throughput
* **Zero DB I/O on Match Path:** Order matching happens in RAM; persistence flows asynchronously through a durable Outbox / batch writer (with immediate confirmation or `write-ahead` fast-path for user orders).
* **TimescaleDB Optimization:**
  * Partition `candles` and `ticks` hypertables by 1-day / 7-day chunks.
  * Enable **TimescaleDB native compression** on chunks older than 7 days (~85–90% storage reduction).
  * Use **Continuous Aggregates** (`1m` → `5m`, `15m`, `1h`, `1d`) instead of storing or querying redundant timeframes.
* **PostgreSQL Write Batching:** Candle builder and tick recorder flush using `COPY` / `UNNEST` bulk inserts every 2–5 seconds.

---

## 4. Observability, Monitoring & Financial Safety

In a real trading product, you must know *immediately* if a feed lags, an engine shard backs up, or a ledger penny goes missing.

### A. Metrics Stack (`metrics` + Prometheus + Grafana)
* **Latency Histograms (`us`):**
  * `erandil_feed_decode_duration_us` (WS frame → `MarketTick`)
  * `erandil_rms_check_duration_us` (Order ingress → Margin lock)
  * `erandil_engine_match_duration_us` (Shard recv → Fill emitted)
  * `erandil_ws_broadcast_lag_us`
* **Throughput & Saturation:**
  * `erandil_ticks_ingested_total{exchange}`
  * `erandil_shard_queue_depth{shard_id}` (alerts if any shard builds a backlog!)
  * `erandil_ws_active_connections`, `erandil_ws_conflated_frames_total`
* **Feed Health Gauges:**
  * `erandil_feed_staleness_ms{provider}` (difference between exchange timestamp & local UTC clock)
  * `erandil_feed_reconnects_total{provider}`

### B. Distributed Tracing & Logs (`tracing` + OpenTelemetry + Loki/Tempo)
* Every incoming order gets a `trace_id` + `order_id` propagated across:
  `HTTP/WS Ingress` → `RMS Shard` → `Engine Shard` → `Ledger Commit` → `WS Execution Push`.
* Structured JSON logs shipped to **Grafana Loki**; traces viewable in **Grafana Tempo / Jaeger**.

### C. Automated Financial Safety & Circuit Breakers
1. **Stale-Feed Circuit Breaker:** If `feed_staleness_ms > 5000ms` during active market hours, automatically flip that exchange's status to `DEGRADED`, alert users on UI, and reject Market orders until live ticks resume.
2. **Ledger Invariant Auditor (Background Watchdog):**
   * Periodically verifies the fundamental accounting identity across every user account:
     $$\text{Initial Capital} + \sum \text{Deposits} + \sum \text{Realized PnL} - \sum \text{Fees} \equiv \text{Available Cash} + \text{Blocked Margin}$$
   * Any mismatch triggers a critical alert (`P0`) and freezes affected account execution immediately.
3. **Alerting:** Prometheus Alertmanager → Telegram / Discord / PagerDuty for feed disconnects, DB queue saturation, `p99 > 10ms`, or invariant violations.
