# Erandil — Sprint 1 (P0) Plan of Action & Implementation Specification

**Scope:** Execution Realism, Hard Pre-Trade RMS, Feed Resilience, Settlement Daemons & Durable Recovery

**Execution Order:** `1A` $\rightarrow$ `1B` $\rightarrow$ `1C` $\rightarrow$ `1D` $\rightarrow$ `1E` (strictly sequential; each sub-step is independently testable and deployable).

## Sub-Step 1A: Execution Realism (`erandil-engine`)

**Goal:** Replace naive LTP fills with L2 orderbook walking, volatility-scaled market-impact slippage, and realistic network/exchange latency injection inside the 4-shard single-writer `MatchingEngine`.

### 1A.1 File & Module Structure

- `crates/erandil-engine/src/execution.rs` *(NEW)* — `ExecutionModel` trait, `RealisticExecutionModel`, slippage math, L2 book walker.
- `crates/erandil-engine/src/latency.rs` *(NEW)* — Per-shard delayed-release min-heap (`BinaryHeap<Reverse<DelayedOrder>>`) for non-blocking latency simulation.
- `crates/erandil-engine/src/lib.rs` *(MODIFY)* — Wire `ExecutionModel` and `LatencyQueue` into `MatchingEngine` shards and `SymbolBook`.

### 1A.2 Core Rust Signatures

```rust
// crates/erandil-engine/src/execution.rs
use rust_decimal::Decimal;
use erandil_core::{OrderBookSnapshot, MarketTick, Segment, Side};

#[derive(Debug, Clone)]
pub struct ExecutionConfig {
    pub impact_coeff_k: f64,             // Default: 0.15 (NFO), 0.08 (Equity), 0.05 (Crypto)
    pub fallback_spread_bps: f64,        // Used when latest_depth is None (e.g., 5.0 bps)
    pub min_latency_ms: u64,             // e.g., NSE: 18ms, US IEX: 8ms, Binance: 25ms
    pub max_latency_ms: u64,             // Jitter upper bound
    pub enable_partial_fills: bool,      // If L2 depth < order qty on IOC/Limit
}

#[derive(Debug, Clone)]
pub struct FillSimulation {
    pub vwap_fill_price: Decimal,
    pub filled_qty: Decimal,
    pub unfilled_qty: Decimal,
    pub spread_cost_bps: f64,
    pub market_impact_bps: f64,
    pub total_slippage_bps: f64,
    pub levels_consumed: usize,
}

pub trait ExecutionModel: Send + Sync {
    fn simulate_market_fill(
        &self,
        side: Side,
        qty: Decimal,
        tick: &MarketTick,
        depth: Option<&OrderBookSnapshot>,
        rolling_1m_vol: f64,     // sigma (1m realized volatility)
        rolling_1m_volume: f64,  // V_1m
        cfg: &ExecutionConfig,
    ) -> FillSimulation;
}
```

### 1A.3 Execution Math & State Transitions

1. **Order Arrival** $\rightarrow$ **Latency Queue:**
   - When an order enters a shard, compute deterministic jitter `delay_ms` (seeded by `order_id` in `/replay` mode for reproducibility; `rand` in live mode).
   - Push `(release_ts_ns = now_ns + delay_ms * 1_000_000, order)` into the shard's `BinaryHeap<Reverse<DelayedOrder>>`.
   - On every tick or 1ms shard timer tick, pop all orders where `release_ts_ns <= now_ns` and pass them to `SymbolBook::match_order`.
2. **L2 Book Walking (Market & Triggered SL Orders):**
   - For `Side::Buy`, iterate `depth.asks` ascending; for `Side::Sell`, iterate `depth.bids` descending.
   - Consume level quantities until `remaining_qty == 0` or book exhausted.
   - Compute L2 VWAP. If L2 book is exhausted (`remaining_qty > 0`), price the remainder at the worst level plus a square-root market-impact penalty:

$$\text{Slippage}_{\text{bps}} = 0.5 \cdot \text{Spread}_{\text{bps}} + k \cdot \sigma_{\text{1m}} \cdot \sqrt{\frac{Q}{\max(V_{\text{1m}}, 1)}}$$

   - **Edge Case (`latest_depth == None`):** Fallback to `tick.ltp` adjusted by `± (fallback_spread_bps / 2 + market_impact_bps)`.
   - **Edge Case (Zero Volume / Illiquid NFO Strikes):** Cap `total_slippage_bps` at `500.0` bps (5%) to prevent infinite fill prices, and emit a `SlippageCapHit` warning event.
3. **Fee Integration:** Pass `vwap_fill_price` and `filled_qty` into existing `erandil_rms::compute_segment_fees` and persist `slippage_bps`, `spread_cost_bps`, and `latency_ms` onto the `FillEvent` struct.

### 1A.4 Verification Tests (1A)

- `test_l2_walk_exact_vwap`: Mock 3-level ask book `(100.0 x 10, 100.5 x 20, 101.0 x 50)`. Buy `40` $\rightarrow$ assert `vwap_fill_price == 100.50` and `levels_consumed == 3`.
- `test_illiquid_overflow_impact`: Buy `100` against `30` total L2 depth $\rightarrow$ assert market impact formula applies to remaining `70` and `total_slippage_bps <= 500.0`.
- `test_latency_queue_ordering`: Enqueue 2 orders with `50ms` and `10ms` delay $\rightarrow$ assert the `10ms` order matches first without blocking the shard event loop.

## Sub-Step 1B: Hard Pre-Trade RMS (`erandil-rms` & `erandil-storage`)

**Goal:** Turn `erandil-rms` into a deterministic, sub-millisecond pre-trade gatekeeper enforcing Daily Drawdown / Consecutive-Loss Kill-Switches (`reduce_only`), Fat-Finger checks, and NFO/Crypto Portfolio Greeks & Margin guardrails.

### 1B.1 SQL Migration (`crates/erandil-storage/migrations/20261217_01_rms_rules.sql`)

```sql
CREATE TABLE rms_segment_rules (
    user_id               UUID NOT NULL,
    segment               TEXT NOT NULL CHECK (segment IN ('EQUITY_IN', 'EQUITY_US', 'FNO_IN', 'CRYPTO')),
    max_daily_loss_abs    NUMERIC(18, 4),          -- Hard currency cap (INR / USD / USDT)
    max_daily_loss_pct    NUMERIC(6, 4),           -- e.g., 0.0200 for 2%
    max_consecutive_losses INT DEFAULT 0,          -- 0 = disabled
    max_order_notional_pct NUMERIC(6, 4) DEFAULT 0.25,
    price_band_pct        NUMERIC(6, 4) DEFAULT 0.05, -- Reject limit orders > 5% from LTP
    max_net_delta_notional NUMERIC(18, 4),         -- NFO / Crypto
    max_net_vega          NUMERIC(18, 4),          -- NFO Options
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, segment)
);

CREATE TABLE rms_kill_switch_state (
    user_id               UUID NOT NULL,
    segment               TEXT NOT NULL,
    is_locked             BOOLEAN NOT NULL DEFAULT FALSE,
    reason                TEXT,                    -- 'DAILY_LOSS_LIMIT' | 'CONSECUTIVE_LOSSES' | 'MANUAL_LOCK'
    triggered_at          TIMESTAMPTZ,
    unlocks_at            TIMESTAMPTZ,             -- Next session reset (e.g., 09:00 IST / 00:00 UTC)
    consecutive_losses    INT NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, segment)
);
```

### 1B.2 Core Rust Signatures (`crates/erandil-rms/src/gatekeeper.rs` *(NEW)*)

```rust
#[derive(Debug, thiserror::Error)]
pub enum RmsError {
    // ... existing variants ...
    #[error("Kill-switch active for {segment} ({reason}) until {unlocks_at}. Only reduce_only orders permitted.")]
    KillSwitchLocked { segment: String, reason: String, unlocks_at: String },

    #[error("Fat-finger notional breach: order notional {notional} exceeds {max_pct}% of equity ({limit})")]
    FatFingerNotional { notional: Decimal, max_pct: Decimal, limit: Decimal },

    #[error("Price band breach: limit price {limit_price} deviates {dev_pct}% from mark {mark_price} (max {band_pct}%)")]
    PriceBandBreach { limit_price: Decimal, mark_price: Decimal, dev_pct: Decimal, band_pct: Decimal },

    #[error("Portfolio Greek/Margin limit breached: {metric} projected {projected} > cap {cap}")]
    GreekOrMarginBreach { metric: String, projected: Decimal, cap: Decimal },

    #[error("Market data feed stale for {segment}: {stale_ms}ms > {max_ms}ms")]
    FeedStale { segment: String, stale_ms: u64, max_ms: u64 },
}

pub struct PreTradeContext<'a> {
    pub order: &'a OrderRequest,
    pub mark_price: Decimal,
    pub feed_age_ms: u64,
    pub segment_equity: Decimal,
    pub realized_pnl_today: Decimal,
    pub unrealized_pnl: Decimal,
    pub current_position_qty: Decimal, // Signed: +long, -short
    pub rules: &'a RmsSegmentRules,
    pub lock_state: &'a KillSwitchState,
    pub projected_portfolio_delta: Option<Decimal>,
    pub projected_portfolio_vega: Option<Decimal>,
}

pub fn validate_pre_trade(ctx: &PreTradeContext) -> Result<(), RmsError>;
```

### 1B.3 State Transitions & Edge Cases

1. **Determining `is_reducing_position`:**
   - An order is strictly `reduce_only` if `(current_position_qty > 0 && order.side == Sell && order.qty <= current_position_qty)` OR `(current_position_qty < 0 && order.side == Buy && order.qty <= current_position_qty.abs())`.
   - **Edge Case (Flip Order):** If a user is Long `50` and submits Sell `100` while locked, `validate_pre_trade` **MUST reject** (it opens a net `-50` short). Only Sell $\le 50$ is allowed.
2. **Kill-Switch Triggering:**
   - Evaluated on every `FillEvent` (for `consecutive_losses`) and on a 1-second mark-to-market loop (for `realized_pnl_today + unrealized_pnl <= -max_daily_loss`).
   - Once triggered, persist `is_locked = true` to PostgreSQL AND publish to Redis (`rms:lock:{user_id}:{segment}`) so `erandil-api` and `erandil-engine` enforce it immediately across restarts.
   - **Hard Lock Rule:** Users cannot manually unlock a `DAILY_LOSS_LIMIT` or `CONSECUTIVE_LOSSES` lock until `now() >= unlocks_at`.
3. **Price-Band & Fat-Finger Checks:**
   - Skip price-band check for `Market` orders (already bounded by slippage cap); enforce strictly on `Limit` and `StopLimit` orders.
   - Always allow `reduce_only` orders to bypass `FatFingerNotional` and `GreekOrMarginBreach` so traders are never trapped in a losing position.

### 1B.4 Verification Tests (1B)

- `test_kill_switch_blocks_open_allows_close`: Lock segment $\rightarrow$ assert new Buy is rejected with `KillSwitchLocked`, Flip Sell `100` on Long `50` is rejected, and Closing Sell `50` succeeds.
- `test_fat_finger_and_price_band`: Submit Limit Buy at $+8\%$ above LTP with `5%` band $\rightarrow$ assert `PriceBandBreach`.
- `test_greek_guardrail_nfo`: Project Net Vega above `max_net_vega` $\rightarrow$ assert `GreekOrMarginBreach` for opening leg, allowed for hedging/closing leg.

## Sub-Step 1C: Feed Resilience & Observability (`erandil-feed`)

**Goal:** Add sequence-number gap detection, Prometheus `feed_stale_seconds` metrics, and automatic `StrategyRunner` market-order pausing when feeds go stale.

### 1C.1 File & Module Structure

- `crates/erandil-feed/src/health.rs` *(NEW)* — `FeedHealthTracker`, Prometheus gauges/counters, sequence gap detector.
- `crates/erandil-feed/src/{angelone.rs, binance.rs, us.rs}` *(MODIFY)* — Report every inbound packet's `(segment, venue, symbol, seq_num, exchange_ts_ms)` to `FeedHealthTracker`.

### 1C.2 Prometheus Metrics & Gap Detection

```rust
// crates/erandil-feed/src/health.rs
// Registered on the existing Prometheus registry:
// 1. Gauge:   erandil_feed_stale_seconds{segment, venue}
// 2. Counter: erandil_feed_sequence_gaps_total{segment, venue}
// 3. Counter: erandil_feed_reconnects_total{segment, venue}

pub struct SequenceState {
    pub last_seq: u64,
    pub last_rx_ms: i64,
}
```

- **Binance (`binance.rs`):** Track `u` / `U` (`firstUpdateId`, `finalUpdateId`) on depth streams. If `U > last_seq + 1`, increment `erandil_feed_sequence_gaps_total`, invalidate `SymbolBook.latest_depth`, and trigger an immediate REST depth snapshot resync.
- **AngelOne / US IEX (`angelone.rs`, `us.rs`):** Track monotonic exchange timestamp + packet sequence (where provided); if `now_ms - last_rx_ms > MAX_FEED_STALENESS_MS (5_000)` during active market hours, mark venue `STALE`.
- **Stale-Feed Circuit Breaker:** `MatchingEngine` reads `FeedHealthTracker::age_ms(segment)` before executing `StrategyRunner` orders. If `age_ms > 5_000`, `erandil-rms::validate_pre_trade` returns `RmsError::FeedStale` (exempting `replay.rs` where `is_replay == true`).

### 1C.3 Verification Tests (1C)

- `test_binance_seq_gap_triggers_resync`: Feed `u=100`, then `U=105` $\rightarrow$ assert gap counter increments by 1 and resync callback fires.
- `test_stale_feed_pauses_strategy_runner`: Advance mock clock by `6_000ms` without ticks $\rightarrow$ assert `erandil_feed_stale_seconds >= 6.0` and `StrategyRunner` order is rejected with `RmsError::FeedStale`.

## Sub-Step 1D: Settlement Daemons, TimescaleDB Optimization & Durable Recovery (`erandil-storage` & `erandil-engine`)

**Goal:** Automate Crypto 8h Funding, NFO Expiry & 15:15 IST MIS Auto-Square-Off, optimize TimescaleDB storage, and guarantee zero orphaned orders on daemon restart.

### 1D.1 TimescaleDB Compression & Continuous Aggregates (`migrations/20261217_02_timescale_opt.sql`)

```sql
-- 1. Enable 7-day compression on ticks & L2 snapshots
ALTER TABLE market_ticks SET (
    timescaledb.compress,
    timescaledb.compress_segmentby = 'segment, symbol',
    timescaledb.compress_orderby = 'ts DESC'
);
SELECT add_compression_policy('market_ticks', INTERVAL '7 days', if_not_exists => TRUE);

-- 2. Continuous Aggregate: 1-minute OHLCV (base for 5m/15m/1h/1d rollups)
CREATE MATERIALIZED VIEW ohlcv_1m
WITH (timescaledb.continuous) AS
SELECT
    time_bucket('1 minute', ts) AS bucket,
    segment,
    symbol,
    first(ltp, ts) AS open,
    max(ltp)       AS high,
    min(ltp)       AS low,
    last(ltp, ts)  AS close,
    sum(volume)    AS volume
FROM market_ticks
GROUP BY bucket, segment, symbol
WITH NO DATA;

SELECT add_continuous_aggregate_policy('ohlcv_1m',
    start_offset => INTERVAL '1 hour',
    end_offset   => INTERVAL '1 minute',
    schedule_interval => INTERVAL '1 minute',
    if_not_exists => TRUE
);
-- Repeat hierarchical CAs for ohlcv_5m, ohlcv_15m, ohlcv_1h, ohlcv_1d reading from ohlcv_1m.
```

### 1D.2 Settlement Daemons (`crates/erandil-storage/src/settlement.rs` *(NEW)*)

1. **Crypto 8h USDT-M Funding Rate Job:**
   - Runs at `00:00`, `08:00`, `16:00` UTC via `tokio-cron-scheduler`.
   - Queries all open `CRYPTO` perpetual positions. Fetches current `funding_rate` from `erandil-feed` cache.
   - Computes $\text{FundingFee} = \text{PositionQty} \times \text{MarkPrice} \times \text{FundingRate}$ (Longs pay when rate $> 0$; Shorts receive).
   - Writes an immutable `FUNDING_SETTLEMENT` ledger entry in PostgreSQL (idempotent via unique constraint `(user_id, symbol, settlement_ts)`).
2. **NFO Expiry & 15:15 IST MIS Auto-Square-Off Daemon:**
   - **15:15:00 IST (Mon–Fri):** Queries all open `MIS` (intraday) positions in `EQUITY_IN` and `FNO_IN`. Submits synthetic `reduce_only` `MARKET` orders directly into `OrderQueue` with tag `AUTO_SQUARE_OFF_1515`.
   - **15:30:00 IST (Expiry Days):** Queries all open `FNO_IN` contracts where `expiry_date == today_ist`.
     - Computes intrinsic settlement value: $\max(0, S - K)$ for CE, $\max(0, K - S)$ for PE, where $S$ is the 15:30 IST underlying closing price.
     - Closes positions at intrinsic value (or `0.00` for OTM), applies Indian ITM option exercise STT rules via `erandil_rms::compute_segment_fees`, and logs `EXPIRY_SETTLEMENT` ledger entries.

### 1D.3 Durable `OrderQueue` & `StrategyRunner` Recovery (`migrations/20261217_03_durable_state.sql`)

```sql
CREATE TABLE strategy_runner_checkpoints (
    strategy_id      UUID PRIMARY KEY,
    user_id          UUID NOT NULL,
    segment          TEXT NOT NULL,
    status           TEXT NOT NULL CHECK (status IN ('RUNNING', 'PAUSED', 'STOPPED')),
    state_json       JSONB NOT NULL,      -- Indicators, open bracket/OCO leg IDs
    last_processed_ts TIMESTAMPTZ NOT NULL,
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

- **Recovery Boot Sequence (on `erandil-engine` startup):**
  1. Load all `OPEN` / `PENDING_TRIGGER` orders (including child Bracket/OCO/GTT legs) from PostgreSQL into the 4 `MatchingEngine` shards (`resting_buys`/`sells`, `sl_buys`/`sells`, `trailing_sls`).
  2. Replay any unacknowledged `OrderQueue` intents from Redis Streams (`XREADGROUP`) using `order_id` idempotency.
  3. Hydrate all `RUNNING` `StrategyRunner` instances from `strategy_runner_checkpoints`.

### 1D.4 Verification Tests (1D)

- `test_crypto_funding_idempotency`: Run funding job twice for `08:00 UTC` $\rightarrow$ assert ledger is debited/credited exactly once.
- `test_nfo_expiry_itm_otm`: Hold 1 ITM CE and 1 OTM PE at expiry $\rightarrow$ assert OTM closes at `0.0`, ITM settles at `S - K` with STT applied.
- `test_engine_restart_preserves_oco_legs`: Place a Bracket order, drop and reinstantiate `MatchingEngine` from DB $\rightarrow$ assert SL and Target legs remain active in `SymbolBook`.

## Sub-Step 1E: Minimal Frontend UI Hooks (`frontend/src/`)

**Goal:** Surface the new P0 safety and realism primitives in the `#0B0E14` institutional UI without bloating the layout.

### 1E.1 UI Components to Add / Update

1. **Kill-Switch Lock Banner & `reduce_only` Mode (`Terminal` `/` & `Scalper` `/scalper`):**
   - Subscribe to WebSocket event `rms.kill_switch_updated`.
   - When `is_locked === true` for the active segment, render a compact, high-contrast amber/red top strip:
     `LOCKED (DAILY LOSS LIMIT) — Unlocks 09:00 IST • REDUCE-ONLY MODE ACTIVE`
   - Disable "Buy/Sell Open" buttons in 1-Click Scalper; keep "Flatten / Close Position" active and visually highlighted.
2. **Pre-Trade Fee & Slippage Estimator (Order Ticket):**
   - Add a collapsible 1-line summary above the Submit button:
     `Est. Slippage: ~2.4 bps (L2) • Est. Fees/STT: ₹42.18`
   - Powered by a lightweight `POST /api/v1/orders/preview` endpoint calling `ExecutionModel::simulate_market_fill` + `compute_segment_fees` in dry-run mode.
3. **Feed Health Pill (Top Navbar):**
   - Display a subtle 6px status dot next to the active segment selector (`Green` < 2s, `Amber` 2–5s, `Red + "FEED STALE — ALGOS PAUSED"` > 5s) driven by `/ws/v1/stream` heartbeat telemetry.

## Definition of Done (Sprint 1 Sign-Off)

- [ ] All 4 `MatchingEngine` shards fill via `RealisticExecutionModel` with L2 walking + latency queue.
- [ ] `erandil-rms` enforces hard Kill-Switch (`reduce_only`), Fat-Finger, Price-Band, and Greek/Margin limits with PostgreSQL + Redis persistence.
- [ ] Prometheus exposes `erandil_feed_stale_seconds` and `erandil_feed_sequence_gaps_total`; stale feeds auto-pause `StrategyRunner`.
- [ ] Crypto 8h funding, NFO 15:15 IST MIS auto-square-off, NFO expiry settlement, and TimescaleDB 7-day compression/CAs are running in staging.
- [ ] Engine restart test passes with zero orphaned Bracket/OCO/GTT legs.
- [ ] Frontend displays Kill-Switch lock banner, `reduce_only` state, and Order Ticket fee/slippage preview.
