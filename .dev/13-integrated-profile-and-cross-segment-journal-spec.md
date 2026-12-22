# Erandil Integrated User Profile Dashboard & Cross-Segment Journal Specification

> Status: Phase 1 Implementation (aligned with repo schema through `0016_daily_journal_sessions_and_tz.sql`)
> Source: Formalized architecture review (cross-segment `EQUITY` + `FNO` + `CRYPTO` integrated journal & `/profile` control plane)

## 1. Feasibility & Core Design Rules

- **Verdict:** Highly feasible inside a dedicated **`/profile`** route while keeping `/`, `/scalper`, `/markets`, `/options`, `/replay`, `/screener`, `/backtest`, `/orders`, `/journal`, and `/portfolio` strictly segment-scoped (`EQUITY` | `FNO` | `CRYPTO`).
- **Multi-Currency Truth (`INR` / `USD` / `USDT`):**
  - Never naively sum raw currencies.
  - Default cross-segment metrics are **scale-invariant**: `Return %`, **R-Multiple**, Win Rate %, Profit Factor, Execution Rating (`1–5★`), `4×/10` Scorecard, Discipline Streak, Review Coverage %.
  - Optional display-only indicative FX toggle (`reporting_currency`: `INR` | `USD`) converts on read using a cached `USD/INR` rate (`USDT ≈ USD`) with an explicit `~Est. @ rate` label — never stored in DB.
- **Multi-Timezone `session_date` Bucketing:**
  - Integrated calendar uses one unified display timezone (`timezone_override` if `MANUAL_OVERRIDE`, otherwise `Asia/Kolkata` / browser TZ when `AUTO_BY_SEGMENT`), explicitly badged.
  - Quantitative trades re-bucket cleanly from UTC `TIMESTAMPTZ`.
  - Qualitative `daily_journal_sessions` rows stay canonical per `(account_id, segment, session_date)` and render as stacked per-segment cards (no split-brain 5th row in Phase 1).
- **Header Profile Icon (`AppShell.tsx`):**
  - Rightmost corner of `48px` top bar after `● Equity ⌄` with a subtle `1px` vertical divider.
  - `30×30px` rounded-square monogram trigger (`#171C28`, `1px #1E2433`, `#089981` 2FA/auth dot or `#F59E0B` guest/unverified dot).
  - `264px` popover menu with Identity header, 3-currency snapshot strip, `/profile` tab links, `/settings` links, Developer Portal link, and Sign Out (or Guest CTA).

## 2. Schema Addition (`migrations/0017_profile_reporting_currency.sql`)

```sql
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS reporting_currency VARCHAR(8) NOT NULL DEFAULT 'INR'
  CHECK (reporting_currency IN ('INR', 'USD'));
```

## 3. Rust API Endpoints (`crates/erandil-api/src/modules/profile/`)

1. `GET /api/v1/profile/overview?mode=LIVE_PAPER|REPLAY_SANDBOX&range=7D|30D|90D|ALL&reporting_currency=INR|USD`
2. `GET /api/v1/journal/integrated/calendar?mode=LIVE_PAPER|REPLAY_SANDBOX&month=YYYY-MM&tz=<IANA>&segments=EQUITY_IN,EQUITY_US,FNO_IN,CRYPTO`
3. `GET /api/v1/journal/integrated/day/:date?mode=LIVE_PAPER|REPLAY_SANDBOX&tz=<IANA>&segments=...`
4. Reuse existing `GET /api/v1/journal/trades/:trade_id/timeline`, `PUT /api/v1/journal/day/:date`, and `GET/PATCH /api/v1/settings/preferences` (extended with `reporting_currency`).

## 4. Phased Rollout

- **Phase 1 (MVP):** Migration `0017`, preferences `reporting_currency`, 3 read-only profile/integrated-journal endpoints, `AppShell.tsx` profile trigger + popover, `/profile` route with `Overview`, `Integrated Journal`, `Discipline & Challenges` (reusing existing challenge & coaching report endpoints), `Verified Tearsheets` (reusing `public_profiles` endpoints), and `Accounts & Capital`.
- **Phase 2 (Follow-up):** Tilt Spillover detector analytics, `WEEKLY_INTEGRATED` AI coaching digest, and optional `segment = 'ALL'` cross-segment meta-reflection note.
