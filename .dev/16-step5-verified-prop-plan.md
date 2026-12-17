# Erandil — Step 5 (P3): Verified Track Records & Prop-Firm Evaluation Sandbox

**Scope:** Cryptographically Verifiable Track Records (SHA-256 Hash-Chained Ledger), Public Read-Only Tearsheets (`/u/:handle/:segment`), Prop-Firm Evaluation Sandbox ("Challenge Mode") integrated with `erandil-rms`, and Frontend Verification & Prop UI.

**Existing Primitives Leveraged:**
- `crates/erandil-storage` (append-only `ledger_entries` + `fills`)
- `crates/erandil-rms` (`gatekeeper.rs` Kill-Switch & `rms_kill_switch_state`)
- `crates/erandil-api/src/modules/alerts/` (Discipline Challenges backend)
- `frontend/src/pages/AlertsPage.tsx` & `PortfolioPage.tsx` (`#0B0E14` institutional UI)

**Execution Order:** `5A` $\rightarrow$ `5B` $\rightarrow$ `5C`

## Sub-Step 5A: Cryptographically Verifiable Track Records (`erandil-storage` + `erandil-api`)

**Goal:** Make every trader's paper ledger cryptographically tamper-evident via a deterministic `SHA-256` hash chain over `ledger_entries` + `fills`, and expose opt-in, read-only public tearsheets at `GET /api/v1/public/tearsheet/{handle}/{segment}`.

### 5A.1 SQL Migration (`migrations/0014_verified_track_records.sql`)

```sql
-- 1. Opt-in public handles & segment visibility
CREATE TABLE public_profiles (
    user_id               UUID PRIMARY KEY,
    handle                TEXT NOT NULL UNIQUE CHECK (handle ~ '^[a-zA-Z0-9_-]{3,24}$'),
    display_name          TEXT NOT NULL,
    bio                   TEXT DEFAULT '',
    visible_segments      TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[], -- e.g., {'FNO_IN', 'CRYPTO'}
    shadow_sharing_enabled BOOLEAN NOT NULL DEFAULT FALSE,         -- Hook for Shadow Strategy Mode
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Hash-chained ledger integrity metadata
ALTER TABLE ledger_entries
    ADD COLUMN IF NOT EXISTS prev_hash   TEXT,
    ADD COLUMN IF NOT EXISTS entry_hash  TEXT;

CREATE INDEX IF NOT EXISTS idx_ledger_user_seg_seq
    ON ledger_entries (user_id, segment, created_at ASC, id ASC);

-- 3. Periodic signed/verified chain checkpoints
CREATE TABLE ledger_hash_checkpoints (
    checkpoint_id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id               UUID NOT NULL,
    segment               TEXT NOT NULL,
    last_ledger_id        UUID NOT NULL,
    entry_count           BIGINT NOT NULL,
    chain_head_hash       TEXT NOT NULL,   -- SHA-256 hex digest
    verified_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, segment, last_ledger_id)
);
```

### 5A.2 File & Module Structure

- `crates/erandil-storage/src/ledger_chain.rs` *(NEW)* — Deterministic canonical serialization, `SHA-256` chain builder, and full-history tamper-detection verifier.
- `crates/erandil-api/src/modules/public_tearsheet.rs` *(NEW)* — Public read-only endpoints:
  - `GET /api/v1/public/tearsheet/:handle/:segment`
  - `GET /api/v1/public/tearsheet/:handle/:segment/verify`
  - `PUT /api/v1/profile/public` (authenticated user opt-in/handle management)

### 5A.3 Core Rust Signatures & Hash Chain Math

```rust
// crates/erandil-storage/src/ledger_chain.rs
use chrono::{DateTime, Utc};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

pub const GENESIS_HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";

#[derive(Debug, Clone)]
pub struct CanonicalLedgerRecord {
    pub id: Uuid,
    pub user_id: Uuid,
    pub segment: String,
    pub entry_type: String,     // FILL | FEE | FUNDING_SETTLEMENT | EXPIRY_SETTLEMENT
    pub symbol: String,
    pub amount: Decimal,        // Normalized to fixed 8 decimal places
    pub balance_after: Decimal, // Normalized to fixed 8 decimal places
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChainVerificationResult {
    pub is_valid: bool,
    pub total_entries_verified: usize,
    pub chain_head_hash: String,
    pub broken_at_entry_id: Option<Uuid>,
    pub verified_at: DateTime<Utc>,
}

/// Computes H_n = SHA256(prev_hash || "|" || id || "|" || segment || "|" || type || "|" || symbol || "|" || amount || "|" || balance_after || "|" || ts_nanos)
pub fn compute_entry_hash(prev_hash: &str, rec: &CanonicalLedgerRecord) -> String;

/// Walks all ledger_entries for (user_id, segment) in deterministic (created_at ASC, id ASC) order.
pub async fn verify_user_segment_chain(
    pool: &sqlx::PgPool,
    user_id: Uuid,
    segment: &str,
) -> Result<ChainVerificationResult, anyhow::Error>;
```

### 5A.4 Privacy & Anti-Tamper Rules

- **Zero PII Leakage:** Public tearsheet endpoints **never** expose email, raw `user_id`, open resting orders, or private `/journal` Markdown notes. They return strictly: `handle`, `display_name`, `segment`, `equity_curve`, `sharpe`, `sortino`, `max_drawdown_pct`, `profit_factor`, `win_rate`, `total_trades`, `prop_badges`, and `chain_head_hash`.
- **Write-Time Chaining:** Every insert into `ledger_entries` acquires a per-`(user_id, segment)` advisory lock (`pg_advisory_xact_lock`) inside the transaction, reads the latest `entry_hash` (or `GENESIS_HASH`), computes `H_n`, and writes both `prev_hash` and `entry_hash`.

### 5A.5 Verification Tests (5A)

- `test_ledger_chain_valid_sequence`: Insert 5 sequential ledger entries $\rightarrow$ assert `verify_user_segment_chain` returns `is_valid == true` and `total_entries_verified == 5`.
- `test_ledger_chain_detects_tamper`: Mutate `amount` by `+0.01` on entry #3 directly in SQL $\rightarrow$ assert `verify_user_segment_chain` returns `is_valid == false` and `broken_at_entry_id == Some(entry_3.id)`.
- `test_public_tearsheet_respects_visibility`: Request `GET /api/v1/public/tearsheet/alice/FNO_IN` when `FNO_IN` is not in `visible_segments` $\rightarrow$ assert `404 Not Found`.

## Sub-Step 5B: Prop-Firm Evaluation Sandbox ("Challenge Mode")

**Goal:** Expand `/alerts` Discipline Challenges into full institutional Prop-Firm Evaluation Accounts enforced deterministically by `erandil-rms`, with automatic `ACTIVE -> PASSED | FAILED` state transitions.

### 5B.1 SQL Migration (`migrations/0015_prop_challenges.sql`)

```sql
CREATE TABLE prop_challenges (
    challenge_id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                 UUID NOT NULL,
    segment                 TEXT NOT NULL CHECK (segment IN ('EQUITY_IN', 'EQUITY_US', 'FNO_IN', 'CRYPTO')),
    tier_name               TEXT NOT NULL,          -- e.g., '₹25L NFO Intraday' | '$100K US Equity' | '$50K Crypto Perps'
    starting_capital        NUMERIC(18, 4) NOT NULL,
    current_equity          NUMERIC(18, 4) NOT NULL,
    high_water_mark         NUMERIC(18, 4) NOT NULL,
    day_start_equity        NUMERIC(18, 4) NOT NULL,
    max_daily_loss_pct      NUMERIC(6, 4) NOT NULL DEFAULT 0.0500, -- 5%
    max_total_drawdown_pct  NUMERIC(6, 4) NOT NULL DEFAULT 0.1000, -- 10%
    profit_target_pct       NUMERIC(6, 4) NOT NULL DEFAULT 0.0800, -- 8%
    min_trading_days        INT NOT NULL DEFAULT 5,
    trading_days_completed  INT NOT NULL DEFAULT 0,
    last_trade_date         DATE,
    status                  TEXT NOT NULL DEFAULT 'ACTIVE'
                            CHECK (status IN ('ACTIVE', 'PASSED', 'FAILED')),
    failure_reason          TEXT,                   -- 'DAILY_LOSS_BREACH' | 'MAX_DRAWDOWN_BREACH'
    started_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at            TIMESTAMPTZ
);

CREATE UNIQUE INDEX idx_one_active_prop_per_segment
    ON prop_challenges (user_id, segment) WHERE status = 'ACTIVE';
```

### 5B.2 File & Module Structure

- `crates/erandil-rms/src/prop_challenge.rs` *(NEW)* — Pure deterministic state-machine evaluator (`evaluate_prop_challenge`).
- `crates/erandil-api/src/modules/alerts/prop_routes.rs` *(NEW)* — Endpoints:
  - `GET /api/v1/prop/challenges` (list active + historical challenges)
  - `POST /api/v1/prop/challenges/start` (enroll in a tier; syncs `max_daily_loss_pct` into `rms_segment_rules`)
  - `GET /api/v1/prop/challenges/:id` (detailed compliance snapshot)

### 5B.3 Core Rust Signatures & State Transitions

```rust
// crates/erandil-rms/src/prop_challenge.rs
use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PropStatus {
    Active,
    Passed,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PropEvaluationOutcome {
    pub new_status: PropStatus,
    pub failure_reason: Option<String>,
    pub daily_loss_used_pct: f64,      // e.g., 0.021 (2.1% of 5.0% limit)
    pub total_dd_used_pct: f64,        // e.g., 0.045 (4.5% of 10.0% limit)
    pub profit_progress_pct: f64,      // e.g., 0.062 (6.2% of 8.0% target)
    pub trading_days_completed: i32,
}

pub fn evaluate_prop_challenge(
    challenge: &PropChallengeState,
    current_equity: Decimal,
    today: NaiveDate,
    traded_today: bool,
) -> PropEvaluationOutcome;
```

### 5B.4 Deterministic Rules & `erandil-rms` Integration

1. **Failure Checks (Evaluated First — Highest Priority):**
   - **Daily Loss Breach:** $\frac{\text{day\_start\_equity} - \text{current\_equity}}{\text{day\_start\_equity}} \ge \text{max\_daily\_loss\_pct}$ (5%) $\rightarrow$ `FAILED (DAILY_LOSS_BREACH)`.
   - **Total Drawdown Breach:** $\frac{\text{starting\_capital} - \text{current\_equity}}{\text{starting\_capital}} \ge \text{max\_total\_drawdown\_pct}$ (10%) $\rightarrow$ `FAILED (MAX_DRAWDOWN_BREACH)`.
   - **Hard RMS Action on `FAILED`:** Automatically writes `is_locked = TRUE, reason = 'PROP_CHALLENGE_FAILED'` to `rms_kill_switch_state` and flattens open positions (`reduce_only`) so the breached evaluation ledger is frozen cleanly.
2. **Pass Check (Evaluated Only if Not Failed):**
   - $\frac{\text{current\_equity} - \text{starting\_capital}}{\text{starting\_capital}} \ge \text{profit\_target\_pct}$ (8%) **AND** `trading_days_completed >= min_trading_days` (5) $\rightarrow$ `PASSED`.
   - On `PASSED`, award a verified completion badge linked to the current `ledger_hash_checkpoints.chain_head_hash` so it displays on `/u/:handle/:segment`.
3. **Session Rollover:** A daily cron job resets `day_start_equity = current_equity` at market open (`09:00 IST` for India, `09:30 EST` for US, `00:00 UTC` for Crypto).

### 5B.5 Verification Tests (5B)

- `test_prop_fails_on_5pct_daily_loss`: Set `day_start_equity = 100_000`, drop `current_equity = 94_999` $\rightarrow$ assert `new_status == PropStatus::Failed` with `DAILY_LOSS_BREACH`.
- `test_prop_requires_min_5_trading_days`: Hit `+10%` profit on Day 3 $\rightarrow$ assert `new_status == PropStatus::Active`; hit Day 5 with `+8.2%` $\rightarrow$ assert `new_status == PropStatus::Passed`.
- `test_one_active_challenge_per_segment`: Attempt to start a second `ACTIVE` challenge on `FNO_IN` $\rightarrow$ assert `409 Conflict`.

## Sub-Step 5C: Frontend Verified Tearsheet & Prop-Firm Mode UI (`frontend/`)

**Goal:** Build the public, shareable `/u/:handle/:segment` Verified Tearsheet page and integrate the Prop-Firm Evaluation Sandbox into `/alerts` (`AlertsPage.tsx`) in Erandil's `#0B0E14` institutional dark theme.

### 5C.1 File & Component Structure

- `frontend/src/pages/VerifiedTearsheetPage.tsx` *(NEW)* — Public route `/u/:handle/:segment` (no auth required).
- `frontend/src/components/alerts/PropChallengePanel.tsx` *(NEW)* — Live rule-compliance meters, tier selector, 1-click "Start Prop Challenge" modal, and passed/failed history table.
- `frontend/src/pages/AlertsPage.tsx` *(MODIFY)* — Add `Prop-Firm Sandbox` tab alongside existing Alerts & Discipline Challenges.
- `frontend/src/pages/PortfolioPage.tsx` *(MODIFY)* — Add a compact `"Share Verified Tearsheet"` button in the header (opens handle/visibility toggle + copyable `/u/:handle/:segment` URL).
- `frontend/src/App.tsx` *(MODIFY)* — Register public route `<Route path="/u/:handle/:segment" element={<VerifiedTearsheetPage />} />`.

### 5C.2 Key UX Components

1. **Public Verified Tearsheet (`/u/:handle/:segment`):**
   - **Header:** Trader Handle, Segment Pill (`FNO_IN` / `CRYPTO` / `EQUITY_IN` / `EQUITY_US`), Passed Prop Badges, and a green **`CRYPTOGRAPHICALLY VERIFIED`** pill displaying the truncated `SHA-256` head hash (`0x9f3a...c81e`).
   - **Interactive "Verify Ledger Integrity" Button:** Calls `GET /api/v1/public/tearsheet/:handle/:segment/verify` live and displays `Verified 1,428 ledger entries • 0 tampered records`.
   - **Institutional Metrics Grid:** Equity Curve (TradingView Lightweight Charts), Sharpe, Sortino, Max Drawdown, Profit Factor, Win Rate, and Total Trades.
2. **Prop-Firm Evaluation Panel (`PropChallengePanel.tsx` in `/alerts`):**
   - **4 Live Compliance Progress Bars:**
     - `Daily Loss Buffer` (Green $\rightarrow$ Amber $> 3.5\%$ $\rightarrow$ Red $\ge 5\%$)
     - `Max Drawdown Buffer` (Green $\rightarrow$ Amber $> 7\%$ $\rightarrow$ Red $\ge 10\%$)
     - `Profit Target` (`0%` $\rightarrow$ `8%` Emerald)
     - `Trading Days` (`3 / 5 Days`)
   - **1-Click Enrollment Cards:** Pre-configured tiers (`₹25L NFO Intraday`, `$100K US Equity`, `$50K Crypto Perps`) wired to `POST /api/v1/prop/challenges/start`.

### 5C.3 Verification Tests (5C)

- `VerifiedTearsheetPage.test.tsx`: Mock `/api/v1/public/tearsheet/quant_dev/CRYPTO` and `/verify` $\rightarrow$ assert equity curve, Sharpe, and `Verified` SHA-256 badge render without requiring a JWT token.
- `PropChallengePanel.test.tsx`: Render an `ACTIVE` challenge at `4.2%` daily loss $\rightarrow$ assert the Daily Loss meter switches to Amber warning state and displays remaining loss buffer.

## Definition of Done (Step 5 Sign-Off)

- [ ] `ledger_entries` are SHA-256 hash-chained on write; `verify_user_segment_chain` detects single-cent tampering deterministically.
- [ ] `GET /api/v1/public/tearsheet/:handle/:segment` serves zero-PII verified tearsheets respecting `public_profiles.visible_segments`.
- [ ] `prop_challenges` enforces 5% Daily Loss, 10% Total Drawdown, 8% Profit Target, and 5 Min Trading Days, locking `rms_kill_switch_state` automatically on `FAILED`.
- [ ] `/u/:handle/:segment` public page and `/alerts` Prop-Firm Sandbox tab build cleanly and pass all unit/integration tests.
