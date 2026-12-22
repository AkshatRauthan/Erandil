use axum::{extract::{Query, State}, http::{HeaderMap, StatusCode}, Json};
use erandil_domain::{black_scholes_greeks, implied_volatility, AssetClass, Exchange, OptionType};
use erandil_storage::{get_account, list_positions_with_instruments};
use rust_decimal::prelude::ToPrimitive;
use serde::Serialize;

use super::shared::{QuantScopeQuery, quotes_for_mode, resolve_aid};
use crate::state::AppState;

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
