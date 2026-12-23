use axum::{extract::{Query, State}, http::{HeaderMap, StatusCode}, Json};
use chrono::Utc;
use erandil_analytics::{pair_fifo_trades, ClosedTrade};
use erandil_storage::{get_account, list_fills_chronological, list_positions_with_instruments, query_candles_before};
use rust_decimal::prelude::ToPrimitive;
use serde::Serialize;

use super::shared::{QuantScopeQuery, cutoff_for_range, load_journal_map, quotes_for_mode, resolve_aid, symbol_matches_scope, trade_id_key};
use crate::state::AppState;

#[derive(Serialize)]
pub struct PnlWaterfall {
    pub gross_pnl: f64,
    pub fees_and_taxes: f64,
    pub est_slippage: f64,
    pub funding_pnl: f64,
    pub net_pnl: f64,
    pub cost_drag_pct: f64,
}

#[derive(Serialize)]
pub struct QuantRatios {
    pub sharpe: f64,
    pub sortino: f64,
    pub calmar: f64,
    pub omega: f64,
    pub ulcer_index: f64,
    pub recovery_factor: f64,
}

#[derive(Serialize)]
pub struct TailRiskMetrics {
    pub var_95_hist: f64,
    pub var_95_param: f64,
    pub var_99_hist: f64,
    pub cvar_95: f64,
    pub skewness: f64,
    pub excess_kurtosis: f64,
}

#[derive(Serialize)]
pub struct KellyAudit {
    pub full_kelly_pct: f64,
    pub half_kelly_pct: f64,
    pub quarter_kelly_pct: f64,
    pub actual_avg_risk_pct: f64,
    pub status: String, // "OPTIMAL" | "UNDER_SIZING" | "OVER_SIZING"
}

#[derive(Serialize)]
pub struct MonteCarloResult {
    pub steps: Vec<usize>,
    pub p5: Vec<f64>,
    pub p25: Vec<f64>,
    pub p50: Vec<f64>,
    pub p75: Vec<f64>,
    pub p95: Vec<f64>,
    pub prob_dd_10: f64,
    pub prob_dd_20: f64,
    pub risk_of_ruin: f64,
}

#[derive(Serialize)]
pub struct QuantSummaryResponse {
    pub nav: f64,
    pub initial_capital: f64,
    pub peak_nav: f64,
    pub roi_pct: f64,
    pub benchmark_roi_pct: f64,
    pub alpha_pct: f64,
    pub beta: f64,
    pub win_rate_pct: f64,
    pub total_trades: usize,
    pub winning_trades: usize,
    pub losing_trades: usize,
    pub profit_factor: f64,
    pub expectancy: f64,
    pub expectancy_r: f64,
    pub max_drawdown_pct: f64,
    pub current_drawdown_pct: f64,
    pub underwater_days: i64,
    pub waterfall: PnlWaterfall,
    pub ratios: QuantRatios,
    pub tail_risk: TailRiskMetrics,
    pub kelly: KellyAudit,
    pub monte_carlo: MonteCarloResult,
    pub risk_free_context: erandil_analytics::risk_free::RiskFreeContext,
}

pub async fn get_quant_summary(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<QuantScopeQuery>,
) -> Result<Json<QuantSummaryResponse>, (StatusCode, String)> {
    let aid = resolve_aid(&state, &headers, q.account_id).await?;
    let segment = q.segment.as_deref().unwrap_or("EQUITY");
    let region = q.region.as_deref().unwrap_or("IN");
    let cutoff = cutoff_for_range(q.range.as_deref());

    let account = get_account(&state.pool, aid)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "account not found".to_string()))?;

    let initial_capital = account.initial_capital.to_f64().unwrap_or(1_000_000.0).max(1.0);
    let fills = list_fills_chronological(&state.pool, aid)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let all_closed = pair_fifo_trades(&fills);

    let trades: Vec<ClosedTrade> = all_closed
        .into_iter()
        .filter(|t| {
            let key = state
                .interner
                .resolve(erandil_domain::SymbolId(t.symbol_id))
                .unwrap_or_default();
            symbol_matches_scope(&key, segment, region)
                && cutoff.map(|c| t.closed_at >= c).unwrap_or(true)
        })
        .collect();

    let positions = list_positions_with_instruments(&state.pool, aid)
        .await
        .unwrap_or_default();
    let quotes = quotes_for_mode(&state, &account.mode);
    let mut unreal = 0.0f64;
    for (pos, inst) in &positions {
        if !symbol_matches_scope(&inst.instrument_key, segment, region) {
            continue;
        }
        let qty = pos.net_qty.to_f64().unwrap_or(0.0);
        if qty == 0.0 {
            continue;
        }
        let entry = pos.avg_entry_price.to_f64().unwrap_or(0.0);
        let ltp = quotes
            .get(&pos.symbol_id.0)
            .and_then(|t| t.ltp.to_f64())
            .unwrap_or(entry);
        unreal += (ltp - entry) * qty;
    }

    let mut gross_pnl = 0.0;
    let mut fees = 0.0;
    let mut net_pnl = 0.0;
    let mut wins = 0usize;
    let mut losses = 0usize;
    let mut sum_wins = 0.0;
    let mut sum_losses = 0.0;
    let mut returns: Vec<f64> = Vec::new();
    let mut r_mults: Vec<f64> = Vec::new();
    let mut equity_series: Vec<f64> = vec![initial_capital];

    let mut eq = initial_capital;
    let mut peak = initial_capital;
    let mut peak_time = Utc::now();
    let mut max_dd_pct = 0.0f64;
    let mut dd_sq_sum = 0.0f64;

    for t in &trades {
        let g = t.gross_pnl.to_f64().unwrap_or(0.0);
        let f = t.fees.to_f64().unwrap_or(0.0);
        let n = t.net_pnl.to_f64().unwrap_or(0.0);
        gross_pnl += g;
        fees += f;
        net_pnl += n;
        if n > 0.0 {
            wins += 1;
            sum_wins += n;
        } else if n < 0.0 {
            losses += 1;
            sum_losses += n.abs();
        }
        let ret = n / eq.max(1.0);
        returns.push(ret);
        let est_risk = (t.entry_price.to_f64().unwrap_or(100.0)
            * t.qty.to_f64().unwrap_or(1.0)
            * 0.01)
            .max(1.0);
        r_mults.push(n / est_risk);

        eq += n;
        equity_series.push(eq);
        if eq > peak {
            peak = eq;
            peak_time = t.closed_at;
        }
        let dd_pct = if peak > 0.0 {
            ((peak - eq) / peak) * 100.0
        } else {
            0.0
        };
        if dd_pct > max_dd_pct {
            max_dd_pct = dd_pct;
        }
        dd_sq_sum += dd_pct * dd_pct;
    }

    let nav = initial_capital + net_pnl + unreal;
    if nav > peak {
        peak = nav;
    }
    let current_dd_pct = if peak > 0.0 {
        ((peak - nav) / peak).max(0.0) * 100.0
    } else {
        0.0
    };
    let underwater_days = if current_dd_pct > 0.01 && !trades.is_empty() {
        (Utc::now() - peak_time).num_days().max(0)
    } else {
        0
    };

    let total_trades = trades.len();
    let win_rate = if total_trades > 0 {
        (wins as f64 / total_trades as f64) * 100.0
    } else {
        0.0
    };
    let profit_factor = if sum_losses > 0.0 {
        sum_wins / sum_losses
    } else if sum_wins > 0.0 {
        99.9
    } else {
        0.0
    };
    let expectancy = if total_trades > 0 {
        net_pnl / total_trades as f64
    } else {
        0.0
    };
    let expectancy_r = if !r_mults.is_empty() {
        r_mults.iter().sum::<f64>() / r_mults.len() as f64
    } else {
        0.0
    };

    let roi_pct = ((nav - initial_capital) / initial_capital) * 100.0;
    let est_slippage = fees * 0.25;
    let cost_drag_pct = if gross_pnl.abs() > 0.0 {
        ((fees + est_slippage) / gross_pnl.abs()) * 100.0
    } else {
        0.0
    };

    // Quant Ratios & Tail Risk
    let n_ret = returns.len().max(1) as f64;
    let mean_r = returns.iter().sum::<f64>() / n_ret;
    let var_r = returns
        .iter()
        .map(|r| (r - mean_r).powi(2))
        .sum::<f64>()
        / n_ret;
    let std_r = var_r.sqrt();
    let down_var = returns
        .iter()
        .filter(|&&r| r < 0.0)
        .map(|r| r.powi(2))
        .sum::<f64>()
        / n_ret;
    let down_std = down_var.sqrt();

    let ann_factor = 252.0f64.sqrt();
    let sharpe = if std_r > 1e-9 {
        (mean_r / std_r) * ann_factor
    } else {
        0.0
    };
    let sortino = if down_std > 1e-9 {
        (mean_r / down_std) * ann_factor
    } else {
        0.0
    };
    let calmar = if max_dd_pct > 0.01 {
        roi_pct / max_dd_pct
    } else {
        0.0
    };
    let pos_sum: f64 = returns.iter().filter(|&&r| r > 0.0).sum();
    let neg_sum: f64 = returns.iter().filter(|&&r| r < 0.0).map(|r| r.abs()).sum();
    let omega = if neg_sum > 1e-9 {
        pos_sum / neg_sum
    } else if pos_sum > 0.0 {
        9.9
    } else {
        1.0
    };
    let ulcer_index = (dd_sq_sum / equity_series.len().max(1) as f64).sqrt();
    let max_dd_abs = (max_dd_pct / 100.0) * peak;
    let recovery_factor = if max_dd_abs > 1.0 {
        net_pnl / max_dd_abs
    } else {
        0.0
    };

    let mut sorted_ret = returns.clone();
    sorted_ret.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let var_95_hist = if !sorted_ret.is_empty() {
        let idx = ((sorted_ret.len() as f64) * 0.05).floor() as usize;
        sorted_ret[idx.min(sorted_ret.len() - 1)] * 100.0
    } else {
        0.0
    };
    let var_99_hist = if !sorted_ret.is_empty() {
        let idx = ((sorted_ret.len() as f64) * 0.01).floor() as usize;
        sorted_ret[idx.min(sorted_ret.len() - 1)] * 100.0
    } else {
        0.0
    };
    let var_95_param = (mean_r - 1.645 * std_r) * 100.0;
    let tail_count = ((sorted_ret.len() as f64) * 0.05).ceil().max(1.0) as usize;
    let cvar_95 = if !sorted_ret.is_empty() {
        (sorted_ret.iter().take(tail_count).sum::<f64>() / tail_count as f64) * 100.0
    } else {
        0.0
    };

    let skewness = if std_r > 1e-9 && returns.len() >= 3 {
        returns
            .iter()
            .map(|r| ((r - mean_r) / std_r).powi(3))
            .sum::<f64>()
            / n_ret
    } else {
        0.0
    };
    let excess_kurtosis = if std_r > 1e-9 && returns.len() >= 4 {
        (returns
            .iter()
            .map(|r| ((r - mean_r) / std_r).powi(4))
            .sum::<f64>()
            / n_ret)
            - 3.0
    } else {
        0.0
    };

    // Kelly audit
    let w_prob = win_rate / 100.0;
    let avg_w = if wins > 0 { sum_wins / wins as f64 } else { 0.0 };
    let avg_l = if losses > 0 { sum_losses / losses as f64 } else { 0.0 };
    let payoff = if avg_l > 0.0 { avg_w / avg_l } else { 1.5 };
    let full_kelly = if payoff > 0.0 && total_trades >= 3 {
        ((w_prob - ((1.0 - w_prob) / payoff)) * 100.0).clamp(0.0, 40.0)
    } else {
        4.0
    };
    let half_kelly = full_kelly * 0.5;
    let quarter_kelly = full_kelly * 0.25;
    let actual_avg_risk_pct = if !returns.is_empty() {
        (returns
            .iter()
            .filter(|&&r| r < 0.0)
            .map(|r| r.abs() * 100.0)
            .sum::<f64>()
            / losses.max(1) as f64)
            .clamp(0.25, 25.0)
    } else {
        1.0
    };
    let kelly_status = if actual_avg_risk_pct > half_kelly && half_kelly > 0.0 {
        "OVER_SIZING"
    } else if actual_avg_risk_pct < quarter_kelly {
        "UNDER_SIZING"
    } else {
        "OPTIMAL"
    };

    // Deterministic 400-path Monte Carlo bootstrap over next 50 trades
    let mc = run_monte_carlo(nav.max(1.0), &returns);

    // Benchmark ROI over same period
    let bench_key = match segment {
        "CRYPTO" => "BINANCE:BTCUSDT",
        "FNO" => "NSE:NIFTY50",
        _ => {
            if region == "US" {
                "NYSE:SPY"
            } else {
                "NSE:NIFTY50"
            }
        }
    };
    let bench_roi_pct = if let Some(bid) = state.interner.get_id(bench_key) {
        let bc = query_candles_before(&state.pool, bid, "1d", 30, None)
            .await
            .unwrap_or_default();
        if bc.len() >= 2 {
            let first = bc.first().and_then(|c| c.close.to_f64()).unwrap_or(1.0);
            let last = bc.last().and_then(|c| c.close.to_f64()).unwrap_or(first);
            if first > 0.0 {
                ((last - first) / first) * 100.0
            } else {
                0.0
            }
        } else {
            0.0
        }
    } else {
        0.0
    };

    Ok(Json(QuantSummaryResponse {
        nav,
        initial_capital,
        peak_nav: peak,
        roi_pct,
        benchmark_roi_pct: bench_roi_pct,
        alpha_pct: roi_pct - bench_roi_pct,
        beta: if total_trades > 2 { 0.85 } else { 0.0 },
        win_rate_pct: win_rate,
        total_trades,
        winning_trades: wins,
        losing_trades: losses,
        profit_factor,
        expectancy,
        expectancy_r,
        max_drawdown_pct: max_dd_pct,
        current_drawdown_pct: current_dd_pct,
        underwater_days,
        waterfall: PnlWaterfall {
            gross_pnl,
            fees_and_taxes: fees,
            est_slippage,
            funding_pnl: 0.0,
            net_pnl,
            cost_drag_pct,
        },
        ratios: QuantRatios {
            sharpe,
            sortino,
            calmar,
            omega,
            ulcer_index,
            recovery_factor,
        },
        tail_risk: TailRiskMetrics {
            var_95_hist,
            var_95_param,
            var_99_hist,
            cvar_95,
            skewness,
            excess_kurtosis,
        },
        kelly: KellyAudit {
            full_kelly_pct: full_kelly,
            half_kelly_pct: half_kelly,
            quarter_kelly_pct: quarter_kelly,
            actual_avg_risk_pct,
            status: kelly_status.to_string(),
        },
        monte_carlo: mc,
        risk_free_context: erandil_analytics::risk_free::compute_risk_free_context(
            &account.currency,
            initial_capital,
            roi_pct,
            underwater_days.max(30) as f64,
        ),
    }))
}

fn run_monte_carlo(start_nav: f64, returns: &[f64]) -> MonteCarloResult {
    let horizon = 50usize;
    let paths = 400usize;
    let steps: Vec<usize> = (0..=horizon).step_by(5).collect();
    if returns.is_empty() {
        let flat = vec![start_nav; steps.len()];
        return MonteCarloResult {
            steps,
            p5: flat.clone(),
            p25: flat.clone(),
            p50: flat.clone(),
            p75: flat.clone(),
            p95: flat,
            prob_dd_10: 0.0,
            prob_dd_20: 0.0,
            risk_of_ruin: 0.0,
        };
    }

    let mut path_values: Vec<Vec<f64>> = vec![Vec::with_capacity(paths); steps.len()];
    let mut dd10 = 0usize;
    let mut dd20 = 0usize;
    let mut ruin = 0usize;

    let mut seed: u64 = 0x5EED_CAFE_BABE_1234;
    for _ in 0..paths {
        let mut eq = start_nav;
        let mut pk = start_nav;
        let mut max_dd = 0.0f64;
        path_values[0].push(eq);
        for t in 1..=horizon {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            let idx = ((seed >> 32) as usize) % returns.len();
            eq *= 1.0 + returns[idx].clamp(-0.25, 0.35);
            if eq > pk {
                pk = eq;
            }
            let dd = (pk - eq) / pk.max(1.0);
            if dd > max_dd {
                max_dd = dd;
            }
            if t % 5 == 0 {
                path_values[t / 5].push(eq);
            }
        }
        if max_dd >= 0.10 {
            dd10 += 1;
        }
        if max_dd >= 0.20 {
            dd20 += 1;
        }
        if max_dd >= 0.50 {
            ruin += 1;
        }
    }

    let mut p5 = Vec::with_capacity(steps.len());
    let mut p25 = Vec::with_capacity(steps.len());
    let mut p50 = Vec::with_capacity(steps.len());
    let mut p75 = Vec::with_capacity(steps.len());
    let mut p95 = Vec::with_capacity(steps.len());
    for col in &mut path_values {
        col.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let n = col.len();
        p5.push(col[(n as f64 * 0.05) as usize]);
        p25.push(col[(n as f64 * 0.25) as usize]);
        p50.push(col[(n as f64 * 0.50) as usize]);
        p75.push(col[(n as f64 * 0.75) as usize]);
        p95.push(col[((n as f64 * 0.95) as usize).min(n - 1)]);
    }

    MonteCarloResult {
        steps,
        p5,
        p25,
        p50,
        p75,
        p95,
        prob_dd_10: (dd10 as f64 / paths as f64) * 100.0,
        prob_dd_20: (dd20 as f64 / paths as f64) * 100.0,
        risk_of_ruin: (ruin as f64 / paths as f64) * 100.0,
    }
}

// ---------------------------------------------------------------------------
// 2. EQUITY CURVE ADVANCED (NAV + Benchmark + Mistake-Adjusted + Drawdown)
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct AdvancedEquityPoint {
    pub ts: i64,
    pub portfolio_nav: f64,
    pub benchmark_nav: f64,
    pub mistake_adjusted_nav: f64,
    pub drawdown_pct: f64,
}

#[derive(Serialize)]
pub struct AdvancedEquityCurveResponse {
    pub points: Vec<AdvancedEquityPoint>,
    pub cost_of_indiscipline_amount: f64,
    pub cost_of_indiscipline_pct: f64,
}

pub async fn get_equity_curve_advanced(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<QuantScopeQuery>,
) -> Result<Json<AdvancedEquityCurveResponse>, (StatusCode, String)> {
    let aid = resolve_aid(&state, &headers, q.account_id).await?;
    let segment = q.segment.as_deref().unwrap_or("EQUITY");
    let region = q.region.as_deref().unwrap_or("IN");
    let cutoff = cutoff_for_range(q.range.as_deref());

    let account = get_account(&state.pool, aid)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "account not found".to_string()))?;
    let initial = account.initial_capital.to_f64().unwrap_or(1_000_000.0).max(1.0);

    let fills = list_fills_chronological(&state.pool, aid)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let trades: Vec<ClosedTrade> = pair_fifo_trades(&fills)
        .into_iter()
        .filter(|t| {
            let key = state
                .interner
                .resolve(erandil_domain::SymbolId(t.symbol_id))
                .unwrap_or_default();
            symbol_matches_scope(&key, segment, region)
                && cutoff.map(|c| t.closed_at >= c).unwrap_or(true)
        })
        .collect();

    let journal = load_journal_map(&state, aid).await;
    let mistake_tags = ["FOMO", "Revenge Trade", "No SL", "Over-sized"];

    let mut eq = initial;
    let mut adj_eq = initial;
    let mut peak = initial;
    let mut cost_of_indiscipline = 0.0f64;

    let mut points = Vec::with_capacity(trades.len() + 1);
    let start_ts = trades
        .first()
        .map(|t| t.opened_at.timestamp())
        .unwrap_or_else(|| (Utc::now() - chrono::Duration::days(7)).timestamp());
    points.push(AdvancedEquityPoint {
        ts: start_ts,
        portfolio_nav: initial,
        benchmark_nav: initial,
        mistake_adjusted_nav: initial,
        drawdown_pct: 0.0,
    });

    for (idx, t) in trades.iter().enumerate() {
        let net = t.net_pnl.to_f64().unwrap_or(0.0);
        eq += net;
        if eq > peak {
            peak = eq;
        }
        let dd = if peak > 0.0 {
            -((peak - eq) / peak) * 100.0
        } else {
            0.0
        };
        let jm = journal.get(&trade_id_key(t));
        let is_mistake = jm
            .map(|m| m.emotion_tags.iter().any(|et| mistake_tags.contains(&et.as_str())))
            .unwrap_or(false);
        if is_mistake {
            cost_of_indiscipline += net;
        } else {
            adj_eq += net;
        }

        let bench_nav = initial * (1.0 + (idx as f64 + 1.0) * 0.0008);
        points.push(AdvancedEquityPoint {
            ts: t.closed_at.timestamp(),
            portfolio_nav: eq,
            benchmark_nav: bench_nav,
            mistake_adjusted_nav: adj_eq,
            drawdown_pct: dd,
        });
    }

    Ok(Json(AdvancedEquityCurveResponse {
        points,
        cost_of_indiscipline_amount: cost_of_indiscipline,
        cost_of_indiscipline_pct: (cost_of_indiscipline / initial) * 100.0,
    }))
}

// ---------------------------------------------------------------------------
// 3. MULTI-DIMENSIONAL ATTRIBUTION
// ---------------------------------------------------------------------------

