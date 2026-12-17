# Erandil — Principal Quant Product & Architecture Specification

**Document Type:** Engineering & Product Roadmap (`v2.0`)

**Target Stack:** Rust (`erandil-*`), TimescaleDB/PostgreSQL, Redis, Prometheus, React/TypeScript/Tailwind

**Segments:** Equity (NSE/BSE INR, NASDAQ/NYSE USD) | F&O (NFO INR) | Crypto (Binance Spot & USDT-M Perps)

## 1. Executive Summary & Architectural North Star

Erandil already possesses a rare foundation: a low-latency Rust core, strict multi-asset segment isolation, institutional-grade portfolio analytics, and a deep behavioral journal. Most paper-trading platforms fail serious traders because they suffer from **fantasy fills** (zero slippage, infinite liquidity), **fragmented feedback loops** (journaling disconnected from quantitative attribution), and **closed ecosystems** (no programmatic access).

**The Next-Phase North Star:**

Transform Erandil into the **"Bloomberg + QuantConnect + Behavioral Coach" for systematic and discretionary traders** by executing on five compounding pillars:

1. **Execution Realism & Hard RMS** (Making paper results statistically indistinguishable from live trading).
2. **AI Behavioral & Quant Coach** (Turning your unique Journal + Portfolio Attribution + Orderbook data into an unfair moat).
3. **Standalone Developer Platform & SDKs** (Unlocking algorithmic traders, TradingView webhook users, and Python quants).
4. **Institutional Research Engine** (Walk-Forward Analysis, OOS validation, and portfolio-level backtesting).
5. **Verified Track Records & Prop-Simulation** (Turning verified paper ledgers into social proof, strategy sharing, and prop-firm evaluation sandboxes).

## 2. Prioritized Roadmap Matrix

| Priority | Initiative | Primary Crates / Services | User Value | Strategic Moat |
| :--- | :--- | :--- | :--- | :--- |
| **P0** | **Execution Realism, Fee Engine & Hard RMS** | `erandil-engine`, `erandil-rms`, `erandil-feed` | Eliminates "paper-to-live" shock; enforces real risk discipline. | High (Trust & Accuracy) |
| **P1** | **AI Behavioral & Quant Trade Coach** | `erandil-analytics`, `erandil-api`, New `erandil-ai` worker | Connects emotional tags & setups to actual PnL/VaR drag. | **Very High (Unique Moat)** |
| **P1** | **Developer Portal, TradingView Bridge & SDKs** | Separate Web App, `erandil-api`, `erandil-py`, `@erandil/sdk` | Enables Python quants & PineScript traders to run live paper algos. | High (Ecosystem Lock-in) |
| **P2** | **Walk-Forward & Multi-Asset Research** | `erandil-engine`, `erandil-analytics` | Prevents overfitting in `/backtest`; adds OOS & parameter heatmaps. | Medium-High (Quant Retention) |
| **P3** | **Verified Track Records & Prop Challenges** | `erandil-storage`, `erandil-rms`, `erandil-api` | Shareable, tamper-proof equity curves & prop-firm evaluation modes. | High (Viral Growth / Monetization) |

## 3. Phase 1 (P0): Production Hardening, Execution Realism & RMS Maturity

Before scaling users or opening the Developer API, the matching engine and risk layer must be bulletproof.

### 3.1 Realistic Fill, Slippage & Cost Engine (`erandil-engine`)

Paper trading at mid-price or last-traded-price (LTP) invalidates scalping and F&O strategies. Upgrade `erandil-engine` with a pluggable `ExecutionModel` trait:

- **L2 Orderbook Walking (Market & Stop Orders):**
  - Instead of filling at LTP, consume resting liquidity from the live/replayed L2 book in `erandil-feed`.
  - If order quantity $Q$ exceeds top-of-book depth, compute the Volume-Weighted Average Fill Price (VWAP) across levels, plus a configurable market-impact term for thin NFO options:

$$\text{Slippage}_{\text{bps}} = \text{Spread}_{\text{bps}} \cdot 0.5 + k \cdot \sigma \cdot \sqrt{\frac{Q}{V_{\text{1m}}}}$$

where $\sigma$ is rolling 1-minute volatility and $V_{\text{1m}}$ is 1-minute volume.

- **Latency Injection:** Add configurable network/exchange round-trip latency (e.g., `15ms–80ms` for NSE/Binance, `5ms–30ms` for US IEX) inside `OrderQueue` before matching, preventing look-ahead bias in both `/scalper` and `StrategyRunner`.
- **Segment-Accurate Fee & Tax Ledger (`erandil-storage`):**
  - **India Equity & NFO:** Brokerage (flat ₹20 or % cap), STT/CTT (buy/sell asymmetric for options vs. futures), NSE transaction charges, SEBI turnover fees, GST (18%), and stamp duty.
  - **US Equity:** SEC Section 31 fee, FINRA TAF, and configurable per-share commission.
  - **Crypto (Binance):** Maker/Taker tier fees + **8-hour Funding Rate settlements** (applied automatically via a scheduled job in `erandil-engine` to open USDT-M Perp positions).
- **NFO Expiry & Auto-Square-Off Daemon:** Simulate Indian NFO weekly/monthly expiry settlement (ITM options settled at intrinsic value with STT implications; OTM options expire worthless; MIS intraday positions auto-squared off at 15:15 IST).

### 3.2 Hard Pre-Trade Risk Management System (`erandil-rms`)

Move `erandil-rms` from passive warnings to a deterministic, sub-millisecond pre-trade gatekeeper sitting directly in front of `OrderQueue`:

- **Hard Kill-Switch & Daily Drawdown Lock:** User-configurable rules (e.g., *"Lock segment for the rest of the session if realized + unrealized PnL hits $-2\%$ or 3 consecutive losses"*). Once triggered, `erandil-rms` rejects all new opening orders (allowing only `reduce_only` / exit orders) and cannot be overridden until the next session reset.
- **Fat-Finger & Price-Band Protection:** Reject limit orders $> X\%$ away from mark price or notional value $> Y\%$ of segment equity.
- **Greeks & Margin Guardrails (NFO & Crypto):**
  - Real-time SPAN + Exposure margin approximation for NFO hedged vs. naked positions.
  - Portfolio-level Net Delta / Vega caps per segment.
  - Crypto isolated vs. cross-margin liquidation engine integrated with your existing Liquidation Radar.

### 3.3 Feed Resilience, Storage & Observability (`erandil-feed`, TimescaleDB, Prometheus)

- **Feed Heartbeat & Gap Recovery:** Implement sequence-number gap detection on Binance/AngelOne/Alpaca WebSockets. Emit `feed_stale_seconds{segment, venue}` to Prometheus; if stale $> 5\text{s}$, `erandil-rms` automatically pauses `StrategyRunner` market orders to prevent stale-quote fills.
- **TimescaleDB Optimization:**
  - Enforce automated compression policies on tick/L2 hypertables older than 7 days (`timescaledb.compress_segmentby = 'symbol, segment'`).
  - Use TimescaleDB Continuous Aggregates for `1m`, `5m`, `15m`, `1h`, and `1d` OHLCV rollups to slash `/replay` and `/backtest` query latency.
- **Deterministic State Recovery:** Ensure `StrategyRunner` persists its internal state machine and open `OrderQueue` intents to PostgreSQL/Redis Streams so a daemon restart never orphans live bracket/OCO/GTT legs.

## 4. Phase 2 (P1): AI Behavioral & Quant Trade Coach ("Erandil Copilot")

**Why this is your biggest unfair advantage:** You already own the complete closed loop—*Market Context* (IVR, Funding, RVOL) + *Execution* (Orderbook, Slippage, Hold Time) + *Quantitative Risk* (VaR, Kelly, Attribution) + *Human Psychology* (Journal tags, emotions, 1–5★ ratings). No generic LLM wrapper has this structured dataset.

### 4.1 Core Capabilities

1. **Real-Time Tilt & Revenge-Trading Sentinel (Live Guardrail):**
   - Monitors `erandil-engine` trade velocity, position sizing spikes relative to Fractional Kelly, and recent loss streaks.
   - *Trigger example:* User takes 2 consecutive losing scalps on NIFTY ATM options, increases lot size by $2\times$ within 90 seconds, and has a historical journal pattern showing `-₹42,000` expectancy when tagging `"FOMO"` or `"Revenge"`.
   - *Action:* Fires a non-intrusive, high-contrast institutional alert in `/terminal` and `/scalper` citing their **own historical stats** and offering a 1-click "15-Minute Cooldown".
2. **Automated Post-Trade & Weekly Quant Review:**
   - Async worker (`erandil-ai` or Rust background job) runs at market close (IST 15:45 for India, EST 16:15 for US, UTC 00:05 for Crypto).
   - Synthesizes a structured Markdown report saved directly into `/journal`:
     - **Edge Decomposition:** Which setup + emotion + hour-of-day combinations generated positive Expectancy vs. negative Expectancy.
     - **Execution Audit:** Average slippage paid, premature exits (comparing exit price to 15m/1h post-exit MFE/MAE), and sizing efficiency vs. Fractional Kelly.
     - **Actionable Prescription:** 2–3 concrete rule adjustments (e.g., *"Disabling trades between 13:00–14:00 IST on NFO would have improved your Sharpe from $1.12$ to $1.68$"*).
3. **Interactive "Ask Your Ledger" Copilot:**
   - A side-drawer chat in `/portfolio` and `/journal` powered by **strict Tool-Calling (Function Calling)** against `erandil-analytics` SQL/API endpoints—**never** letting the LLM hallucinate math.
   - *Example queries:* *"Compare my win rate on high-IVR (>70) short straddles vs low-IVR (<30)"* or *"Show me my 5 worst trades where I rated my discipline 5★."*

### 4.2 Architectural Guardrails

- **Strict Math Isolation:** All metrics (Sharpe, VaR, MFE/MAE, Expectancy) are computed deterministically in Rust (`erandil-analytics`) and passed to the LLM as structured JSON payloads.
- **Data Privacy:** Strip PII; store generated coaching insights in a dedicated `ai_coaching_reports` table linked by `user_id`, `segment`, and `period_start/end`.

## 5. Phase 3 (P1/P2): Standalone Developer Platform & Polyglot SDKs

You already built the backend primitives (`api_keys`, `webhooks`, `inbound_webhook_tokens`, `/ws/v1/stream`). Now productize them into a dedicated **Developer Portal** (e.g., `developers.erandil.io`).

### 5.1 Standalone Developer Portal (Separate Frontend Repo/App)

- **API Key & Scope Management:** Granular RBAC scopes per key (`read:market`, `read:portfolio`, `trade:equity`, `trade:fno`, `trade:crypto`, `admin:webhooks`) + IP allowlisting + expiry dates.
- **Interactive API Explorer:** Auto-generated from an OpenAPI 3.1 spec emitted directly by `erandil-api` (using `utoipa` in Rust), with live "Try It" requests against the user's paper account.
- **Webhook Inspector & Replay:** Delivery logs, HTTP status codes, latency, HMAC-SHA256 signature verification helper, and 1-click "Redeliver Event" from DLQ.
- **TradingView & Alert-to-Order Bridge (High-Demand Feature):**
  - A dedicated UI wizard that generates a ready-to-paste JSON payload + `inbound_webhook_tokens` URL for **TradingView PineScript alerts**.
  - Supports dynamic templates: `{"token": "...", "segment": "NFO", "symbol": "{{ticker}}", "side": "{{strategy.order.action}}", "qty": 50, "order_type": "MARKET", "bracket": {"sl_pct": 1.0, "tp_pct": 2.5}}`.

### 5.2 API Production Hardening (`erandil-api`)

- **Idempotency Keys:** Require/support `X-Idempotency-Key` (UUID) on all order placement endpoints, backed by Redis (`SET NX EX 86400`), preventing duplicate fills on network retries.
- **Distributed Rate Limiting:** Redis-backed Token Bucket per `api_key_id` (e.g., 10 orders/sec, 100 read req/sec) returning standard `X-RateLimit-Remaining` and `Retry-After` headers.
- **Versioned WebSocket Protocol (`/ws/v1/stream`):** Multiplexed channels (`orderbook`, `trades`, `orders`, `positions`, `account_risk`) with sequence numbers and heartbeat `ping/pong`.

### 5.3 Official Polyglot SDKs

1. **Python Quant SDK (`erandil-py` on PyPI):**
   - Async-first (`httpx` + `websockets`) with a synchronous wrapper for Jupyter Notebooks.
   - Native **Polars / Pandas DataFrame** exports for OHLCV, fills, and journal data.
   - **Backtest-to-Live Parity Interface:** Write a strategy class once inheriting from `erandil.Strategy`; run it locally against historical data or attach it live to `/ws/v1/stream` with zero code changes.
2. **TypeScript / Node SDK (`@erandil/sdk` on npm):**
   - Strictly typed request/response models generated from `erandil-api`'s OpenAPI spec.
   - Built-in automatic WebSocket reconnection with exponential backoff and local orderbook state manager.

## 6. Phase 4 (P2): Institutional Quantitative Research Engine

Upgrade `/backtest` from a single-run simulator to a scientific validation suite that protects traders from curve-fitting.

### 6.1 Walk-Forward Analysis (WFA) & Out-of-Sample (OOS) Engine

- Split historical data into rolling In-Sample (IS) optimization windows and Out-of-Sample (OOS) validation windows (e.g., 6 months IS $\rightarrow$ 2 months OOS, rolled forward).
- Compute **Walk-Forward Efficiency (WFE)**:

$$\text{WFE} = \frac{\text{Annualized OOS Return}}{\text{Annualized IS Return}}$$

- Render **2D Parameter Sensitivity Heatmaps** (e.g., Fast EMA vs. Slow EMA colored by Sharpe Ratio) so traders can visually verify they are sitting on a stable plateau rather than a fragile peak.

### 6.2 Multi-Asset Portfolio Backtester

- Allow backtesting a **basket of strategies** simultaneously across a segment (e.g., 1 Mean-Reversion + 1 Momentum strategy on NSE Equity) sharing a single capital pool and `erandil-rms` drawdown limit.
- Output portfolio-level correlation matrix between strategy equity curves, combined VaR/CVaR, and capital utilization over time.

### 6.3 Sandboxed Custom Strategy Runtime

- Support user-authored strategies compiled to **WebAssembly (WASM)** (via `wasmtime` inside `erandil-engine`) for ultra-fast, memory-safe Rust/AssemblyScript execution, alongside a containerized Python gRPC bridge for `erandil-py` strategies.

## 7. Phase 5 (P3): Verified Track Records, Strategy Sharing & Prop-Firm Mode

Once execution is realistic and RMS is ironclad, Erandil's ledger becomes a **verifiable credential**.

### 7.1 Cryptographically Verifiable Track Records

- Allow users to generate a public, read-only **Erandil Verified Tearsheet** (`erandil.io/u/{handle}/{segment}`) backed directly by `erandil-storage` immutable ledger hashes.
- Displays verified Equity Curve, Sharpe, Sortino, Max Drawdown, Profit Factor, and Trade Distribution—**impossible to cherry-pick or Photoshop**.

### 7.2 Prop-Firm Evaluation Sandbox ("Challenge Mode")

- Expand your existing `/alerts` Discipline Challenges into full **Prop-Firm Simulation Accounts** (e.g., *"$100k US Equity Challenge"* or *"₹25L NFO Intraday Challenge"*):
  - Strict `erandil-rms` enforcement: 5% Max Daily Loss, 10% Max Total Drawdown, Profit Target 8%, Minimum 5 Trading Days.
  - Live progress dashboard with automatic pass/fail state transitions and shareable completion badges.
- **Monetization & Community Flywheel:** Great for onboarding serious retail traders who want to test themselves before paying real prop-firm evaluation fees.

### 7.3 Strategy Marketplace & "Shadow Mode" Copy-Paper-Trading

- Creators can publish live `StrategyRunner` instances as **Signal-Only (Black-Box)** or **Open-Source** templates.
- Subscribers can allocate virtual paper capital to "Shadow" a strategy in real time, viewing live fills and attribution in their own `/portfolio` without exposing the creator's proprietary logic.

## 8. Concrete 90-Day Execution Plan

### Sprint 1–2 (Days 1–30): Hardening & Realism (P0)

- [ ] Implement `ExecutionModel` (L2 book walking + slippage + latency injection) in `erandil-engine`.
- [ ] Build segment-specific Fee/Tax/Funding Rate settlement engines in `erandil-engine` & `erandil-storage`.
- [ ] Upgrade `erandil-rms` with hard daily drawdown kill-switch and pre-trade fat-finger checks.
- [ ] Add TimescaleDB compression/continuous aggregates and Prometheus `feed_stale_seconds` alerts.

### Sprint 3–4 (Days 31–60): Developer Ecosystem & TradingView Bridge (P1)

- [ ] Add `X-Idempotency-Key`, Redis Token Bucket rate-limiting, and `utoipa` OpenAPI 3.1 generation to `erandil-api`.
- [ ] Launch standalone Developer Portal (`developers.erandil.io`) with API Key RBAC, Webhook Inspector, and **TradingView PineScript Webhook Wizard**.
- [ ] Publish `erandil-py` (v0.1) and `@erandil/sdk` (v0.1) with full REST + `/ws/v1/stream` support.

### Sprint 5–6 (Days 61–90): AI Behavioral & Quant Coach (P1)

- [ ] Build `erandil-analytics` structured JSON export endpoints (MFE/MAE, attribution by emotion/setup/hour, Kelly audit).
- [ ] Implement the **Real-Time Tilt & Revenge-Trading Sentinel** in `erandil-rms` + frontend toast/cooldown UI.
- [ ] Deploy automated End-of-Day / Weekly Quant Review generator feeding directly into `/journal`, plus the tool-calling "Ask Your Ledger" Copilot drawer.

*Prepared for Erandil Engineering & Product Leadership.*
