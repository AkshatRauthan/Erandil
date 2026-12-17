# Erandil — Step 2 (P1): AI Behavioral & Quant Trade Coach ("Erandil Copilot")

**Scope:** Deterministic Quant/Behavioral Exports, Real-Time Tilt Sentinel, Automated EOD/Weekly Coaching Reports, and Strict Tool-Calling "Ask Your Ledger" Copilot.

**Core Architectural Rule (Zero-Hallucination Math):** The LLM **never** computes PnL, Expectancy, Sharpe, MFE/MAE, or Kelly sizing. Every metric is computed deterministically in Rust (`erandil-analytics`) and passed to the LLM strictly as typed JSON payloads or via bounded tool-call responses.

**Execution Order:** `2A` $\rightarrow$ `2B` $\rightarrow$ `2C` $\rightarrow$ `2D`

## Sub-Step 2A: Structured Quant & Behavioral Export Engine (`erandil-analytics`)

**Goal:** Build a deterministic analytics layer that joins closed trades, L2/tick excursion data, and `/journal` behavioral metadata (setup tags, emotion tags, 1–5★ discipline ratings) into clean, LLM-ready JSON summaries.

### 2A.1 File & Module Structure

- `crates/erandil-analytics/src/coach_export.rs` *(NEW)* — Core structs, MFE/MAE excursion calculator, Fractional Kelly efficiency audit, Setup $\times$ Emotion $\times$ Hour attribution, and "Cost of Mistakes" engine.
- `crates/erandil-analytics/src/lib.rs` *(MODIFY)* — Export `pub mod coach_export;`.
- `crates/erandil-api/src/routes/analytics.rs` *(MODIFY)* — Expose `GET /api/v1/analytics/coach-snapshot?segment=...&from=...&to=...`.

### 2A.2 Core Rust Signatures

```rust
// crates/erandil-analytics/src/coach_export.rs
use chrono::{DateTime, Utc};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoachSnapshot {
    pub user_id: Uuid,
    pub segment: String,
    pub period_start: DateTime<Utc>,
    pub period_end: DateTime<Utc>,
    pub total_trades: usize,
    pub net_pnl: Decimal,
    pub total_fees_and_slippage: Decimal,
    pub expectancy_per_trade: Decimal,
    pub profit_factor: f64,
    pub excursion_audit: ExcursionAudit,
    pub kelly_efficiency: KellyEfficiencyAudit,
    pub attribution_matrix: Vec<AttributionBucket>,
    pub cost_of_mistakes: CostOfMistakes,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExcursionAudit {
    pub avg_mfe_pct: f64,                // Max Favorable Excursion (%)
    pub avg_mae_pct: f64,                // Max Adverse Excursion (%)
    pub avg_capture_ratio: f64,          // Realized PnL / MFE (for winners)
    pub premature_exit_count: usize,     // Trades where 15m post-exit price moved > 1.5x further in favor
    pub premature_exit_left_on_table: Decimal,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KellyEfficiencyAudit {
    pub full_kelly_fraction: f64,        // f* = W - (1 - W) / R
    pub recommended_quarter_kelly: f64,  // 0.25 * f*
    pub actual_avg_risk_fraction: f64,   // Actual avg position risk / segment equity
    pub oversized_trade_count: usize,    // Trades risking > 0.5 * f*
    pub sizing_drag_pnl: Decimal,        // Excess drawdown attributable to oversized losers
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AttributionBucket {
    pub dimension: String,               // "setup" | "emotion" | "hour_ist" | "rating" | "setup_x_emotion"
    pub key: String,                     // e.g., "ORB_Breakout|FOMO" or "13:00-14:00"
    pub trade_count: usize,
    pub win_rate: f64,
    pub net_pnl: Decimal,
    pub expectancy: Decimal,
    pub avg_slippage_bps: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CostOfMistakes {
    pub low_discipline_pnl: Decimal,     // Sum PnL where journal rating <= 2 stars
    pub negative_emotion_pnl: Decimal,   // Sum PnL where emotion in ["FOMO", "Revenge", "Tilt", "Boredom"]
    pub counterfactual_net_pnl: Decimal, // net_pnl - negative_emotion_pnl (if negative)
    pub counterfactual_sharpe: f64,      // Recomputed Sharpe excluding negative-emotion trades
}

pub async fn build_coach_snapshot(
    pool: &sqlx::PgPool,
    user_id: Uuid,
    segment: &str,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> Result<CoachSnapshot, anyhow::Error>;
```

### 2A.3 Quantitative Math & Edge Cases

- **MFE / MAE Calculation:** Query `ohlcv_1m` continuous aggregates between `[entry_ts, exit_ts]` for each closed trade.
  - For Longs: $\text{MFE} = \frac{\max(\text{high}) - P_{\text{entry}}}{P_{\text{entry}}}$, $\text{MAE} = \frac{P_{\text{entry}} - \min(\text{low})}{P_{\text{entry}}}$.
  - For Shorts: Invert high/low.
- **Premature Exit Detection:** Query `ohlcv_1m` for `[exit_ts, exit_ts + 15m]`. If a winning trade's favorable move after exit exceeds $1.5 \times$ its realized gain, flag it as a premature exit.
- **Edge Case (Zero Trades / Unjournaled Trades):** If `total_trades == 0`, return zeroed metrics (never `NaN` or `Inf` in JSON). Unjournaled trades bucket into `"UNLABELED"` so the coach can explicitly prompt the user to journal them.

### 2A.4 Verification Tests (2A)

- `test_coach_snapshot_cost_of_mistakes`: Seed 10 trades (7 disciplined winners, 3 `"Revenge"` losers totaling `-₹15,000`) $\rightarrow$ assert `negative_emotion_pnl == -15000` and `counterfactual_sharpe > actual_sharpe`.
- `test_mfe_mae_capture_ratio`: Seed Long entry `100`, 1m high `110`, exit `105` $\rightarrow$ assert `avg_mfe_pct == 10.0` and `avg_capture_ratio == 0.50`.
- `test_zero_trades_no_nan`: Run `build_coach_snapshot` on empty range $\rightarrow$ assert valid JSON serialization with no `NaN`/`Infinity`.

## Sub-Step 2B: Real-Time Tilt & Revenge-Trading Sentinel (`erandil-rms` + `erandil-api`)

**Goal:** Detect behavioral tilt in real time as orders/fills happen, cite the user's *own* historical journal stats in an instant alert, and provide a 1-click **"15-Minute Cooldown"** lock using the existing `rms_kill_switch_state` table.

### 2B.1 File & Module Structure

- `crates/erandil-rms/src/sentinel.rs` *(NEW)* — `TiltSentinel`, rolling trade-velocity & lot-size spike detector, journal-backed alert payload.
- `crates/erandil-api/src/routes/rms.rs` *(MODIFY)* — Add `POST /api/v1/rms/cooldown` (activates a 15-minute `MANUAL_COOLDOWN` lock in `rms_kill_switch_state` + Redis).
- `crates/erandil-api/src/ws.rs` *(MODIFY)* — Broadcast `rms.tilt_alert` event over `/ws/v1/stream`.

### 2B.2 Core Rust Signatures

```rust
// crates/erandil-rms/src/sentinel.rs
use chrono::{DateTime, Utc};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum TiltSignalKind {
    RevengeSizingSpike,     // Lot size >= 1.8x rolling 20-trade median within 120s of a loss
    OvertradingVelocity,    // >= 4 trades opened within 5 minutes
    PostLossChasing,        // New opening order within 60s after >= 2 consecutive losses
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TiltAlertEvent {
    pub alert_id: Uuid,
    pub user_id: Uuid,
    pub segment: String,
    pub kind: TiltSignalKind,
    pub severity: String,               // "WARN" | "HIGH"
    pub headline: String,               // e.g., "Revenge Sizing Spike Detected (2.2x Normal Size)"
    pub historical_evidence: String,    // e.g., "Your journal shows -₹42,300 expectancy on Revenge/Tilt trades."
    pub suggested_cooldown_mins: u32,   // Default: 15
    pub triggered_at: DateTime<Utc>,
}

pub struct TiltEvaluatorState {
    pub recent_fills: Vec<(DateTime<Utc>, Decimal, Decimal)>, // (ts, qty, realized_pnl)
    pub median_qty_20: Decimal,
    pub historical_tilt_pnl: Decimal,
}

pub fn evaluate_tilt_signals(
    state: &TiltEvaluatorState,
    incoming_qty: Decimal,
    now: DateTime<Utc>,
) -> Option<TiltAlertEvent>;
```

### 2B.3 State Transitions & 1-Click Cooldown Flow

1. **Detection:** On every new opening order (or closed losing fill), `TiltSentinel` evaluates the in-memory sliding window (backed by Redis list `rms:recent_fills:{user_id}:{segment}`).
2. **Debounce:** Suppress duplicate alerts of the same `TiltSignalKind` for `5 minutes` to avoid alert fatigue.
3. **1-Click Cooldown (`POST /api/v1/rms/cooldown`):**
   - Accepts `{ "segment": "FNO_IN", "duration_mins": 15 }`.
   - Writes `is_locked = TRUE, reason = 'TILT_COOLDOWN', unlocks_at = NOW() + INTERVAL '15 minutes'` to `rms_kill_switch_state` and publishes to `rms:lock:{user_id}:{segment}`.
   - Reuses Sprint 1's `gatekeeper.rs` seamlessly: only `reduce_only` orders are permitted until the 15-minute timer expires.

### 2B.4 Verification Tests (2B)

- `test_revenge_sizing_spike_triggers_alert`: Seed 2 consecutive losing trades (`median_qty = 50`), submit new order with `qty = 100` within `60s` $\rightarrow$ assert `TiltSignalKind::RevengeSizingSpike` fires with historical PnL string.
- `test_cooldown_endpoint_enforces_reduce_only`: Call `POST /api/v1/rms/cooldown` $\rightarrow$ assert `validate_pre_trade` rejects new opening order with `RmsError::KillSwitchLocked` and allows closing order.

## Sub-Step 2C: Automated Post-Trade & Weekly Quant Review Generator

**Goal:** Automatically synthesize end-of-day (EOD) and weekly Markdown coaching reports from `CoachSnapshot`, persist them to PostgreSQL, and render them inside `/journal`.

### 2C.1 SQL Migration (`migrations/0012_ai_coaching_reports.sql`)

```sql
CREATE TABLE ai_coaching_reports (
    report_id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id          UUID NOT NULL,
    segment          TEXT NOT NULL CHECK (segment IN ('EQUITY_IN', 'EQUITY_US', 'FNO_IN', 'CRYPTO')),
    report_type      TEXT NOT NULL CHECK (report_type IN ('DAILY_EOD', 'WEEKLY_REVIEW')),
    period_start     TIMESTAMPTZ NOT NULL,
    period_end       TIMESTAMPTZ NOT NULL,
    snapshot_json    JSONB NOT NULL,         -- Exact deterministic CoachSnapshot used
    markdown_body    TEXT NOT NULL,          -- Structured LLM coaching narrative
    action_items     JSONB NOT NULL,         -- Array of 2-3 concrete rule adjustments
    model_used       TEXT NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, segment, report_type, period_start)
);

CREATE INDEX idx_ai_reports_user_seg ON ai_coaching_reports (user_id, segment, created_at DESC);
```

### 2C.2 Worker & Prompt Architecture (`crates/erandil-api/src/ai_coach.rs` *(NEW)*)

- **Schedule (`tokio-cron-scheduler`):**
  - `EQUITY_IN` & `FNO_IN`: `15:45 IST` (Mon–Fri)
  - `EQUITY_US`: `16:15 EST` (Mon–Fri)
  - `CRYPTO`: `00:05 UTC` (Daily)
  - `WEEKLY_REVIEW`: Sunday `18:00 UTC` (all active segments)
- **Strict System Prompt Contract:**
  - Input: Serialized `CoachSnapshot` JSON (PII stripped).
  - Output: Structured JSON `{ "markdown_body": "...", "action_items": ["..."] }` containing 4 fixed sections:
    1. **Session Verdict & Edge Summary**
    2. **Execution & Sizing Audit** (Slippage, MFE Capture, Kelly Efficiency)
    3. **Behavioral Attribution** (Best/Worst Setup $\times$ Emotion $\times$ Hour)
    4. **Next-Session Prescriptions** (Max 3 concrete, testable rules)
- **API Endpoints:**
  - `GET /api/v1/coach/reports?segment=...&limit=20`
  - `POST /api/v1/coach/reports/generate` (Manual on-demand trigger for testing/review, rate-limited to 3/day per user).

### 2C.3 Verification Tests (2C)

- `test_report_generation_idempotency`: Trigger EOD job twice for the same `(user_id, segment, period_start)` using a mocked LLM client $\rightarrow$ assert only 1 row exists in `ai_coaching_reports`.
- `test_skips_zero_trade_sessions`: Run EOD job for a user with `0` trades today $\rightarrow$ assert LLM API is **not** called (saves token cost).

## Sub-Step 2D: Tool-Calling "Ask Your Ledger" Copilot Drawer (`erandil-api` + `frontend/`)

**Goal:** Add an interactive side-drawer in `/portfolio` and `/journal` where traders can interrogate their trading history in natural language, powered by strict Rust tool-calling.

### 2D.1 Tool-Calling Contract (`crates/erandil-api/src/routes/copilot.rs` *(NEW)*)

Expose `POST /api/v1/copilot/chat` (streaming SSE or JSON response) with an agentic loop capped at **max 4 tool calls per turn**. Register these 4 deterministic Rust tools:

| Tool Name | Input Schema | Backed By (`erandil-analytics`) |
| :--- | :--- | :--- |
| `get_coach_snapshot` | `{ segment, from_date, to_date }` | `coach_export::build_coach_snapshot` |
| `query_trades_filtered` | `{ segment, setup_tag?, emotion_tag?, min_rating?, max_rating?, sort_by: "pnl_asc"|"pnl_desc", limit: <=20 }` | Parameterized SQL query on `trades` + `journal_entries` |
| `get_attribution_breakdown` | `{ segment, dimension: "setup"|"emotion"|"hour_ist"|"symbol", from_date, to_date }` | `coach_export::AttributionBucket` aggregation |
| `get_var_and_kelly_audit` | `{ segment, lookback_days }` | Existing `/portfolio` VaR/CVaR + Kelly calculator |

- **Security & Isolation:** `user_id` is **never** an LLM tool parameter; it is injected strictly from the authenticated JWT session inside Rust so cross-tenant data leakage is impossible.

### 2D.2 Frontend Components (`frontend/src/components/copilot/`)

1. **`TiltSentinelToast.tsx` (Global in `Terminal` `/` & `Scalper` `/scalper`):**
   - Listens to `rms.tilt_alert` on `/ws/v1/stream`.
   - Displays a high-contrast `#0B0E14` + amber/red bordered institutional toast citing `historical_evidence` with a 1-click **"Activate 15m Cooldown"** button (`POST /api/v1/rms/cooldown`).
2. **`CoachingReportsTab.tsx` (Inside `/journal`):**
   - Adds a **"Quant Coach"** tab alongside trade entries, rendering saved `DAILY_EOD` and `WEEKLY_REVIEW` Markdown reports + clickable action-item checklists.
3. **`CopilotDrawer.tsx` (Slide-over drawer in `/portfolio` & `/journal`):**
   - Triggered via a subtle `"Ask Copilot"` button in the top-right header (`Cmd/Ctrl + K` shortcut).
   - Includes 3 one-click starter chips:
     - *"What is my Cost of Mistakes this month?"*
     - *"Compare my win rate by hour of day"*
     - *"Show my 5 worst trades rated 5★ discipline"*
   - Renders tool-call badges (e.g., `Queried: get_attribution_breakdown`) so traders trust the numbers are live from their ledger.

### 2D.3 Verification Tests (2D)

- `test_copilot_tool_dispatch_injects_session_user`: Invoke `query_trades_filtered` through the copilot router with a forged `user_id` in tool args $\rightarrow$ assert Rust ignores it and queries strictly with the JWT `user_id`.
- `test_copilot_max_tool_loop_guard`: Mock an LLM returning infinite tool calls $\rightarrow$ assert the loop terminates cleanly after 4 iterations with a graceful fallback message.

## Definition of Done (Step 2 Sign-Off)

- [ ] `erandil-analytics::coach_export` returns deterministic `CoachSnapshot` JSON with MFE/MAE, Kelly Efficiency, Attribution Matrix, and Cost of Mistakes.
- [ ] `erandil-rms::sentinel` detects revenge sizing / overtrading velocity and broadcasts `rms.tilt_alert` with working 1-click 15-minute cooldown via `rms_kill_switch_state`.
- [ ] `ai_coaching_reports` migration is applied and EOD/Weekly reports render cleanly in `/journal`.
- [ ] `CopilotDrawer` in `/portfolio` and `/journal` answers natural-language ledger questions using strict Rust tool-calling with zero LLM-computed math.
