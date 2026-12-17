# Erandil — Step 4 (P2): Institutional Quantitative Research Engine

**Scope:** Walk-Forward Analysis (WFA) & Out-of-Sample (OOS) Validation, 2D Parameter Sensitivity Heatmaps, Multi-Asset Portfolio Basket Backtesting with Shared `erandil-rms` Drawdown Guardrails, and the Frontend Research Suite inside `/backtest`.

**Existing Primitives Leveraged:**
- `crates/erandil-api/src/modules/backtest/` (single-run backtest engine & strategy CRUD)
- `crates/erandil-analytics/` (VaR/CVaR, Sharpe, Sortino, and drawdown math)
- `crates/erandil-rms/` (drawdown circuit-breaker semantics)
- `frontend/src/pages/BacktestPage.tsx` (Strategy Builder & Tear Sheet on `#0B0E14` UI)

**Execution Order:** `4A` $\rightarrow$ `4B` $\rightarrow$ `4C`

## Sub-Step 4A: Walk-Forward Analysis (WFA) & 2D Parameter Sensitivity Grid

**Goal:** Protect traders from curve-fitting by replacing single-window optimization with rolling In-Sample (IS) $\rightarrow$ Out-of-Sample (OOS) validation and 2D parameter plateau heatmaps, executed in parallel via `rayon`.

### 4A.1 File & Module Structure

- `crates/erandil-analytics/src/wfa.rs` *(NEW)* — Rolling/Anchored WFA splitter, parallel grid optimizer, Walk-Forward Efficiency (WFE), and 2D Plateau Stability calculator.
- `crates/erandil-analytics/src/lib.rs` *(MODIFY)* — Export `pub mod wfa;`.
- `crates/erandil-api/src/modules/backtest/wfa_routes.rs` *(NEW)* — `POST /api/v1/backtest/wfa` and `POST /api/v1/backtest/heatmap-2d`.
- `crates/erandil-api/src/modules/backtest/mod.rs` *(MODIFY)* — Mount new WFA & Heatmap routes.

### 4A.2 Core Rust Signatures

```rust
// crates/erandil-analytics/src/wfa.rs
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub enum OptimizationObjective {
    Sharpe,
    Sortino,
    Calmar,
    ProfitFactor,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParamAxis {
    pub name: String,          // e.g., "fast_ema"
    pub values: Vec<f64>,      // e.g., [5.0, 8.0, 13.0, 21.0]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WfaConfig {
    pub anchored: bool,        // false = rolling window; true = expanding IS window
    pub is_window_bars: usize, // e.g., 1200 bars
    pub oos_window_bars: usize,// e.g., 400 bars
    pub objective: OptimizationObjective,
    pub param_axes: Vec<ParamAxis>,
    pub max_grid_combinations: usize, // Hard guardrail default: 400
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WfaWindowResult {
    pub window_index: usize,
    pub is_start: DateTime<Utc>,
    pub is_end: DateTime<Utc>,
    pub oos_start: DateTime<Utc>,
    pub oos_end: DateTime<Utc>,
    pub best_params: BTreeMap<String, f64>,
    pub is_annualized_return: f64,
    pub oos_annualized_return: f64,
    pub is_sharpe: f64,
    pub oos_sharpe: f64,
    pub oos_trades: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WfaReport {
    pub windows: Vec<WfaWindowResult>,
    pub stitched_oos_equity: Vec<(DateTime<Utc>, f64)>,
    pub stitched_is_equity: Vec<(DateTime<Utc>, f64)>,
    pub walk_forward_efficiency: f64, // WFE
    pub oos_sharpe: f64,
    pub oos_max_drawdown_pct: f64,
    pub verdict: String,              // "ROBUST" | "MODERATE" | "OVERFIT_RISK"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HeatmapCell {
    pub x_val: f64,
    pub y_val: f64,
    pub sharpe: f64,
    pub net_return_pct: f64,
    pub max_drawdown_pct: f64,
    pub total_trades: usize,
    pub plateau_score: f64,           // Cell Sharpe / Mean(8 Moore neighbors)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParamGrid2DResult {
    pub x_param: String,
    pub y_param: String,
    pub x_values: Vec<f64>,
    pub y_values: Vec<f64>,
    pub cells: Vec<HeatmapCell>,
    pub best_plateau_cell: Option<HeatmapCell>,
}
```

### 4A.3 Quantitative Math, Parallelism & Edge Cases

1. **Strict Zero-Lookahead Slicing:**
   - For window $k$ (rolling), $\text{IS}_k = [k \cdot L_{\text{OOS}}, \; k \cdot L_{\text{OOS}} + L_{\text{IS}})$ and $\text{OOS}_k = [k \cdot L_{\text{OOS}} + L_{\text{IS}}, \; (k+1) \cdot L_{\text{OOS}} + L_{\text{IS}})$.
   - Parameters selected on $\text{IS}_k$ are frozen and evaluated on $\text{OOS}_k$ (with indicator warm-up bars prepended from the tail of $\text{IS}_k$, while **never** scoring trades before $\text{oos\_start}$).
2. **Walk-Forward Efficiency (WFE):**

$$\text{WFE} = \frac{R_{\text{OOS, ann}}}{R_{\text{IS, ann}}}$$

   - **Edge Case ($R_{\text{IS, ann}} \le 0$):** Return `WFE = 0.0` and `verdict = "OVERFIT_RISK"` (never `NaN` or `Infinity`).
   - **Verdict Thresholds:** `ROBUST` ($\text{WFE} \ge 0.60$ and $\text{OOS Sharpe} > 0.5$), `MODERATE` ($0.30 \le \text{WFE} < 0.60$), `OVERFIT_RISK` ($\text{WFE} < 0.30$).
3. **2D Plateau Stability Score:**
   - For each grid cell $(i, j)$, compute the mean Sharpe $\bar{S}_{\text{neighbors}}$ of its valid 8 Moore neighbors.
   - A fragile overfit spike has high $S_{i,j}$ but low $\bar{S}_{\text{neighbors}}$. Highlight `best_plateau_cell` by maximizing $\min(S_{i,j}, \bar{S}_{\text{neighbors}})$ rather than raw peak Sharpe.
4. **Compute Guardrail:** Use `rayon::prelude::*` (`par_iter()`) to evaluate grid cells across CPU cores, and reject requests where $\prod \vert{}\text{axis}_i\vert{} > 400$ with `400 Bad Request` (`GRID_TOO_LARGE`).

### 4A.4 Verification Tests (4A)

- `test_wfa_rolling_zero_lookahead`: Verify $\text{IS}_k$ and $\text{OOS}_k$ timestamps are strictly disjoint and `stitched_oos_equity` is monotonically ordered.
- `test_wfe_negative_is_no_nan`: Mock a window with negative IS return $\rightarrow$ assert `walk_forward_efficiency == 0.0` and valid JSON serialization.
- `test_2d_heatmap_prefers_plateau_over_spike`: Construct a $5 \times 5$ Sharpe grid with a single isolated spike (`3.5` surrounded by `-0.5`) and a stable plateau (`1.8` surrounded by `1.7`) $\rightarrow$ assert `best_plateau_cell` selects the plateau.

## Sub-Step 4B: Multi-Asset Portfolio Backtester

**Goal:** Simulate a basket of strategies running concurrently across a segment, sharing a single capital pool and a hard `erandil-rms` portfolio drawdown limit, and output inter-strategy correlations and portfolio-level VaR/CVaR.

### 4B.1 File & Module Structure

- `crates/erandil-analytics/src/portfolio_backtest.rs` *(NEW)* — Synchronized multi-leg timeline simulator, shared capital allocator, RMS drawdown circuit breaker, Pearson correlation matrix, and portfolio VaR/CVaR.
- `crates/erandil-api/src/modules/backtest/portfolio_routes.rs` *(NEW)* — `POST /api/v1/backtest/portfolio`.

### 4B.2 Core Rust Signatures

```rust
// crates/erandil-analytics/src/portfolio_backtest.rs
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortfolioStrategyLeg {
    pub leg_id: String,
    pub strategy_name: String,
    pub symbol: String,
    pub weight_pct: f64,                   // e.g., 0.40 (40% of shared capital)
    pub params: BTreeMap<String, f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortfolioBacktestRequest {
    pub segment: String,                   // Strictly isolated: EQUITY_IN | EQUITY_US | FNO_IN | CRYPTO
    pub initial_capital: f64,
    pub max_portfolio_drawdown_pct: f64,   // Hard erandil-rms halt threshold (e.g., 0.10 = 10%)
    pub legs: Vec<PortfolioStrategyLeg>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RmsHaltEvent {
    pub timestamp: DateTime<Utc>,
    pub drawdown_pct: f64,
    pub equity_at_halt: f64,
    pub reason: String,                    // "PORTFOLIO_MAX_DRAWDOWN_BREACHED"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortfolioBacktestResult {
    pub combined_equity_curve: Vec<(DateTime<Utc>, f64)>,
    pub capital_utilization_pct: Vec<(DateTime<Utc>, f64)>,
    pub per_leg_equity: BTreeMap<String, Vec<(DateTime<Utc>, f64)>>,
    pub leg_ids: Vec<String>,
    pub correlation_matrix: Vec<Vec<f64>>, // N x N Pearson correlation of leg returns
    pub portfolio_sharpe: f64,
    pub portfolio_max_drawdown_pct: f64,
    pub portfolio_var_95_pct: f64,
    pub portfolio_cvar_95_pct: f64,
    pub diversification_ratio: f64,        // Weighted avg leg vol / Combined portfolio vol
    pub rms_halt_event: Option<RmsHaltEvent>,
}
```

### 4B.3 Mechanics & Edge Cases

1. **Timeline Alignment:** Merge all leg bar timestamps into a sorted union timeline $T$. For any leg missing a bar at $t \in T$, forward-fill its last known mark price for MTM equity calculation without firing strategy signals on synthetic bars.
2. **Shared Capital Pool & Weight Validation:**
   - Reject requests where $\sum \text{weight\_pct} > 1.0$ (unless segment is `FNO_IN` or `CRYPTO` with explicit leverage $\le 3.0\times$).
   - Track `capital_utilization_pct(t) = \frac{\sum |\text{open_notional}_i(t)|}{\text{total_equity}(t)}$.
3. **Hard `erandil-rms` Drawdown Circuit Breaker:**
   - At every timestamp $t$, compute running peak equity $E_{\text{peak}}$ and drawdown $DD(t) = \frac{E_{\text{peak}} - E(t)}{E_{\text{peak}}}$.
   - If $DD(t) \ge \text{max\_portfolio\_drawdown\_pct}$, immediately flatten all open legs at bar close (applying `ExecutionModel` slippage + segment fees), record `RmsHaltEvent`, and block all subsequent entries for the remainder of the backtest.
4. **Inter-Strategy Correlation & Portfolio Risk:**
   - Compute $N \times N$ Pearson correlation matrix on aligned period returns $r_{i,t}$:

$$\rho_{ij} = \frac{\text{Cov}(r_i, r_j)}{\sigma_i \sigma_j}$$

   - Compute Historical 95% VaR and CVaR (Expected Shortfall) on combined portfolio returns.

### 4B.4 Verification Tests (4B)

- `test_portfolio_rms_drawdown_halts_all_legs`: Configure `max_portfolio_drawdown_pct = 0.05` with a synthetic losing leg $\rightarrow$ assert `rms_halt_event.is_some()` and combined equity stays flat after `rms_halt_event.timestamp`.
- `test_correlation_matrix_symmetry_and_bounds`: Run 3 legs (two identical, one inverted) $\rightarrow$ assert diagonal is `1.0`, identical pair is $\approx +1.0$, inverted pair is $\approx -1.0$, and matrix is symmetric.
- `test_diversification_ratio_gt_one`: Combine two uncorrelated profitable legs $\rightarrow$ assert `diversification_ratio > 1.0` and combined `portfolio_var_95_pct` is lower than the weighted sum of individual VaRs.

## Sub-Step 4C: Frontend Research Suite (`BacktestPage.tsx`)

**Goal:** Upgrade `/backtest` (`#0B0E14` institutional dark UI) with two dedicated quantitative research tabs—`Walk-Forward & Heatmap` and `Portfolio Basket`—seamlessly wired to the existing Strategy Builder.

### 4C.1 File & Component Structure

- `frontend/src/components/backtest/WalkForwardTab.tsx` *(NEW)* — WFA configuration controls, WFE verdict badge, stitched IS vs. OOS Lightweight Charts equity curve, and window-by-window breakdown table.
- `frontend/src/components/backtest/SharpeHeatmap2D.tsx` *(NEW)* — Interactive 2D parameter grid colored on a diverging institutional scale (`Red` $< 0 \rightarrow$ `Slate` $0 \rightarrow$ `Emerald` $> 2.0$), highlighting the best stable plateau cell.
- `frontend/src/components/backtest/PortfolioBasketTab.tsx` *(NEW)* — Multi-strategy leg builder, weight allocation bar, shared RMS drawdown cap input, combined equity + capital utilization chart, and $N \times N$ correlation matrix.
- `frontend/src/pages/BacktestPage.tsx` *(MODIFY)* — Add top-level tab switcher: `Single Backtest` | `Walk-Forward & Heatmap` | `Portfolio Basket`.

### 4C.2 Key UX Interactions

1. **Click-to-Apply Plateau Parameters:** Clicking any cell in `SharpeHeatmap2D.tsx` opens a quick popover showing `{ Sharpe, Net Return, Max DD, Trades, Plateau Score }` with a **"Load into Strategy Builder"** button that populates the parameters and switches back to `Single Backtest` or `Deploy Live`.
2. **WFE Verdict Pill:** Prominent badge at the top of `WalkForwardTab.tsx`:
   - `WFE 0.74 • ROBUST` (Emerald)
   - `WFE 0.42 • MODERATE` (Amber)
   - `WFE 0.18 • OVERFIT RISK` (Rose)
3. **Portfolio Correlation Matrix:** Color-coded $N \times N$ grid in `PortfolioBasketTab.tsx` flagging high-correlation pairs ($\rho > 0.70$) in amber so traders can spot redundant strategies before deploying capital.

### 4C.3 Verification Tests (4C)

- `SharpeHeatmap2D.test.tsx`: Render a $3 \times 3$ grid, click the plateau cell $\rightarrow$ assert `onSelectParams` fires with exact `{ x_param, y_param }` values.
- `PortfolioBasketTab.test.tsx`: Add 2 legs with weights `60%` and `50%` on `EQUITY_IN` $\rightarrow$ assert validation blocks submission until total weight $\le 100\%$.

## Definition of Done (Step 4 Sign-Off)

- [ ] `erandil-analytics::wfa` executes rolling/anchored Walk-Forward Analysis and 2D Parameter Sensitivity Grids in parallel via `rayon` with zero look-ahead bias.
- [ ] `POST /api/v1/backtest/wfa` and `POST /api/v1/backtest/heatmap-2d` return deterministic WFE, stitched OOS equity, and plateau-scored heatmap cells.
- [ ] `erandil-analytics::portfolio_backtest` simulates multi-strategy baskets with shared capital, hard `erandil-rms` drawdown halts, $N \times N$ correlation matrix, and portfolio VaR/CVaR.
- [ ] `/backtest` renders `Walk-Forward & Heatmap` and `Portfolio Basket` tabs cleanly in `#0B0E14` dark mode with interactive click-to-load parameters and correlation heatmaps.
