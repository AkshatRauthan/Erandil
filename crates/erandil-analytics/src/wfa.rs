use chrono::{DateTime, Utc};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum OptimizationObjective {
    Sharpe,
    Sortino,
    Calmar,
    ProfitFactor,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParamAxis {
    pub name: String,
    pub values: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WfaConfig {
    pub anchored: bool,
    pub is_window_bars: usize,
    pub oos_window_bars: usize,
    pub objective: OptimizationObjective,
    pub param_axes: Vec<ParamAxis>,
    pub max_grid_combinations: usize,
}

impl Default for WfaConfig {
    fn default() -> Self {
        Self {
            anchored: false,
            is_window_bars: 200,
            oos_window_bars: 60,
            objective: OptimizationObjective::Sharpe,
            param_axes: Vec::new(),
            max_grid_combinations: 400,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BarPoint {
    pub time: DateTime<Utc>,
    pub close: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SimMetrics {
    pub sharpe: f64,
    pub sortino: f64,
    pub annualized_return_pct: f64,
    pub net_return_pct: f64,
    pub max_drawdown_pct: f64,
    pub profit_factor: f64,
    pub total_trades: usize,
    pub equity_curve: Vec<(DateTime<Utc>, f64)>,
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
    pub walk_forward_efficiency: f64,
    pub oos_sharpe: f64,
    pub oos_max_drawdown_pct: f64,
    pub verdict: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HeatmapCell {
    pub x_val: f64,
    pub y_val: f64,
    pub sharpe: f64,
    pub net_return_pct: f64,
    pub max_drawdown_pct: f64,
    pub total_trades: usize,
    pub plateau_score: f64,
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

fn sanitize(v: f64) -> f64 {
    if v.is_finite() { v } else { 0.0 }
}

/// Evaluates an EMA crossover strategy over `bars` with zero lookahead.
/// Only trades/records equity starting at `eval_start_idx`.
pub fn evaluate_ema_cross(
    bars: &[BarPoint],
    eval_start_idx: usize,
    fast_period: usize,
    slow_period: usize,
    initial_capital: f64,
) -> SimMetrics {
    if bars.is_empty() || eval_start_idx >= bars.len() || fast_period == 0 || slow_period <= fast_period {
        return SimMetrics {
            sharpe: 0.0,
            sortino: 0.0,
            annualized_return_pct: 0.0,
            net_return_pct: 0.0,
            max_drawdown_pct: 0.0,
            profit_factor: 0.0,
            total_trades: 0,
            equity_curve: Vec::new(),
        };
    }

    let k_fast = 2.0 / (fast_period as f64 + 1.0);
    let k_slow = 2.0 / (slow_period as f64 + 1.0);
    let mut ema_fast = bars[0].close;
    let mut ema_slow = bars[0].close;
    let mut prev_fast = ema_fast;
    let mut prev_slow = ema_slow;

    let mut equity = initial_capital;
    let mut pos_units = 0.0;
    let mut entry_px = 0.0;
    let mut peak = initial_capital;
    let mut max_dd = 0.0;
    let mut gross_win = 0.0;
    let mut gross_loss = 0.0;
    let mut trades = 0usize;
    let mut curve = Vec::with_capacity(bars.len() - eval_start_idx);
    let mut returns = Vec::with_capacity(bars.len() - eval_start_idx);
    let mut prev_eq = initial_capital;

    for (i, bar) in bars.iter().enumerate() {
        if i > 0 {
            ema_fast = bar.close * k_fast + ema_fast * (1.0 - k_fast);
            ema_slow = bar.close * k_slow + ema_slow * (1.0 - k_slow);
        }

        if i >= eval_start_idx {
            let cross_up = prev_fast <= prev_slow && ema_fast > ema_slow;
            let cross_dn = prev_fast >= prev_slow && ema_fast < ema_slow;

            if cross_up && pos_units == 0.0 && bar.close > 0.0 {
                pos_units = (equity * 0.95) / bar.close;
                entry_px = bar.close;
                trades += 1;
            } else if cross_dn && pos_units > 0.0 {
                let pnl = pos_units * (bar.close - entry_px);
                equity += pnl;
                if pnl >= 0.0 {
                    gross_win += pnl;
                } else {
                    gross_loss += pnl.abs();
                }
                pos_units = 0.0;
                trades += 1;
            }

            let mtm_eq = if pos_units > 0.0 {
                equity + pos_units * (bar.close - entry_px)
            } else {
                equity
            };
            if mtm_eq > peak {
                peak = mtm_eq;
            }
            if peak > 0.0 {
                let dd = ((peak - mtm_eq) / peak) * 100.0;
                if dd > max_dd {
                    max_dd = dd;
                }
            }
            if prev_eq > 0.0 {
                returns.push((mtm_eq - prev_eq) / prev_eq);
            }
            prev_eq = mtm_eq;
            curve.push((bar.time, sanitize(mtm_eq)));
        }

        prev_fast = ema_fast;
        prev_slow = ema_slow;
    }

    let final_eq = curve.last().map(|x| x.1).unwrap_or(initial_capital);
    let net_ret_pct = if initial_capital > 0.0 {
        ((final_eq - initial_capital) / initial_capital) * 100.0
    } else {
        0.0
    };
    let n_bars = curve.len().max(1) as f64;
    let ann_ret_pct = net_ret_pct * (252.0 / n_bars.max(1.0));
    let sharpe = compute_sharpe(&returns);
    let sortino = compute_sortino(&returns);
    let pf = if gross_loss > 0.0 {
        gross_win / gross_loss
    } else if gross_win > 0.0 {
        5.0
    } else {
        0.0
    };

    SimMetrics {
        sharpe: sanitize(sharpe),
        sortino: sanitize(sortino),
        annualized_return_pct: sanitize(ann_ret_pct),
        net_return_pct: sanitize(net_ret_pct),
        max_drawdown_pct: sanitize(max_dd),
        profit_factor: sanitize(pf),
        total_trades: trades,
        equity_curve: curve,
    }
}

fn compute_sharpe(returns: &[f64]) -> f64 {
    if returns.len() < 2 {
        return 0.0;
    }
    let n = returns.len() as f64;
    let mean = returns.iter().sum::<f64>() / n;
    let var = returns.iter().map(|r| (r - mean) * (r - mean)).sum::<f64>() / (n - 1.0);
    let std = var.sqrt();
    if std <= 1e-12 {
        return 0.0;
    }
    sanitize((mean / std) * (252.0_f64).sqrt())
}

fn compute_sortino(returns: &[f64]) -> f64 {
    if returns.len() < 2 {
        return 0.0;
    }
    let n = returns.len() as f64;
    let mean = returns.iter().sum::<f64>() / n;
    let down_var = returns
        .iter()
        .map(|r| if *r < 0.0 { r * r } else { 0.0 })
        .sum::<f64>()
        / n;
    let down_std = down_var.sqrt();
    if down_std <= 1e-12 {
        return if mean > 0.0 { 3.0 } else { 0.0 };
    }
    sanitize((mean / down_std) * (252.0_f64).sqrt())
}

fn objective_score(m: &SimMetrics, obj: OptimizationObjective) -> f64 {
    match obj {
        OptimizationObjective::Sharpe => m.sharpe,
        OptimizationObjective::Sortino => m.sortino,
        OptimizationObjective::Calmar => {
            if m.max_drawdown_pct > 0.0 {
                m.annualized_return_pct / m.max_drawdown_pct
            } else {
                m.annualized_return_pct
            }
        }
        OptimizationObjective::ProfitFactor => m.profit_factor,
    }
}

pub fn compute_wfe_and_verdict(is_ann: f64, oos_ann: f64, oos_sharpe: f64) -> (f64, String) {
    if !is_ann.is_finite() || is_ann <= 0.0 {
        return (0.0, "OVERFIT_RISK".to_string());
    }
    let wfe = sanitize((oos_ann / is_ann).max(0.0));
    let verdict = if wfe >= 0.60 && oos_sharpe > 0.5 {
        "ROBUST"
    } else if wfe >= 0.30 {
        "MODERATE"
    } else {
        "OVERFIT_RISK"
    };
    (wfe, verdict.to_string())
}

pub fn run_wfa(bars: &[BarPoint], cfg: &WfaConfig) -> Result<WfaReport, String> {
    let total_combos: usize = cfg
        .param_axes
        .iter()
        .map(|a| a.values.len().max(1))
        .product();
    if total_combos > cfg.max_grid_combinations.max(1) {
        return Err(format!(
            "GRID_TOO_LARGE: {total_combos} exceeds max {}",
            cfg.max_grid_combinations
        ));
    }

    let fast_vals = cfg
        .param_axes
        .first()
        .map(|a| a.values.clone())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| vec![5.0, 9.0, 13.0]);
    let slow_vals = cfg
        .param_axes
        .get(1)
        .map(|a| a.values.clone())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| vec![21.0, 34.0, 50.0]);

    let mut pairs = Vec::new();
    for &f in &fast_vals {
        for &s in &slow_vals {
            if (s as usize) > (f as usize) {
                pairs.push((f, s));
            }
        }
    }
    if pairs.is_empty() {
        pairs.push((9.0, 21.0));
    }

    let mut windows = Vec::new();
    let mut stitched_oos_equity = Vec::new();
    let mut stitched_is_equity = Vec::new();
    let mut oos_capital = 100_000.0;
    let mut is_capital = 100_000.0;

    let mut k = 0usize;
    loop {
        let is_start_idx = if cfg.anchored { 0 } else { k * cfg.oos_window_bars };
        let is_end_idx = k * cfg.oos_window_bars + cfg.is_window_bars;
        let oos_end_idx = is_end_idx + cfg.oos_window_bars;
        if oos_end_idx > bars.len() || is_end_idx <= is_start_idx {
            break;
        }

        let is_slice = &bars[is_start_idx..is_end_idx];
        let best = pairs
            .par_iter()
            .map(|&(f, s)| {
                let m = evaluate_ema_cross(is_slice, 0, f as usize, s as usize, is_capital);
                let score = objective_score(&m, cfg.objective);
                (f, s, score, m)
            })
            .max_by(|a, b| a.2.partial_cmp(&b.2).unwrap_or(std::cmp::Ordering::Equal))
            .unwrap();

        let (best_f, best_s, _, is_metrics) = best;
        if let Some(last) = is_metrics.equity_curve.last() {
            is_capital = last.1;
        }
        stitched_is_equity.extend(is_metrics.equity_curve.iter().copied());

        // Prepend warm-up bars from IS tail, score strictly from is_end_idx..oos_end_idx
        let warmup = (best_s as usize).min(is_end_idx - is_start_idx);
        let slice_start = is_end_idx - warmup;
        let oos_slice = &bars[slice_start..oos_end_idx];
        let oos_metrics = evaluate_ema_cross(
            oos_slice,
            warmup,
            best_f as usize,
            best_s as usize,
            oos_capital,
        );
        if let Some(last) = oos_metrics.equity_curve.last() {
            oos_capital = last.1;
        }
        stitched_oos_equity.extend(oos_metrics.equity_curve.iter().copied());

        let mut best_params = BTreeMap::new();
        best_params.insert("fast_ema".to_string(), best_f);
        best_params.insert("slow_ema".to_string(), best_s);

        windows.push(WfaWindowResult {
            window_index: k,
            is_start: bars[is_start_idx].time,
            is_end: bars[is_end_idx - 1].time,
            oos_start: bars[is_end_idx].time,
            oos_end: bars[oos_end_idx - 1].time,
            best_params,
            is_annualized_return: is_metrics.annualized_return_pct,
            oos_annualized_return: oos_metrics.annualized_return_pct,
            is_sharpe: is_metrics.sharpe,
            oos_sharpe: oos_metrics.sharpe,
            oos_trades: oos_metrics.total_trades,
        });

        k += 1;
    }

    let avg_is_ann = if windows.is_empty() {
        0.0
    } else {
        windows.iter().map(|w| w.is_annualized_return).sum::<f64>() / windows.len() as f64
    };
    let avg_oos_ann = if windows.is_empty() {
        0.0
    } else {
        windows.iter().map(|w| w.oos_annualized_return).sum::<f64>() / windows.len() as f64
    };
    let avg_oos_sharpe = if windows.is_empty() {
        0.0
    } else {
        windows.iter().map(|w| w.oos_sharpe).sum::<f64>() / windows.len() as f64
    };

    let mut peak = 0.0_f64;
    let mut oos_max_dd = 0.0_f64;
    for &(_, eq) in &stitched_oos_equity {
        if eq > peak {
            peak = eq;
        }
        if peak > 0.0 {
            let dd = ((peak - eq) / peak) * 100.0;
            if dd > oos_max_dd {
                oos_max_dd = dd;
            }
        }
    }

    let (wfe, verdict) = compute_wfe_and_verdict(avg_is_ann, avg_oos_ann, avg_oos_sharpe);
    Ok(WfaReport {
        windows,
        stitched_oos_equity,
        stitched_is_equity,
        walk_forward_efficiency: wfe,
        oos_sharpe: sanitize(avg_oos_sharpe),
        oos_max_drawdown_pct: sanitize(oos_max_dd),
        verdict,
    })
}

/// Computes Moore-neighborhood plateau stability scores and picks the most robust plateau cell.
pub fn score_2d_plateau(
    x_param: &str,
    y_param: &str,
    x_values: &[f64],
    y_values: &[f64],
    grid_metrics: &[Vec<SimMetrics>],
) -> ParamGrid2DResult {
    let rows = y_values.len();
    let cols = x_values.len();
    let mut cells = Vec::with_capacity(rows * cols);
    let mut best_cell: Option<(f64, HeatmapCell)> = None;

    for yi in 0..rows {
        for xi in 0..cols {
            let m = &grid_metrics[yi][xi];
            let mut neighbor_sum = 0.0;
            let mut neighbor_cnt = 0usize;
            for dy in -1i32..=1 {
                for dx in -1i32..=1 {
                    if dx == 0 && dy == 0 {
                        continue;
                    }
                    let nx = xi as i32 + dx;
                    let ny = yi as i32 + dy;
                    if nx >= 0 && nx < cols as i32 && ny >= 0 && ny < rows as i32 {
                        neighbor_sum += grid_metrics[ny as usize][nx as usize].sharpe;
                        neighbor_cnt += 1;
                    }
                }
            }
            let neighbor_mean = if neighbor_cnt > 0 {
                neighbor_sum / neighbor_cnt as f64
            } else {
                m.sharpe
            };
            let plateau_score = (sanitize(m.sharpe.min(neighbor_mean)) * 10_000.0).round() / 10_000.0;
            let cell = HeatmapCell {
                x_val: x_values[xi],
                y_val: y_values[yi],
                sharpe: sanitize(m.sharpe),
                net_return_pct: sanitize(m.net_return_pct),
                max_drawdown_pct: sanitize(m.max_drawdown_pct),
                total_trades: m.total_trades,
                plateau_score,
            };

            if best_cell
                .as_ref()
                .map(|(best_s, best_c)| {
                    (plateau_score, cell.sharpe) > (*best_s, best_c.sharpe)
                })
                .unwrap_or(true)
            {
                best_cell = Some((plateau_score, cell.clone()));
            }
            cells.push(cell);
        }
    }

    ParamGrid2DResult {
        x_param: x_param.to_string(),
        y_param: y_param.to_string(),
        x_values: x_values.to_vec(),
        y_values: y_values.to_vec(),
        cells,
        best_plateau_cell: best_cell.map(|(_, c)| c),
    }
}

pub fn run_param_grid_2d(
    bars: &[BarPoint],
    x_param: &str,
    y_param: &str,
    x_values: &[f64],
    y_values: &[f64],
    max_combos: usize,
) -> Result<ParamGrid2DResult, String> {
    let total = x_values.len() * y_values.len();
    if total > max_combos.max(1) {
        return Err(format!("GRID_TOO_LARGE: {total} > {max_combos}"));
    }

    let grid_metrics: Vec<Vec<SimMetrics>> = y_values
        .par_iter()
        .map(|&yv| {
            x_values
                .iter()
                .map(|&xv| evaluate_ema_cross(bars, 0, xv as usize, yv as usize, 100_000.0))
                .collect()
        })
        .collect();

    Ok(score_2d_plateau(x_param, y_param, x_values, y_values, &grid_metrics))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeDelta;

    fn mk_bars(n: usize) -> Vec<BarPoint> {
        let t0 = Utc::now() - TimeDelta::minutes(n as i64);
        (0..n)
            .map(|i| BarPoint {
                time: t0 + TimeDelta::minutes(i as i64),
                close: 100.0 + (i as f64 * 0.25).sin() * 5.0 + (i as f64 * 0.05),
            })
            .collect()
    }

    #[test]
    fn test_wfa_rolling_zero_lookahead() {
        let bars = mk_bars(400);
        let cfg = WfaConfig {
            anchored: false,
            is_window_bars: 150,
            oos_window_bars: 50,
            objective: OptimizationObjective::Sharpe,
            param_axes: vec![
                ParamAxis { name: "fast_ema".into(), values: vec![5.0, 9.0] },
                ParamAxis { name: "slow_ema".into(), values: vec![21.0, 34.0] },
            ],
            max_grid_combinations: 400,
        };

        let report = run_wfa(&bars, &cfg).expect("WFA should succeed");
        assert!(!report.windows.is_empty());
        for w in &report.windows {
            assert!(w.is_end < w.oos_start, "IS and OOS must be strictly disjoint");
        }
        for pair in report.stitched_oos_equity.windows(2) {
            assert!(pair[0].0 < pair[1].0, "stitched OOS timestamps must be monotonic");
        }
    }

    #[test]
    fn test_wfe_negative_is_no_nan() {
        let (wfe, verdict) = compute_wfe_and_verdict(-12.5, 4.0, 0.8);
        assert_eq!(wfe, 0.0);
        assert_eq!(verdict, "OVERFIT_RISK");
    }

    #[test]
    fn test_2d_heatmap_prefers_plateau_over_spike() {
        let xs = vec![5.0, 8.0, 11.0, 14.0, 17.0];
        let ys = vec![20.0, 25.0, 30.0, 35.0, 40.0];
        let mk_m = |sharpe: f64| SimMetrics {
            sharpe,
            sortino: sharpe,
            annualized_return_pct: sharpe * 10.0,
            net_return_pct: sharpe * 5.0,
            max_drawdown_pct: 5.0,
            profit_factor: 1.5,
            total_trades: 20,
            equity_curve: Vec::new(),
        };

        let mut grid = vec![vec![mk_m(-0.5); 5]; 5];
        // Isolated overfit spike at (0, 0) = 3.5 surrounded by -0.5
        grid[0][0] = mk_m(3.5);
        // Stable plateau around (3, 3)
        for dy in 2..=4 {
            for dx in 2..=4 {
                grid[dy][dx] = mk_m(1.7);
            }
        }
        grid[3][3] = mk_m(1.8);

        let res = score_2d_plateau("fast_ema", "slow_ema", &xs, &ys, &grid);
        let best = res.best_plateau_cell.expect("must pick plateau cell");
        assert_eq!(best.x_val, xs[3]);
        assert_eq!(best.y_val, ys[3]);
        assert!((best.sharpe - 1.8).abs() < 1e-6);
    }
}
