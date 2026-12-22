# Erandil — Day-Wise Session Log, Execution Timeline & Timezone Settings Specification

**Status:** Approved & In Implementation  
**Scope:** `migrations/0016_daily_journal_sessions_and_tz.sql`, `crates/erandil-api/src/modules/journal/`, `frontend/src/pages/JournalPage.tsx`, `frontend/src/components/journal/`, `frontend/src/pages/SettingsPage.tsx`, `frontend/src/pages/PortfolioPage.tsx`

---

## 1. Timezone Architecture (`/settings` → System-Wide)
- Persist `timezone_mode` (`AUTO_BY_SEGMENT` | `MANUAL_OVERRIDE`) and `timezone_override` (IANA string, default `Asia/Kolkata`) on `users`.
- `AUTO_BY_SEGMENT` defaults:
  - `EQUITY` (India NSE/BSE) & `FNO` (NFO) → `Asia/Kolkata`
  - `EQUITY` (US NASDAQ/NYSE) → `America/New_York`
  - `CRYPTO` (BINANCE) → `UTC`
- Frontend resolves `effectiveTz = resolveEffectiveTimezone(segment, equityRegion, tzPref)` and passes `?tz=<IANA>` to journal calendar, day, and attribution endpoints.
- Backend validates `$tz` via `chrono_tz::Tz::from_str` (fallback `UTC`).
- **Dynamic read re-bucketing vs note snapshot:** Quantitative data (fills, FIFO closed trades, intraday PnL curve, hour heatmap) re-buckets dynamically from immutable `TIMESTAMPTZ`. Qualitative notes keep their creation-time `market_tz` snapshot; mismatches surface an amber banner (`Notes logged in IST · Viewing in UTC`).

## 2. Database Schema (`0016_daily_journal_sessions_and_tz.sql`)
- `users`: adds `timezone_mode TEXT`, `timezone_override TEXT`.
- `daily_journal_sessions`:
  - `id UUID PRIMARY KEY`, `user_id`, `account_id`, `segment` (`EQUITY`|`FNO`|`CRYPTO`), `session_date DATE`, `market_tz TEXT`.
  - `pre_market_notes TEXT`, `post_market_notes TEXT`, `rules_for_tomorrow JSONB`, `scores_json JSONB` (4× `/10`).
  - `linked_report_id UUID NULL REFERENCES ai_coaching_reports(report_id) ON DELETE SET NULL`.
  - `version INTEGER NOT NULL DEFAULT 1`, `created_at`, `updated_at`, `UNIQUE (account_id, segment, session_date)`.

## 3. REST API Contracts (`erandil-api`)
- `GET /api/v1/settings/preferences` / `PATCH /api/v1/settings/preferences`
- `GET /api/v1/journal/calendar?account_id=&segment=&month=YYYY-MM&tz=`
- `GET /api/v1/journal/day/:date?account_id=&segment=&tz=`
- `PUT /api/v1/journal/day/:date` (optimistic locking via `expected_version` → `409 VERSION_CONFLICT` with `server_session`)
- `GET /api/v1/journal/trades/:trade_id/timeline?account_id=`
- `GET /api/v1/journal/analytics/attribution` (enhanced with optional `?tz=` for local-TZ `hour_heatmap`)

## 4. Edge Cases Enforced
1. **Overnight / Multi-Day Swings:** Realized PnL belongs strictly to `closed_at` `session_date`; `opened_at` day shows carried-overnight indicator (`is_overnight_open`).
2. **Partial Fills Spanning Midnight (Crypto 24/7):** FIFO assigns exit lots to their respective `closed_at` dates; `ExecutionTimeline` renders midnight date dividers.
3. **No-Trade ("Sit-on-Hands") Days:** Calendar merges trade days and `daily_journal_sessions` (full outer union) so 0-trade days with Pre/Post notes show a hollow `#3B82F6` dot.
4. **Optimistic Concurrency & Date-Scoped Auto-Save:** Flush/cancel pending debounced `PUT` before switching dates; handle `409` with `Load Latest` vs `Overwrite`.
5. **DST-Safe Math:** Never add `86400s`; use `chrono_tz` and `chrono::NaiveDate::succ_opt` / `pred_opt`.
6. **Keyboard Guard:** `Alt+ArrowLeft/Right` ignores events inside `INPUT`, `TEXTAREA`, `SELECT`, or `contentEditable`.

## 5. UI Layout (`1440×900+`)
- **`/journal` 3rd tab (`Daily Session Log`)** (`?mode=daily&date=YYYY-MM-DD`):
  - Left `34%` (`min 440px`): `<DailyCalendarGrid />` (month header, summary strip, 7-col grid with inline PnL & Pre/Post dots) + `<DailyScorecard />` (intraday cumulative PnL area curve + 5 KPIs).
  - Right `66%`: Sticky header (`← Prev | Date + TZ | Next →`, save status pill, AI report link) + `<DailySessionEditor />` (Pre-Market Plan, Day's Trades with expandable `<ExecutionTimeline />`, Post-Market Review + 4× `/10` Scorecard, 3 Rules for Tomorrow).
- **Shared `<ExecutionTimeline />`:** Mounted inside both `DailySessionEditor` and `Trade Forensic Review` inspector.
- **Cross-Link:** `PortfolioPage` `MonteCarloLab` heatmap cell click → `/journal?mode=daily&date=YYYY-MM-DD`.
