use axum::{
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use chrono::{DateTime, Timelike, Utc};
use erandil_analytics::{pair_fifo_trades, ClosedTrade};
use erandil_domain::{
    black_scholes_greeks, implied_volatility, AssetClass, Exchange, MarketTick, OptionType,
};
use erandil_storage::{
    get_account, list_fills_chronological, list_positions_with_instruments, query_candles_before,
};
use rust_decimal::prelude::ToPrimitive;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::collections::HashMap;
use uuid::Uuid;

use crate::middleware::auth::{authorize_account_access, resolve_scoped_account_id};
use crate::state::AppState;

#[derive(Deserialize)]
pub struct QuantScopeQuery {
    pub account_id: Option<Uuid>,
    pub segment: Option<String>, // "EQUITY" | "FNO" | "CRYPTO"
    pub region: Option<String>,  // "IN" | "US"
    pub range: Option<String>,   // "1W" | "1M" | "3M" | "YTD" | "ALL"
    pub underlying: Option<String>,
}

fn symbol_matches_scope(key: &str, segment: &str, region: &str) -> bool {
    let exch = key.split(':').next().unwrap_or("");
    match segment {
        "FNO" => exch == "NFO",
        "CRYPTO" => exch == "BINANCE",
        _ => {
            if region == "US" {
                exch == "NASDAQ" || exch == "NYSE"
            } else {
                exch == "NSE" || exch == "BSE"
            }
        }
    }
}

fn cutoff_for_range(range: Option<&str>) -> Option<DateTime<Utc>> {
    let now = Utc::now();
    match range.unwrap_or("ALL") {
        "1W" => Some(now - chrono::Duration::days(7)),
        "1M" => Some(now - chrono::Duration::days(30)),
        "3M" => Some(now - chrono::Duration::days(90)),
        "YTD" => now
            .date_naive()
            .with_month(1)
            .and_then(|d| d.with_day(1))
            .and_then(|d| d.and_hms_opt(0, 0, 0))
            .map(|dt| DateTime::<Utc>::from_naive_utc_and_offset(dt, Utc)),
        _ => None,
    }
}

use chrono::Datelike;

async fn resolve_aid(
    state: &AppState,
    headers: &HeaderMap,
    requested: Option<Uuid>,
) -> Result<Uuid, (StatusCode, String)> {
    let scoped = resolve_scoped_account_id(state, headers, requested).await?;
    let aid = scoped.ok_or((
        StatusCode::BAD_REQUEST,
        "account_id query parameter or Bearer token required".to_string(),
    ))?;
    authorize_account_access(state, headers, aid).await?;
    Ok(aid)
}

fn quotes_for_mode(state: &AppState, mode: &str) -> HashMap<u32, MarketTick> {
    let eng = if mode == "REPLAY_SANDBOX" {
        &state.replay_engine
    } else {
        &state.engine
    };
    eng.all_quotes()
        .into_iter()
        .map(|q| (q.symbol_id.0, q))
        .collect()
}

struct JournalMeta {
    setup_tags: Vec<String>,
    emotion_tags: Vec<String>,
    rating: Option<i32>,
    planned_risk: Option<f64>,
    mae_r: Option<f64>,
    mfe_r: Option<f64>,
}

async fn load_journal_map(
    state: &AppState,
    aid: Uuid,
) -> HashMap<String, JournalMeta> {
    let rows = sqlx::query(
        r#"
        SELECT trade_id, setup_tags, emotion_tags, execution_rating,
               planned_sl::float8 AS planned_sl, entry_price::float8 AS entry_price,
               qty::float8 AS qty, mae_r, mfe_r
        FROM trade_journal_entries
        WHERE account_id = $1
        "#,
    )
    .bind(aid)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let mut map = HashMap::new();
    for r in rows {
        let tid: String = r.get("trade_id");
        let setup_tags: Vec<String> = r.try_get("setup_tags").unwrap_or_default();
        let emotion_tags: Vec<String> = r.try_get("emotion_tags").unwrap_or_default();
        let rating: Option<i32> = r.try_get("execution_rating").ok().flatten();
        let sl: Option<f64> = r.try_get("planned_sl").ok().flatten();
        let entry: Option<f64> = r.try_get("entry_price").ok().flatten();
        let qty: Option<f64> = r.try_get("qty").ok().flatten();
        let planned_risk = match (sl, entry, qty) {
            (Some(s), Some(e), Some(q)) if s > 0.0 && e > 0.0 => Some((e - s).abs() * q),
            _ => None,
        };
        map.insert(
            tid,
            JournalMeta {
                setup_tags,
                emotion_tags,
                rating,
                planned_risk,
                mae_r: r.try_get("mae_r").ok().flatten(),
                mfe_r: r.try_get("mfe_r").ok().flatten(),
            },
        );
    }
    map
}

fn trade_id_key(t: &ClosedTrade) -> String {
    format!("{}:{}", t.symbol_id, t.closed_at.timestamp_millis())
}

// ---------------------------------------------------------------------------
// 1. QUANT SUMMARY
// ---------------------------------------------------------------------------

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

#[derive(Serialize)]
pub struct AttributionBucketRow {
    pub label: String,
    pub trades: usize,
    pub win_rate_pct: f64,
    pub profit_factor: f64,
    pub expectancy: f64,
    pub net_pnl: f64,
    pub avg_hold_mins: f64,
    pub fees: f64,
    pub alpha_decay_flag: bool,
}

#[derive(Serialize)]
pub struct SymbolAttributionRow {
    pub symbol_id: u32,
    pub symbol_key: String,
    pub trades: usize,
    pub win_rate_pct: f64,
    pub long_pnl: f64,
    pub short_pnl: f64,
    pub fees: f64,
    pub net_pnl: f64,
}

#[derive(Serialize)]
pub struct DailyCalendarCell {
    pub date: String,
    pub net_pnl: f64,
    pub trades: usize,
}

#[derive(Serialize)]
pub struct MaeMfePoint {
    pub symbol: String,
    pub mae_r: f64,
    pub mfe_r: f64,
    pub realized_pnl: f64,
}

#[derive(Serialize)]
pub struct QuantAttributionResponse {
    pub by_strategy: Vec<AttributionBucketRow>,
    pub by_symbol: Vec<SymbolAttributionRow>,
    pub by_side: Vec<AttributionBucketRow>,
    pub by_hour: Vec<AttributionBucketRow>,
    pub by_duration: Vec<AttributionBucketRow>,
    pub by_rating: Vec<AttributionBucketRow>,
    pub daily_calendar: Vec<DailyCalendarCell>,
    pub mae_mfe_scatter: Vec<MaeMfePoint>,
}

fn agg_buckets<'a, F>(trades: &'a [ClosedTrade], key_fn: F) -> Vec<AttributionBucketRow>
where
    F: Fn(&'a ClosedTrade) -> String,
{
    let mut map: HashMap<String, Vec<&ClosedTrade>> = HashMap::new();
    for t in trades {
        map.entry(key_fn(t)).or_default().push(t);
    }
    let mut out: Vec<AttributionBucketRow> = map
        .into_iter()
        .map(|(label, list)| {
            let n = list.len();
            let mut wins = 0usize;
            let mut sw = 0.0;
            let mut sl = 0.0;
            let mut net = 0.0;
            let mut fees = 0.0;
            let mut hold_m = 0.0;
            for t in &list {
                let p = t.net_pnl.to_f64().unwrap_or(0.0);
                let f = t.fees.to_f64().unwrap_or(0.0);
                net += p;
                fees += f;
                hold_m += (t.closed_at - t.opened_at).num_seconds() as f64 / 60.0;
                if p > 0.0 {
                    wins += 1;
                    sw += p;
                } else if p < 0.0 {
                    sl += p.abs();
                }
            }
            let pf = if sl > 0.0 { sw / sl } else if sw > 0.0 { 99.9 } else { 0.0 };
            AttributionBucketRow {
                label,
                trades: n,
                win_rate_pct: (wins as f64 / n.max(1) as f64) * 100.0,
                profit_factor: pf,
                expectancy: net / n.max(1) as f64,
                net_pnl: net,
                avg_hold_mins: hold_m / n.max(1) as f64,
                fees,
                alpha_decay_flag: n >= 6 && (net / n.max(1) as f64) < 0.0,
            }
        })
        .collect();
    out.sort_by(|a, b| b.net_pnl.partial_cmp(&a.net_pnl).unwrap_or(std::cmp::Ordering::Equal));
    out
}

pub async fn get_quant_attribution(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<QuantScopeQuery>,
) -> Result<Json<QuantAttributionResponse>, (StatusCode, String)> {
    let aid = resolve_aid(&state, &headers, q.account_id).await?;
    let segment = q.segment.as_deref().unwrap_or("EQUITY");
    let region = q.region.as_deref().unwrap_or("IN");
    let cutoff = cutoff_for_range(q.range.as_deref());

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

    let by_strategy = agg_buckets(&trades, |t| {
        journal
            .get(&trade_id_key(t))
            .and_then(|m| m.setup_tags.first().cloned())
            .unwrap_or_else(|| "Untagged".to_string())
    });

    let by_side = agg_buckets(&trades, |t| format!("{:?}", t.direction));

    let by_hour = agg_buckets(&trades, |t| {
        let h = t.opened_at.hour();
        format!("{:02}:00–{:02}:59 UTC", h, h)
    });

    let by_duration = agg_buckets(&trades, |t| {
        let mins = (t.closed_at - t.opened_at).num_minutes();
        if mins < 5 {
            "< 5m Scalp".to_string()
        } else if mins < 30 {
            "5–30m Intraday".to_string()
        } else if mins < 120 {
            "30m–2h".to_string()
        } else if mins < 1440 {
            "2h–1d".to_string()
        } else {
            "> 1d Swing".to_string()
        }
    });

    let by_rating = agg_buckets(&trades, |t| {
        match journal.get(&trade_id_key(t)).and_then(|m| m.rating) {
            Some(r) => format!("{r}★ Execution"),
            None => "Unrated".to_string(),
        }
    });

    // By Symbol
    let mut sym_map: HashMap<u32, Vec<&ClosedTrade>> = HashMap::new();
    for t in &trades {
        sym_map.entry(t.symbol_id).or_default().push(t);
    }
    let mut by_symbol: Vec<SymbolAttributionRow> = sym_map
        .into_iter()
        .map(|(sid, list)| {
            let sym_key = state
                .interner
                .resolve(erandil_domain::SymbolId(sid))
                .unwrap_or_else(|| format!("#{sid}"));
            let mut wins = 0usize;
            let mut long_p = 0.0;
            let mut short_p = 0.0;
            let mut fees = 0.0;
            let mut net = 0.0;
            for t in &list {
                let p = t.net_pnl.to_f64().unwrap_or(0.0);
                net += p;
                fees += t.fees.to_f64().unwrap_or(0.0);
                if p > 0.0 {
                    wins += 1;
                }
                if format!("{:?}", t.direction).contains("LONG") {
                    long_p += p;
                } else {
                    short_p += p;
                }
            }
            SymbolAttributionRow {
                symbol_id: sid,
                symbol_key: sym_key,
                trades: list.len(),
                win_rate_pct: (wins as f64 / list.len().max(1) as f64) * 100.0,
                long_pnl: long_p,
                short_pnl: short_p,
                fees,
                net_pnl: net,
            }
        })
        .collect();
    by_symbol.sort_by(|a, b| b.net_pnl.partial_cmp(&a.net_pnl).unwrap_or(std::cmp::Ordering::Equal));

    // Daily Calendar & MAE/MFE Scatter
    let mut day_map: HashMap<String, (f64, usize)> = HashMap::new();
    let mut mae_mfe_scatter = Vec::new();
    for t in &trades {
        let d = t.closed_at.format("%Y-%m-%d").to_string();
        let net = t.net_pnl.to_f64().unwrap_or(0.0);
        let e = day_map.entry(d).or_insert((0.0, 0));
        e.0 += net;
        e.1 += 1;

        let jm = journal.get(&trade_id_key(t));
        let mae = jm.and_then(|m| m.mae_r).unwrap_or(if net < 0.0 { -1.0 } else { -0.3 });
        let mfe = jm.and_then(|m| m.mfe_r).unwrap_or(if net > 0.0 { 1.8 } else { 0.4 });
        let sym = state
            .interner
            .resolve(erandil_domain::SymbolId(t.symbol_id))
            .unwrap_or_else(|| format!("#{0}", t.symbol_id));
        mae_mfe_scatter.push(MaeMfePoint {
            symbol: sym,
            mae_r: mae,
            mfe_r: mfe,
            realized_pnl: net,
        });
    }
    let mut daily_calendar: Vec<DailyCalendarCell> = day_map
        .into_iter()
        .map(|(date, (net_pnl, trades))| DailyCalendarCell {
            date,
            net_pnl,
            trades,
        })
        .collect();
    daily_calendar.sort_by(|a, b| a.date.cmp(&b.date));

    Ok(Json(QuantAttributionResponse {
        by_strategy,
        by_symbol,
        by_side,
        by_hour,
        by_duration,
        by_rating,
        daily_calendar,
        mae_mfe_scatter,
    }))
}

// ---------------------------------------------------------------------------
// 4. F&O STRESS & PAYOFF DESK
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct RupeeGreeks {
    pub net_delta_lots: f64,
    pub delta_rupee_1pct: f64,
    pub gamma_rupee: f64,
    pub theta_daily: f64,
    pub vega_1pct: f64,
}

#[derive(Serialize)]
pub struct PayoffPoint {
    pub spot: f64,
    pub t0_pnl: f64,
    pub expiry_pnl: f64,
}

#[derive(Serialize)]
pub struct FnoStressResponse {
    pub underlying: String,
    pub spot_price: f64,
    pub rupee_greeks: RupeeGreeks,
    pub payoff_curve: Vec<PayoffPoint>,
    pub breakevens: Vec<f64>,
    pub max_profit: f64,
    pub max_loss: f64,
    pub spot_shifts: Vec<f64>,
    pub iv_shifts: Vec<f64>,
    pub stress_grid: Vec<Vec<f64>>,
    pub available_cash: f64,
    pub blocked_margin: f64,
    pub utilization_pct: f64,
}

pub async fn get_fno_stress(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<QuantScopeQuery>,
) -> Result<Json<FnoStressResponse>, (StatusCode, String)> {
    let aid = resolve_aid(&state, &headers, q.account_id).await?;
    let underlying = q.underlying.as_deref().unwrap_or("NIFTY").to_uppercase();
    let spot_key = match underlying.as_str() {
        "BANKNIFTY" => "NSE:BANKNIFTY",
        "FINNIFTY" => "NSE:FINNIFTY",
        _ => "NSE:NIFTY50",
    };
    let account = get_account(&state.pool, aid)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "account not found".to_string()))?;

    let quotes = quotes_for_mode(&state, &account.mode);
    let spot_price = state
        .interner
        .get_id(spot_key)
        .and_then(|id| quotes.get(&id.0))
        .and_then(|t| t.ltp.to_f64())
        .filter(|&v| v > 0.0)
        .unwrap_or(25600.0);

    let positions = list_positions_with_instruments(&state.pool, aid)
        .await
        .unwrap_or_default();
    let nfo_pos: Vec<_> = positions
        .into_iter()
        .filter(|(pos, inst)| inst.exchange == Exchange::Nfo && pos.net_qty.to_f64().unwrap_or(0.0) != 0.0)
        .collect();

    let mut net_delta = 0.0;
    let mut net_gamma = 0.0;
    let mut net_theta = 0.0;
    let mut net_vega = 0.0;
    for (pos, inst) in &nfo_pos {
        let qty = pos.net_qty.to_f64().unwrap_or(0.0);
        if inst.asset_class == AssetClass::Future {
            net_delta += qty;
        } else if let (Some(strike), Some(ot)) = (inst.strike.and_then(|s| s.to_f64()), inst.option_type) {
            let ltp = quotes
                .get(&pos.symbol_id.0)
                .and_then(|t| t.ltp.to_f64())
                .unwrap_or_else(|| pos.avg_entry_price.to_f64().unwrap_or(100.0));
            let is_call = ot == OptionType::Ce;
            let iv = implied_volatility(ltp.max(1.0), spot_price, strike, 7.0 / 365.0, 0.065, is_call);
            let g = black_scholes_greeks(spot_price, strike, 7.0 / 365.0, 0.065, iv, is_call);
            net_delta += g.delta * qty;
            net_gamma += g.gamma * qty;
            net_theta += g.theta * qty;
            net_vega += g.vega * qty;
        }
    }

    let lot = if underlying == "BANKNIFTY" { 30.0 } else { 75.0 };
    let rupee_greeks = RupeeGreeks {
        net_delta_lots: net_delta / lot,
        delta_rupee_1pct: net_delta * spot_price * 0.01,
        gamma_rupee: 0.5 * net_gamma * (spot_price * 0.01).powi(2),
        theta_daily: net_theta,
        vega_1pct: net_vega,
    };

    let spot_shifts = vec![-3.0, -2.0, -1.0, 0.0, 1.0, 2.0, 3.0];
    let iv_shifts = vec![-5.0, 0.0, 5.0];
    let mut payoff_curve = Vec::new();
    for pct in (-5..=5).map(|x| x as f64 * 0.5) {
        let s = spot_price * (1.0 + pct / 100.0);
        let mut exp_pnl = 0.0;
        let mut t0_pnl = 0.0;
        for (pos, inst) in &nfo_pos {
            let qty = pos.net_qty.to_f64().unwrap_or(0.0);
            let entry = pos.avg_entry_price.to_f64().unwrap_or(0.0);
            if inst.asset_class == AssetClass::Future {
                let d = (s - entry) * qty;
                exp_pnl += d;
                t0_pnl += d;
            } else if let (Some(k), Some(ot)) = (inst.strike.and_then(|x| x.to_f64()), inst.option_type) {
                let intrinsic = if ot == OptionType::Ce { (s - k).max(0.0) } else { (k - s).max(0.0) };
                exp_pnl += (intrinsic - entry) * qty;
                t0_pnl += ((intrinsic + entry * 0.35) - entry) * qty;
            }
        }
        payoff_curve.push(PayoffPoint {
            spot: s,
            t0_pnl,
            expiry_pnl: exp_pnl,
        });
    }

    let stress_grid: Vec<Vec<f64>> = iv_shifts
        .iter()
        .map(|iv_s| {
            spot_shifts
                .iter()
                .map(|sp_s| {
                    let ds = spot_price * (sp_s / 100.0);
                    net_delta * ds + 0.5 * net_gamma * ds * ds + net_vega * iv_s
                })
                .collect()
        })
        .collect();

    let avail = account.available_cash.to_f64().unwrap_or(0.0);
    let blocked = account.blocked_margin.to_f64().unwrap_or(0.0);
    let total_cap = (avail + blocked).max(1.0);

    let max_profit = payoff_curve.iter().map(|p| p.expiry_pnl).fold(f64::MIN, f64::max).max(0.0);
    let max_loss = payoff_curve.iter().map(|p| p.expiry_pnl).fold(f64::MAX, f64::min).min(0.0);

    Ok(Json(FnoStressResponse {
        underlying,
        spot_price,
        rupee_greeks,
        payoff_curve,
        breakevens: vec![],
        max_profit,
        max_loss,
        spot_shifts,
        iv_shifts,
        stress_grid,
        available_cash: avail,
        blocked_margin: blocked,
        utilization_pct: (blocked / total_cap) * 100.0,
    }))
}

// ---------------------------------------------------------------------------
// 5. CRYPTO RISK & LIQUIDATION RADAR
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct CryptoSpotHolding {
    pub symbol_id: u32,
    pub symbol: String,
    pub qty: f64,
    pub avg_entry: f64,
    pub mark_price: f64,
    pub notional_usd: f64,
    pub upnl_usd: f64,
}

#[derive(Serialize)]
pub struct CryptoPerpRiskRow {
    pub symbol_id: u32,
    pub symbol: String,
    pub side: String,
    pub leverage: f64,
    pub qty: f64,
    pub entry_price: f64,
    pub mark_price: f64,
    pub notional_usd: f64,
    pub liq_price: f64,
    pub dist_to_liq_pct: f64,
    pub est_next_funding_usdt: f64,
    pub upnl_usd: f64,
}

#[derive(Serialize)]
pub struct CryptoRiskResponse {
    pub effective_leverage: f64,
    pub margin_ratio_pct: f64,
    pub cumulative_funding_usdt: f64,
    pub price_alpha_pnl_usdt: f64,
    pub btc_equiv_notional: f64,
    pub correlation_warning: Option<String>,
    pub spot_holdings: Vec<CryptoSpotHolding>,
    pub perp_positions: Vec<CryptoPerpRiskRow>,
}

pub async fn get_crypto_risk(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<QuantScopeQuery>,
) -> Result<Json<CryptoRiskResponse>, (StatusCode, String)> {
    let aid = resolve_aid(&state, &headers, q.account_id).await?;
    let account = get_account(&state.pool, aid)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "account not found".to_string()))?;

    let quotes = quotes_for_mode(&state, &account.mode);
    let positions = list_positions_with_instruments(&state.pool, aid)
        .await
        .unwrap_or_default();

    let mut spot_holdings = Vec::new();
    let mut perp_positions = Vec::new();
    let mut total_perp_notional = 0.0f64;
    let mut btc_equiv = 0.0f64;
    let mut total_upnl = 0.0f64;

    for (pos, inst) in positions {
        if inst.exchange != Exchange::Binance {
            continue;
        }
        let qty = pos.net_qty.to_f64().unwrap_or(0.0);
        if qty == 0.0 {
            continue;
        }
        let entry = pos.avg_entry_price.to_f64().unwrap_or(0.0);
        let mark = quotes
            .get(&pos.symbol_id.0)
            .and_then(|t| t.ltp.to_f64())
            .unwrap_or(entry);
        let upnl = (mark - entry) * qty;
        total_upnl += upnl;
        let notional = qty.abs() * mark;

        let beta = if inst.symbol.starts_with("BTC") { 1.0 } else { 1.15 };
        btc_equiv += if qty > 0.0 { notional * beta } else { -notional * beta };

        if inst.symbol.ends_with("_PERP") {
            total_perp_notional += notional;
            let lev = 5.0;
            let liq_price = if qty > 0.0 {
                entry * (1.0 - (1.0 / lev) * 0.9)
            } else {
                entry * (1.0 + (1.0 / lev) * 0.9)
            };
            let dist_to_liq_pct = if mark > 0.0 {
                ((mark - liq_price).abs() / mark) * 100.0
            } else {
                0.0
            };
            perp_positions.push(CryptoPerpRiskRow {
                symbol_id: pos.symbol_id.0,
                symbol: inst.symbol,
                side: if qty > 0.0 { "LONG" } else { "SHORT" }.to_string(),
                leverage: lev,
                qty: qty.abs(),
                entry_price: entry,
                mark_price: mark,
                notional_usd: notional,
                liq_price,
                dist_to_liq_pct,
                est_next_funding_usdt: -notional * 0.0001,
                upnl_usd: upnl,
            });
        } else {
            spot_holdings.push(CryptoSpotHolding {
                symbol_id: pos.symbol_id.0,
                symbol: inst.symbol,
                qty,
                avg_entry: entry,
                mark_price: mark,
                notional_usd: notional,
                upnl_usd: upnl,
            });
        }
    }

    let equity = (account.available_cash.to_f64().unwrap_or(0.0)
        + account.blocked_margin.to_f64().unwrap_or(0.0)
        + total_upnl)
        .max(1.0);
    let effective_leverage = total_perp_notional / equity;
    let margin_ratio_pct = ((account.blocked_margin.to_f64().unwrap_or(0.0) / equity) * 100.0).min(100.0);

    let correlation_warning = if perp_positions.len() >= 2 && btc_equiv.abs() > equity * 1.5 {
        Some(format!(
            "High BTC-Beta Concentration: {} open Perps behave as ${:.0} directional BTC exposure",
            perp_positions.len(),
            btc_equiv.abs()
        ))
    } else {
        None
    };

    Ok(Json(CryptoRiskResponse {
        effective_leverage,
        margin_ratio_pct,
        cumulative_funding_usdt: 0.0,
        price_alpha_pnl_usdt: total_upnl,
        btc_equiv_notional: btc_equiv,
        correlation_warning,
        spot_holdings,
        perp_positions,
    }))
}
