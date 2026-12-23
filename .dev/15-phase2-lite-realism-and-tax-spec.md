# Erandil Phase 2 Lite: Execution Realism, Risk-Free Sharpe & Tax-Drag Estimator

> Status: Approved scope (aligned with repo schema through `0019_dynamic_currencies.sql`)
> Next migration number: **`0020_execution_realism_and_tax_profile.sql`** (since `0019` is already `0019_dynamic_currencies.sql`).

## Scope — Build Now
1. **Risk-Free Rate Benchmarked Sharpe & Sortino** (`erandil-analytics/src/risk_free.rs` + `quant-summary` `risk_free_context`).
2. **Strict L2 Book-Walk Slippage & Partial Fills** (`erandil-engine/src/matching/book_walk.rs`, `fills` telemetry columns, `trading_accounts.fill_mode`, `POST /api/v1/orders/preview` `execution_preview`, `PATCH /api/v1/accounts/:id/fill-mode`).
3. **Lightweight Jurisdiction Tax-Drag Estimator** (`erandil-analytics/src/tax_estimator.rs`, `users.tax_jurisdiction` & `users.tax_slab_pct`, `GET /api/v1/analytics/tax-estimate`, read-only post-tax card).

## Explicitly Deferred
- Hedged vs. Unhedged FX Carry Simulation (`central_bank_rates`)
- `/backtest` Baseline Currency Mode
- IRS 30-Day Cross-Account Wash-Sale Lot Accounting
