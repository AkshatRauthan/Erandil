# Erandil FX Return Attribution & Dynamic Baseline Currency Specification

> Status: Ready for Phase 1 Implementation (aligned with repo schema through `0017_profile_reporting_currency.sql`)
> Replaces hardcoded `INDICATIVE_USD_INR = 84.50` in `crates/erandil-api/src/modules/profile/shared.rs`.

## 1. Exact Math & Return Decomposition

Direct quote into user's Baseline (Home) Currency:
`FX_t = units of C_home per 1 unit of C_quote` (e.g. `USD/INR = 92.84`).

Multiplicative decomposition:
- `R_asset = (V_1 - V_0) / V_0`
- `R_FX = (FX_1 - FX_0) / FX_0`
- `R_home = (1 + R_asset)(1 + R_FX) - 1 = R_asset + R_FX + (R_asset * R_FX)`

Exact monetary PnL waterfall:
- `Asset PnL (at Entry FX) = (V_1 - V_0) * FX_0`
- `Principal FX Translation = V_0 * (FX_1 - FX_0)`
- `Cross-Term (FX on PnL) = (V_1 - V_0) * (FX_1 - FX_0)`
- `Total Home PnL = V_1 * FX_1 - V_0 * FX_0`

Edge cases:
1. **Leveraged Perps / Shorts:** Principal FX applies strictly to **posted margin / account equity**, not notional exposure.
2. **Idle Foreign Cash Drag:** Tracked separately (`Cash_foreign * (FX_now - FX_period_start)`).
3. **USDT Peg Basis vs Fiat USD:** `FX_{USDT->Home} = FX_{USDT->USD} * FX_{USD->Home}` with toggle (`LIVE_PEG` vs `PARITY`).

## 2. Baseline Currencies & UX Boundaries

Supported 7 currencies (USD-pivoted): `INR`, `USD`, `EUR`, `GBP`, `AED`, `SGD`, `JPY`.

- **Execution (`/` Terminal, `/scalper`, `/options`, `/orders`, ledger, margin):** Strictly native trading currency (`INR` / `USD` / `USDT`).
- **Header `Avail` pill:** Native currency + hover tooltip showing approximate baseline equivalent.
- **`/profile` & `/portfolio`:** Default to Baseline Currency lens with `Normalized %/R` | `Baseline` | `Native Split` toggle, FX Waterfall card, Net FX Exposure strip, and Dual Equity Curve (`Native` vs `Home`).
- **`/journal`:** Compact collapsible FX Attribution strip for cross-currency trades (`Entry FX`, `Exit FX`, `Asset %`, `FX %`, `Net Home %`).
- **`/settings`:** Single source of truth for `reporting_currency` (7 currencies), `fx_usdt_mode` (`LIVE_PEG` | `PARITY`), and `fx_hedge_mode` (`UNHEDGED` | `HEDGED_SIM`).

## 3. FX Data Stack & Schema (`migrations/0018_fx_rates_and_attribution.sql`)

- **Historical Backfill & EOD Anchor:** Frankfurter v2 API (`https://api.frankfurter.dev/v2/rates?base=USD&quotes=INR,EUR,GBP,AED,SGD,JPY`), free / no key.
- **Live Intraday Fiat FX:** Yahoo Finance (`INR=X`, `EUR=X`, `GBP=X`, `AED=X`, `SGD=X`, `JPY=X`) polled every 2 min -> Redis `fx:usd_pivot` + `fx:usd_pivot:last_good` + TimescaleDB.
- **24/7 Stablecoin Basis (`USDT/USD`):** Public Binance/Coinbase/Kraken ticker polled every 30s.
- **Weekend Carry:** Fiat FX carries forward Friday `22:00 UTC` close with `WEEKEND_CARRY` status badge; `USDT/USD` stays live 24/7.
- **Immutable Fill Anchor:** Stamp `fills.quote_currency` and `fills.fx_quote_to_usd` from Redis at fill time; compute historical baseline cross-rates via ASOF lookup against `fx_rates_history`.

## 4. Prioritized Next Real-World Dynamics (After FX)

1. **Strict L2 Book-Walk Slippage & Partial Fills** (Very High Value / Medium Effort)
2. **Jurisdiction-Aware Tax Drag & Tax-Lot Estimator** — India 30% VDA + 1% TDS, STCG/LTCG, US Wash-Sale (Very High Value / Low-Med Effort)
3. **Corporate Actions Engine** — Splits, bonuses, dividends (High Value / Low-Med Effort)
4. **Risk-Free Rate Benchmarked Sharpe** — `INR: 6.5%`, `USD: 4.5%`, `EUR: 2.5%` (High Value / Low Effort)
5. **Settlement Cycles (`T+1`) & Collateral Haircuts** (Med-High Value / Medium Effort)
6. **Overnight Gap-Through-SL & Circuit-Breaker Freezes** (High Value / Medium Effort)
7. **Short Borrow Fees & MTF Financing** (Medium Value / Low-Med Effort)

## 5. Phased Rollout

- **Phase 1 (MVP):** Migration `0018`, Frankfurter v2 backfill + Yahoo fiat + `USDT/USD` poller in `erandil-feed`, replace hardcoded `84.50` in `profile/`, `GET /api/v1/analytics/fx-attribution`, 7-currency + `fx_usdt_mode` in `/settings`, FX Waterfall + Net Exposure strip in `/profile` & `/portfolio`, FX strip in `/journal`.
- **Phase 2:** Hedged vs Unhedged carry-cost simulation, `/backtest` Baseline Currency mode, Risk-Free Rate Sharpe, Tax-Drag estimator, Strict L2 fill realism.
