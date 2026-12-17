use crate::middleware::auth::{authorize_account_access, resolve_scoped_account_id};
use crate::state::AppState;
use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
};
use chrono::{DateTime, Datelike, Utc};
use erandil_domain::{Candle, SymbolId};
use erandil_storage::query_candles_before;
use rust_decimal::prelude::ToPrimitive;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::Row;
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Deserialize, Serialize, Clone)]
pub struct OperandSpec {
    pub kind: String, // "price" | "ema" | "sma" | "rsi" | "supertrend" | "bb" | "vwap" | "volume" | "constant"
    pub field: Option<String>, // "close"|"open"|"high"|"low" or "upper"|"middle"|"lower"
    pub period: Option<usize>,
    pub multiplier: Option<f64>,
    pub value: Option<f64>,
}

#[derive(Deserialize, Serialize, Clone)]
pub struct ConditionRule {
    pub left: OperandSpec,
    pub operator: String, // "crosses_above" | "crosses_below" | "gt" | "lt" | "eq" | "is_bullish" | "is_bearish"
    pub right: Option<OperandSpec>,
}

#[derive(Deserialize, Serialize, Clone)]
pub struct ConditionGroup {
    pub gate: String, // "ALL" | "ANY"
    pub rules: Vec<ConditionRule>,
}

#[derive(Deserialize, Serialize, Clone)]
pub struct RiskConfig {
    pub initial_capital: f64,
    pub sizing_mode: String, // "fixed_qty" | "pct_equity" | "risk_based"
    pub sizing_value: f64,
    pub stop_loss_pct: Option<f64>,
    pub take_profit_pct: Option<f64>,
    pub trailing_sl: Option<bool>,
    pub max_hold_bars: Option<usize>,
}

#[derive(Deserialize, Serialize, Clone)]
pub struct CostModel {
    pub slippage_bps: f64,
    pub fee_bps: f64,
}

#[derive(Deserialize)]
pub struct BacktestRequest {
    pub account_id: Option<Uuid>,
    pub symbol_id: u32,
    pub instrument_key: String,
    pub timeframe: String,
    pub lookback_bars: Option<i64>,
    pub entry_long: ConditionGroup,
    pub entry_short: Option<ConditionGroup>,
    pub exit_rules: Option<ConditionGroup>,
    pub risk: RiskConfig,
    pub cost: CostModel,
}

#[derive(Serialize)]
pub struct BacktestEquityPoint {
    pub time: DateTime<Utc>,
    pub strategy_equity: f64,
    pub buy_hold_equity: f64,
    pub drawdown_pct: f64,
}

#[derive(Serialize)]
pub struct BacktestTrade {
    pub idx: usize,
    pub direction: String,
    pub entry_time: DateTime<Utc>,
    pub entry_price: f64,
    pub exit_time: DateTime<Utc>,
    pub exit_price: f64,
    pub qty: f64,
    pub exit_reason: String,
    pub gross_pnl: f64,
    pub fees: f64,
    pub net_pnl: f64,
    pub return_pct: f64,
    pub mae_pct: f64,
    pub mfe_pct: f64,
    pub bars_held: usize,
}

#[derive(Serialize)]
pub struct MonthlyReturnCell {
    pub year: i32,
    pub month: u32,
    pub net_pnl: f64,
    pub return_pct: f64,
    pub trades: usize,
}

#[derive(Serialize)]
pub struct BacktestResult {
    pub run_id: Uuid,
    pub bars_scanned: usize,
    pub initial_capital: f64,
    pub final_equity: f64,
    pub net_return_pct: f64,
    pub buy_hold_return_pct: f64,
    pub sharpe_ratio: f64,
    pub sortino_ratio: f64,
    pub max_drawdown_pct: f64,
    pub profit_factor: f64,
    pub win_rate_pct: f64,
    pub payoff_ratio: f64,
    pub total_trades: usize,
    pub total_fees: f64,
    pub equity_curve: Vec<BacktestEquityPoint>,
    pub trades: Vec<BacktestTrade>,
    pub monthly_returns: Vec<MonthlyReturnCell>,
    pub candles: Vec<Candle>,
}

#[derive(Deserialize)]
pub struct StrategyListQuery {
    pub account_id: Option<Uuid>,
    pub segment: Option<String>,
}

#[derive(Deserialize)]
pub struct SaveStrategyBody {
    pub account_id: Option<Uuid>,
    pub name: String,
    pub segment: String,
    pub spec_json: Value,
}

#[derive(Serialize)]
pub struct SavedStrategyRow {
    pub id: Uuid,
    pub name: String,
    pub segment: String,
    pub spec_json: Value,
    pub updated_at: DateTime<Utc>,
}

fn compute_sma_vec(closes: &[f64], period: usize) -> Vec<Option<f64>> {
    let p = period.max(1);
    let mut out = vec![None; closes.len()];
    let mut sum = 0.0;
    for i in 0..closes.len() {
        sum += closes[i];
        if i >= p {
            sum -= closes[i - p];
        }
        if i + 1 >= p {
            out[i] = Some(sum / p as f64);
        }
    }
    out
}

fn compute_ema_vec(closes: &[f64], period: usize) -> Vec<Option<f64>> {
    let p = period.max(1);
    let mut out = vec![None; closes.len()];
    if closes.len() < p {
        return out;
    }
    let k = 2.0 / (p as f64 + 1.0);
    let mut ema: f64 = closes[..p].iter().sum::<f64>() / p as f64;
    out[p - 1] = Some(ema);
    for i in p..closes.len() {
        ema = closes[i] * k + ema * (1.0 - k);
        out[i] = Some(ema);
    }
    out
}

fn compute_rsi_vec(closes: &[f64], period: usize) -> Vec<Option<f64>> {
    let p = period.max(2);
    let mut out = vec![None; closes.len()];
    if closes.len() <= p {
        return out;
    }
    let mut gain = 0.0;
    let mut loss = 0.0;
    for i in 1..=p {
        let diff = closes[i] - closes[i - 1];
        if diff >= 0.0 {
            gain += diff;
        } else {
            loss -= diff;
        }
    }
    let mut avg_gain = gain / p as f64;
    let mut avg_loss = loss / p as f64;
    out[p] = Some(if avg_loss == 0.0 { 100.0 } else { 100.0 - 100.0 / (1.0 + avg_gain / avg_loss) });
    for i in (p + 1)..closes.len() {
        let diff = closes[i] - closes[i - 1];
        let g = if diff > 0.0 { diff } else { 0.0 };
        let l = if diff < 0.0 { -diff } else { 0.0 };
        avg_gain = (avg_gain * (p - 1) as f64 + g) / p as f64;
        avg_loss = (avg_loss * (p - 1) as f64 + l) / p as f64;
        out[i] = Some(if avg_loss == 0.0 { 100.0 } else { 100.0 - 100.0 / (1.0 + avg_gain / avg_loss) });
    }
    out
}

fn compute_bb_vec(closes: &[f64], period: usize, mult: f64, band: &str) -> Vec<Option<f64>> {
    let p = period.max(2);
    let mut out = vec![None; closes.len()];
    if closes.len() < p {
        return out;
    }
    for i in (p - 1)..closes.len() {
        let slice = &closes[(i + 1 - p)..=i];
        let mean = slice.iter().sum::<f64>() / p as f64;
        let var = slice.iter().map(|x| (x - mean).powi(2)).sum::<f64>() / p as f64;
        let std = var.sqrt();
        out[i] = Some(match band {
            "upper" => mean + mult * std,
            "lower" => mean - mult * std,
            _ => mean,
        });
    }
    out
}

fn compute_vwap_vec(highs: &[f64], lows: &[f64], closes: &[f64], vols: &[f64]) -> Vec<Option<f64>> {
    let mut out = vec![None; closes.len()];
    let mut cpv = 0.0;
    let mut cvol = 0.0;
    for i in 0..closes.len() {
        let typ = (highs[i] + lows[i] + closes[i]) / 3.0;
        let v = if vols[i] > 0.0 { vols[i] } else { 1.0 };
        cpv += typ * v;
        cvol += v;
        out[i] = Some(cpv / cvol);
    }
    out
}

fn compute_supertrend_vec(
    highs: &[f64],
    lows: &[f64],
    closes: &[f64],
    period: usize,
    mult: f64,
) -> (Vec<Option<f64>>, Vec<bool>) {
    let p = period.max(2);
    let n = closes.len();
    let mut vals = vec![None; n];
    let mut bull = vec![true; n];
    if n <= p {
        return (vals, bull);
    }
    let mut tr = vec![0.0; n];
    for i in 0..n {
        tr[i] = if i == 0 {
            highs[i] - lows[i]
        } else {
            (highs[i] - lows[i])
                .max((highs[i] - closes[i - 1]).abs())
                .max((lows[i] - closes[i - 1]).abs())
        };
    }
    let mut atr = tr[..p].iter().sum::<f64>() / p as f64;
    let mut final_upper = 0.0;
    let mut final_lower = 0.0;
    let mut trend_up = true;
    for i in (p - 1)..n {
        if i > p - 1 {
            atr = (atr * (p - 1) as f64 + tr[i]) / p as f64;
        }
        let hl2 = (highs[i] + lows[i]) / 2.0;
        let bu = hl2 + mult * atr;
        let bl = hl2 - mult * atr;
        if i == p - 1 {
            final_upper = bu;
            final_lower = bl;
            trend_up = closes[i] >= hl2;
        } else {
            final_upper = if bu < final_upper || closes[i - 1] > final_upper { bu } else { final_upper };
            final_lower = if bl > final_lower || closes[i - 1] < final_lower { bl } else { final_lower };
            if trend_up && closes[i] < final_lower {
                trend_up = false;
            } else if !trend_up && closes[i] > final_upper {
                trend_up = true;
            }
        }
        bull[i] = trend_up;
        vals[i] = Some(if trend_up { final_lower } else { final_upper });
    }
    (vals, bull)
}

fn eval_operand(
    op: &OperandSpec,
    opens: &[f64],
    highs: &[f64],
    lows: &[f64],
    closes: &[f64],
    vols: &[f64],
) -> (Vec<Option<f64>>, Vec<bool>) {
    let n = closes.len();
    match op.kind.as_str() {
        "price" => {
            let s = match op.field.as_deref().unwrap_or("close") {
                "open" => opens,
                "high" => highs,
                "low" => lows,
                _ => closes,
            };
            (s.iter().map(|&v| Some(v)).collect(), vec![true; n])
        }
        "ema" => (compute_ema_vec(closes, op.period.unwrap_or(20)), vec![true; n]),
        "sma" => (compute_sma_vec(closes, op.period.unwrap_or(20)), vec![true; n]),
        "rsi" => (compute_rsi_vec(closes, op.period.unwrap_or(14)), vec![true; n]),
        "bb" => (
            compute_bb_vec(
                closes,
                op.period.unwrap_or(20),
                op.multiplier.unwrap_or(2.0),
                op.field.as_deref().unwrap_or("upper"),
            ),
            vec![true; n],
        ),
        "vwap" => (compute_vwap_vec(highs, lows, closes, vols), vec![true; n]),
        "supertrend" => compute_supertrend_vec(
            highs,
            lows,
            closes,
            op.period.unwrap_or(10),
            op.multiplier.unwrap_or(3.0),
        ),
        "volume" => (vols.iter().map(|&v| Some(v)).collect(), vec![true; n]),
        _ => (vec![Some(op.value.unwrap_or(0.0)); n], vec![true; n]),
    }
}

fn eval_group(
    grp: &ConditionGroup,
    opens: &[f64],
    highs: &[f64],
    lows: &[f64],
    closes: &[f64],
    vols: &[f64],
) -> Vec<bool> {
    let n = closes.len();
    if grp.rules.is_empty() {
        return vec![false; n];
    }
    let mut rule_results: Vec<Vec<bool>> = Vec::with_capacity(grp.rules.len());
    for rule in &grp.rules {
        let (l_vals, l_bull) = eval_operand(&rule.left, opens, highs, lows, closes, vols);
        let (r_vals, _) = rule
            .right
            .as_ref()
            .map(|r| eval_operand(r, opens, highs, lows, closes, vols))
            .unwrap_or_else(|| (vec![Some(0.0); n], vec![true; n]));
        let mut res = vec![false; n];
        for i in 1..n {
            res[i] = match rule.operator.as_str() {
                "is_bullish" => l_bull[i],
                "is_bearish" => !l_bull[i],
                "crosses_above" => match (l_vals[i - 1], r_vals[i - 1], l_vals[i], r_vals[i]) {
                    (Some(lp), Some(rp), Some(lc), Some(rc)) => lp <= rp && lc > rc,
                    _ => false,
                },
                "crosses_below" => match (l_vals[i - 1], r_vals[i - 1], l_vals[i], r_vals[i]) {
                    (Some(lp), Some(rp), Some(lc), Some(rc)) => lp >= rp && lc < rc,
                    _ => false,
                },
                "gt" => matches!((l_vals[i], r_vals[i]), (Some(lc), Some(rc)) if lc > rc),
                "lt" => matches!((l_vals[i], r_vals[i]), (Some(lc), Some(rc)) if lc < rc),
                "eq" => matches!((l_vals[i], r_vals[i]), (Some(lc), Some(rc)) if (lc - rc).abs() < 1e-6),
                _ => false,
            };
        }
        rule_results.push(res);
    }

    let mut out = vec![false; n];
    for i in 0..n {
        out[i] = if grp.gate == "ANY" {
            rule_results.iter().any(|r| r[i])
        } else {
            rule_results.iter().all(|r| r[i])
        };
    }
    out
}

pub async fn run_backtest_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<BacktestRequest>,
) -> Result<Json<BacktestResult>, (StatusCode, String)> {
    let scoped = resolve_scoped_account_id(&state, &headers, req.account_id).await?;
    let aid = scoped.ok_or((StatusCode::BAD_REQUEST, "account_id required".to_string()))?;
    authorize_account_access(&state, &headers, aid).await?;

    let limit = req.lookback_bars.unwrap_or(500).clamp(50, 2000);
    let mut candles = query_candles_before(
        &state.pool,
        SymbolId(req.symbol_id),
        &req.timeframe,
        limit,
        None,
    )
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    candles.sort_by_key(|c| c.time);

    if candles.len() < 10 {
        return Err((
            StatusCode::BAD_REQUEST,
            "Insufficient historical candles for backtest (need at least 10 bars)".to_string(),
        ));
    }

    let opens: Vec<f64> = candles.iter().map(|c| c.open.to_f64().unwrap_or(0.0)).collect();
    let highs: Vec<f64> = candles.iter().map(|c| c.high.to_f64().unwrap_or(0.0)).collect();
    let lows: Vec<f64> = candles.iter().map(|c| c.low.to_f64().unwrap_or(0.0)).collect();
    let closes: Vec<f64> = candles.iter().map(|c| c.close.to_f64().unwrap_or(0.0)).collect();
    let vols: Vec<f64> = candles.iter().map(|c| c.volume.to_f64().unwrap_or(0.0)).collect();

    let long_sig = eval_group(&req.entry_long, &opens, &highs, &lows, &closes, &vols);
    let short_sig = req
        .entry_short
        .as_ref()
        .map(|g| eval_group(g, &opens, &highs, &lows, &closes, &vols))
        .unwrap_or_else(|| vec![false; candles.len()]);
    let exit_sig = req
        .exit_rules
        .as_ref()
        .map(|g| eval_group(g, &opens, &highs, &lows, &closes, &vols))
        .unwrap_or_else(|| vec![false; candles.len()]);

    let init_cap = req.risk.initial_capital.max(1000.0);
    let mut equity = init_cap;
    let mut peak_eq = init_cap;
    let mut max_dd_pct = 0.0;
    let mut total_fees = 0.0;
    let slip_frac = req.cost.slippage_bps / 10000.0;
    let fee_frac = req.cost.fee_bps / 10000.0;

    let bh_start = closes[0].max(1e-8);
    let mut equity_curve = Vec::with_capacity(candles.len());
    let mut trades = Vec::new();

    struct OpenPos {
        dir: &'static str,
        entry_idx: usize,
        entry_px: f64,
        qty: f64,
        sl_px: Option<f64>,
        tp_px: Option<f64>,
        best_px: f64,
        worst_px: f64,
    }
    let mut pos: Option<OpenPos> = None;

    for i in 0..candles.len() {
        let bh_eq = init_cap * (closes[i] / bh_start);

        if let Some(mut p) = pos.take() {
            let is_long = p.dir == "LONG";
            p.best_px = if is_long { p.best_px.max(highs[i]) } else { p.best_px.min(lows[i]) };
            p.worst_px = if is_long { p.worst_px.min(lows[i]) } else { p.worst_px.max(highs[i]) };

            if req.risk.trailing_sl.unwrap_or(false)
                && let Some(sl_pct) = req.risk.stop_loss_pct
            {
                let trail = if is_long {
                    p.best_px * (1.0 - sl_pct / 100.0)
                } else {
                    p.best_px * (1.0 + sl_pct / 100.0)
                };
                p.sl_px = Some(match p.sl_px {
                    Some(cur) => if is_long { cur.max(trail) } else { cur.min(trail) },
                    None => trail,
                });
            }

            let mut exit_reason: Option<&str> = None;
            let mut raw_exit_px = closes[i];

            // Worst-case SL-first check
            if let Some(sl) = p.sl_px {
                if (is_long && lows[i] <= sl) || (!is_long && highs[i] >= sl) {
                    exit_reason = Some(if req.risk.trailing_sl.unwrap_or(false) { "TRAIL_SL" } else { "SL" });
                    raw_exit_px = sl;
                }
            }
            if exit_reason.is_none()
                && let Some(tp) = p.tp_px
                && ((is_long && highs[i] >= tp) || (!is_long && lows[i] <= tp))
            {
                exit_reason = Some("TP");
                raw_exit_px = tp;
            }
            if exit_reason.is_none() && exit_sig[i] {
                exit_reason = Some("SIGNAL");
                raw_exit_px = closes[i];
            }
            if exit_reason.is_none()
                && let Some(max_b) = req.risk.max_hold_bars
                && i - p.entry_idx >= max_b
            {
                exit_reason = Some("MAX_BARS");
                raw_exit_px = closes[i];
            }
            if exit_reason.is_none() && i == candles.len() - 1 {
                exit_reason = Some("EOD");
                raw_exit_px = closes[i];
            }

            if let Some(reason) = exit_reason {
                let exit_px = if is_long {
                    raw_exit_px * (1.0 - slip_frac)
                } else {
                    raw_exit_px * (1.0 + slip_frac)
                };
                let gross = if is_long {
                    (exit_px - p.entry_px) * p.qty
                } else {
                    (p.entry_px - exit_px) * p.qty
                };
                let fees = (p.entry_px * p.qty + exit_px * p.qty) * fee_frac;
                let net = gross - fees;
                equity += net;
                total_fees += fees;

                let ret_pct = if p.entry_px * p.qty > 0.0 {
                    net / (p.entry_px * p.qty) * 100.0
                } else {
                    0.0
                };
                let mfe_pct = if is_long {
                    (p.best_px - p.entry_px) / p.entry_px * 100.0
                } else {
                    (p.entry_px - p.best_px) / p.entry_px * 100.0
                };
                let mae_pct = if is_long {
                    (p.worst_px - p.entry_px) / p.entry_px * 100.0
                } else {
                    (p.entry_px - p.worst_px) / p.entry_px * 100.0
                };

                trades.push(BacktestTrade {
                    idx: trades.len() + 1,
                    direction: p.dir.to_string(),
                    entry_time: candles[p.entry_idx].time,
                    entry_price: p.entry_px,
                    exit_time: candles[i].time,
                    exit_price: exit_px,
                    qty: p.qty,
                    exit_reason: reason.to_string(),
                    gross_pnl: gross,
                    fees,
                    net_pnl: net,
                    return_pct: ret_pct,
                    mae_pct,
                    mfe_pct,
                    bars_held: i - p.entry_idx,
                });
            } else {
                pos = Some(p);
            }
        } else if i + 1 < candles.len() {
            let enter_long = long_sig[i];
            let enter_short = !enter_long && short_sig[i];
            if enter_long || enter_short {
                let is_long = enter_long;
                let entry_px = if is_long {
                    closes[i] * (1.0 + slip_frac)
                } else {
                    closes[i] * (1.0 - slip_frac)
                };
                let qty = match req.risk.sizing_mode.as_str() {
                    "pct_equity" => ((equity * (req.risk.sizing_value / 100.0)) / entry_px.max(1e-8)).max(1.0).floor(),
                    "risk_based" => {
                        let sl_pct = req.risk.stop_loss_pct.unwrap_or(1.0).max(0.1);
                        let risk_amt = equity * (req.risk.sizing_value / 100.0);
                        let per_unit_risk = entry_px * (sl_pct / 100.0);
                        (risk_amt / per_unit_risk.max(1e-8)).max(1.0).floor()
                    }
                    _ => req.risk.sizing_value.max(1.0),
                };
                let sl_px = req.risk.stop_loss_pct.map(|pct| {
                    if is_long { entry_px * (1.0 - pct / 100.0) } else { entry_px * (1.0 + pct / 100.0) }
                });
                let tp_px = req.risk.take_profit_pct.map(|pct| {
                    if is_long { entry_px * (1.0 + pct / 100.0) } else { entry_px * (1.0 - pct / 100.0) }
                });
                pos = Some(OpenPos {
                    dir: if is_long { "LONG" } else { "SHORT" },
                    entry_idx: i,
                    entry_px,
                    qty,
                    sl_px,
                    tp_px,
                    best_px: entry_px,
                    worst_px: entry_px,
                });
            }
        }

        peak_eq = peak_eq.max(equity);
        let dd_pct = if peak_eq > 0.0 { (equity - peak_eq) / peak_eq * 100.0 } else { 0.0 };
        if dd_pct < max_dd_pct {
            max_dd_pct = dd_pct;
        }
        equity_curve.push(BacktestEquityPoint {
            time: candles[i].time,
            strategy_equity: equity,
            buy_hold_equity: bh_eq,
            drawdown_pct: dd_pct,
        });
    }

    let wins: Vec<f64> = trades.iter().filter(|t| t.net_pnl >= 0.0).map(|t| t.net_pnl).collect();
    let losses: Vec<f64> = trades.iter().filter(|t| t.net_pnl < 0.0).map(|t| t.net_pnl.abs()).collect();
    let gross_w: f64 = wins.iter().sum();
    let gross_l: f64 = losses.iter().sum();
    let profit_factor = if gross_l > 0.0 { gross_w / gross_l } else if gross_w > 0.0 { 99.0 } else { 0.0 };
    let win_rate_pct = if !trades.is_empty() { wins.len() as f64 / trades.len() as f64 * 100.0 } else { 0.0 };
    let avg_w = if !wins.is_empty() { gross_w / wins.len() as f64 } else { 0.0 };
    let avg_l = if !losses.is_empty() { gross_l / losses.len() as f64 } else { 0.0 };
    let payoff_ratio = if avg_l > 0.0 { avg_w / avg_l } else if avg_w > 0.0 { 9.9 } else { 0.0 };

    let rets: Vec<f64> = trades.iter().map(|t| t.return_pct / 100.0).collect();
    let mean_r = if !rets.is_empty() { rets.iter().sum::<f64>() / rets.len() as f64 } else { 0.0 };
    let std_r = if rets.len() > 1 {
        (rets.iter().map(|r| (r - mean_r).powi(2)).sum::<f64>() / (rets.len() - 1) as f64).sqrt()
    } else {
        0.0
    };
    let down_r: Vec<f64> = rets.iter().copied().filter(|&r| r < 0.0).collect();
    let down_std = if down_r.len() > 1 {
        (down_r.iter().map(|r| r.powi(2)).sum::<f64>() / down_r.len() as f64).sqrt()
    } else {
        std_r
    };
    let sharpe_ratio = if std_r > 1e-8 { (mean_r / std_r) * (trades.len() as f64).sqrt() } else { 0.0 };
    let sortino_ratio = if down_std > 1e-8 { (mean_r / down_std) * (trades.len() as f64).sqrt() } else { 0.0 };

    let mut month_map: BTreeMap<(i32, u32), (f64, usize)> = BTreeMap::new();
    for t in &trades {
        let k = (t.exit_time.year(), t.exit_time.month());
        let e = month_map.entry(k).or_insert((0.0, 0));
        e.0 += t.net_pnl;
        e.1 += 1;
    }
    let monthly_returns: Vec<MonthlyReturnCell> = month_map
        .into_iter()
        .map(|((year, month), (net_pnl, count))| MonthlyReturnCell {
            year,
            month,
            net_pnl,
            return_pct: (net_pnl / init_cap) * 100.0,
            trades: count,
        })
        .collect();

    let net_return_pct = (equity - init_cap) / init_cap * 100.0;
    let buy_hold_return_pct = (closes[closes.len() - 1] - bh_start) / bh_start * 100.0;
    let run_id = Uuid::new_v4();

    let summary_json = serde_json::json!({
        "net_return_pct": net_return_pct,
        "sharpe_ratio": sharpe_ratio,
        "max_drawdown_pct": max_dd_pct,
        "total_trades": trades.len()
    });
    let _ = sqlx::query(
        "INSERT INTO backtest_runs (id, account_id, instrument_key, timeframe, summary_json) VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(run_id)
    .bind(aid)
    .bind(&req.instrument_key)
    .bind(&req.timeframe)
    .bind(summary_json)
    .execute(&state.pool)
    .await;

    Ok(Json(BacktestResult {
        run_id,
        bars_scanned: candles.len(),
        initial_capital: init_cap,
        final_equity: equity,
        net_return_pct,
        buy_hold_return_pct,
        sharpe_ratio,
        sortino_ratio,
        max_drawdown_pct: max_dd_pct,
        profit_factor,
        win_rate_pct,
        payoff_ratio,
        total_trades: trades.len(),
        total_fees,
        equity_curve,
        trades,
        monthly_returns,
        candles,
    }))
}

pub async fn list_strategies(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<StrategyListQuery>,
) -> Result<Json<Vec<SavedStrategyRow>>, (StatusCode, String)> {
    let scoped = resolve_scoped_account_id(&state, &headers, q.account_id).await?;
    let aid = scoped.ok_or((StatusCode::BAD_REQUEST, "account_id required".to_string()))?;
    authorize_account_access(&state, &headers, aid).await?;

    let rows = sqlx::query(
        "SELECT id, name, segment, spec_json, updated_at FROM backtest_strategies WHERE account_id = $1 ORDER BY updated_at DESC",
    )
    .bind(aid)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut out: Vec<SavedStrategyRow> = rows
        .into_iter()
        .map(|r| SavedStrategyRow {
            id: r.get("id"),
            name: r.get("name"),
            segment: r.get("segment"),
            spec_json: r.get("spec_json"),
            updated_at: r.get("updated_at"),
        })
        .collect();

    if let Some(seg) = q.segment.as_deref().filter(|s| !s.is_empty() && *s != "ALL") {
        out.retain(|s| s.segment.eq_ignore_ascii_case(seg));
    }

    Ok(Json(out))
}

pub async fn save_strategy(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<SaveStrategyBody>,
) -> Result<Json<SavedStrategyRow>, (StatusCode, String)> {
    let scoped = resolve_scoped_account_id(&state, &headers, body.account_id).await?;
    let aid = scoped.ok_or((StatusCode::BAD_REQUEST, "account_id required".to_string()))?;
    authorize_account_access(&state, &headers, aid).await?;

    let id = Uuid::new_v4();
    let row = sqlx::query(
        r#"
        INSERT INTO backtest_strategies (id, account_id, name, segment, spec_json, updated_at)
        VALUES ($1, $2, $3, $4, $5, NOW())
        RETURNING id, name, segment, spec_json, updated_at
        "#,
    )
    .bind(id)
    .bind(aid)
    .bind(&body.name)
    .bind(&body.segment)
    .bind(&body.spec_json)
    .fetch_one(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(SavedStrategyRow {
        id: row.get("id"),
        name: row.get("name"),
        segment: row.get("segment"),
        spec_json: row.get("spec_json"),
        updated_at: row.get("updated_at"),
    }))
}
