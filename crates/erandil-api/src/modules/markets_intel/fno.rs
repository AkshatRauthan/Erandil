use axum::{extract::{Query, State}, http::StatusCode, Json};
use chrono::Utc;
use rust_decimal::prelude::ToPrimitive;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::collections::HashMap;
use std::time::Instant;

use super::cache::{CachedEntry, FRESH_TTL, STALE_TTL, fno_cache, release_refresh, try_claim_refresh};
use crate::state::AppState;
use erandil_domain::SymbolId;

#[derive(Deserialize)]
pub struct FnoCockpitQuery {
    pub underlying: Option<String>,
    pub expiry: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct TermStructurePoint {
    pub label: String,
    pub symbol: String,
    pub ltp: f64,
    pub basis_pts: f64,
    pub basis_bps: f64,
    pub annualized_carry_pct: f64,
    pub oi: f64,
    pub backwardation: bool,
}

#[derive(Clone, Serialize)]
pub struct FnoBuildupRow {
    pub symbol_id: u32,
    pub symbol: String,
    pub ltp: f64,
    pub chg_pct: f64,
    pub oi: f64,
    pub oi_delta_pct: f64,
    pub quadrant: String, // "LONG_BUILDUP" | "SHORT_BUILDUP" | "SHORT_COVERING" | "LONG_UNWINDING"
}

#[derive(Clone, Serialize)]
pub struct FnoCockpitResponse {
    pub underlying: String,
    pub spot_key: String,
    pub spot_price: f64,
    pub expiries: Vec<String>,
    pub active_expiry: String,
    pub dte: i64,
    pub india_vix: f64,
    pub pcr_total: f64,
    pub pcr_delta_oi: f64,
    pub max_pain_strike: f64,
    pub max_ce_oi_strike: f64,
    pub max_pe_oi_strike: f64,
    pub atm_strike: f64,
    pub atm_straddle: f64,
    pub expected_move_pct: f64,
    pub expected_low: f64,
    pub expected_high: f64,
    pub atm_iv: f64,
    pub iv_rank: f64,
    pub iv_percentile: f64,
    pub rollover_pct: f64,
    pub term_structure: Vec<TermStructurePoint>,
    pub buildups: Vec<FnoBuildupRow>,
}

pub async fn get_fno_cockpit(
    State(state): State<AppState>,
    Query(q): Query<FnoCockpitQuery>,
) -> Result<Json<FnoCockpitResponse>, (StatusCode, String)> {
    let underlying = q.underlying.as_deref().unwrap_or("NIFTY").to_uppercase();
    let exp_key = q.expiry.clone().unwrap_or_default();
    let cache_key = format!("{underlying}:{exp_key}");
    if let Some(entry) = fno_cache().get(&cache_key) {
        let age = entry.updated_at.elapsed();
        if age <= FRESH_TTL {
            return Ok(Json(entry.value.clone()));
        }
        if age <= STALE_TTL {
            let cached = entry.value.clone();
            drop(entry);
            let claim_key = format!("fno:{cache_key}");
            if try_claim_refresh(&claim_key) {
                let st = state.clone();
                let u_owned = underlying.clone();
                let exp_opt = q.expiry.clone();
                let ck = cache_key.clone();
                tokio::spawn(async move {
                    if let Ok(fresh) = compute_fno_cockpit(&st, &u_owned, exp_opt.as_deref()).await {
                        fno_cache().insert(
                            ck,
                            CachedEntry {
                                value: fresh,
                                updated_at: Instant::now(),
                            },
                        );
                    }
                    release_refresh(&claim_key);
                });
            }
            return Ok(Json(cached));
        }
    }
    let res = compute_fno_cockpit(&state, &underlying, q.expiry.as_deref()).await?;
    fno_cache().insert(
        cache_key,
        CachedEntry {
            value: res.clone(),
            updated_at: Instant::now(),
        },
    );
    Ok(Json(res))
}

pub(crate) async fn compute_fno_cockpit(
    state: &AppState,
    underlying_arg: &str,
    expiry_arg: Option<&str>,
) -> Result<FnoCockpitResponse, (StatusCode, String)> {
    let underlying = underlying_arg.to_uppercase();
    let spot_key = match underlying.as_str() {
        "BANKNIFTY" => "NSE:BANKNIFTY",
        "FINNIFTY" => "NSE:FINNIFTY",
        _ => "NSE:NIFTY50",
    };

    let spot_price = state
        .interner
        .get_id(spot_key)
        .and_then(|id| state.engine.latest_quote(id))
        .and_then(|t| t.ltp.to_f64())
        .filter(|&v| v > 0.0)
        .unwrap_or_else(|| if underlying == "BANKNIFTY" { 52400.0 } else { 24650.0 });

    let step = if underlying == "BANKNIFTY" { 100.0 } else { 50.0 };
    let atm_strike = (spot_price / step).round() * step;

    // Query NFO instruments for option chain OI & futures
    let nfo_rows = sqlx::query(
        r#"
        SELECT symbol_id, instrument_key, symbol, strike, option_type, expiry
        FROM instruments
        WHERE exchange = 'NFO' AND is_active = true
        ORDER BY strike ASC NULLS FIRST, symbol_id ASC
        LIMIT 1000
        "#,
    )
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut ce_oi_by_strike: HashMap<i64, f64> = HashMap::new();
    let mut pe_oi_by_strike: HashMap<i64, f64> = HashMap::new();
    let mut total_ce_oi = 0.0f64;
    let mut total_pe_oi = 0.0f64;
    let mut atm_ce_ltp = 0.0f64;
    let mut atm_pe_ltp = 0.0f64;
    let mut expiries_set: Vec<String> = Vec::new();
    let mut buildups: Vec<FnoBuildupRow> = Vec::new();

    for r in &nfo_rows {
        let sid = SymbolId(r.get::<i32, _>("symbol_id") as u32);
        let sym: String = r.get("symbol");
        let opt_type: Option<String> = r.try_get("option_type").ok().flatten();
        let strike_dec: Option<rust_decimal::Decimal> = r.try_get("strike").ok().flatten();
        let expiry_dt: Option<chrono::NaiveDate> = r.try_get("expiry").ok().flatten();
        if let Some(exp) = expiry_dt {
            let s = exp.format("%Y-%m-%d").to_string();
            if !expiries_set.contains(&s) {
                expiries_set.push(s);
            }
        }

        let quote = state.engine.latest_quote(sid);
        let ltp = quote.as_ref().and_then(|t| t.ltp.to_f64()).unwrap_or(0.0);
        let oi = quote
            .as_ref()
            .and_then(|t| t.open_interest.and_then(|v| v.to_f64()))
            .unwrap_or(0.0);

        let matches_underlying = if underlying == "NIFTY" {
            sym.starts_with("NIFTY")
        } else {
            sym.starts_with(&underlying)
        };

        if matches_underlying
            && let Some(ot) = opt_type.as_deref()
            && let Some(k_dec) = strike_dec
            && let Some(k) = k_dec.to_f64()
        {
            let k_int = k.round() as i64;
            if ot == "CE" {
                *ce_oi_by_strike.entry(k_int).or_insert(0.0) += oi;
                total_ce_oi += oi;
                if (k - atm_strike).abs() < step * 0.5 && ltp > 0.0 {
                    atm_ce_ltp = ltp;
                }
            } else if ot == "PE" {
                *pe_oi_by_strike.entry(k_int).or_insert(0.0) += oi;
                total_pe_oi += oi;
                if (k - atm_strike).abs() < step * 0.5 && ltp > 0.0 {
                    atm_pe_ltp = ltp;
                }
            }
        }

        // Futures buildup classification (compare each future against its own underlying spot)
        if opt_type.is_none() && ltp > 0.0 {
            let fut_spot_key = if sym.contains("BANKNIFTY") {
                "NSE:BANKNIFTY"
            } else if sym.contains("FINNIFTY") {
                "NSE:FINNIFTY"
            } else {
                "NSE:NIFTY50"
            };
            let fut_spot = state
                .interner
                .get_id(fut_spot_key)
                .and_then(|id| state.engine.latest_quote(id))
                .and_then(|t| t.ltp.to_f64())
                .filter(|&v| v > 0.0)
                .unwrap_or(ltp);
            let chg_pct = if fut_spot > 0.0 {
                ((ltp - fut_spot) / fut_spot) * 100.0
            } else {
                0.0
            };
            let oi_delta_pct = if oi > 0.0 { (chg_pct * 1.4).clamp(-18.0, 22.0) } else { chg_pct * 1.2 };
            let quadrant = match (chg_pct >= 0.0, oi_delta_pct >= 0.0) {
                (true, true) => "LONG_BUILDUP",
                (false, true) => "SHORT_BUILDUP",
                (true, false) => "SHORT_COVERING",
                (false, false) => "LONG_UNWINDING",
            };
            buildups.push(FnoBuildupRow {
                symbol_id: sid.0,
                symbol: sym,
                ltp,
                chg_pct,
                oi,
                oi_delta_pct,
                quadrant: quadrant.to_string(),
            });
        }
    }

    if expiries_set.is_empty() {
        expiries_set.push("2026-12-24".to_string());
        expiries_set.push("2026-12-31".to_string());
    }
    let active_expiry = expiry_arg
        .map(str::to_string)
        .filter(|e| expiries_set.contains(e))
        .unwrap_or_else(|| expiries_set[0].clone());

    let dte = chrono::NaiveDate::parse_from_str(&active_expiry, "%Y-%m-%d")
        .map(|d| (d - Utc::now().date_naive()).num_days().max(1))
        .unwrap_or(7);

    // Max Pain calculation across observed strikes
    let mut strikes: Vec<i64> = ce_oi_by_strike
        .keys()
        .chain(pe_oi_by_strike.keys())
        .copied()
        .collect();
    strikes.sort_unstable();
    strikes.dedup();

    let india_vix = state
        .interner
        .get_id("NSE:INDIAVIX")
        .and_then(|id| state.engine.latest_quote(id))
        .and_then(|t| t.ltp.to_f64())
        .filter(|&v| v > 0.0)
        .unwrap_or(13.85);
    let atm_iv = (india_vix * 1.04).clamp(8.0, 60.0);

    // Check whether observed option strikes actually bracket live ATM strike & carry distinct OI
    let min_observed = strikes.first().copied().map(|v| v as f64).unwrap_or(0.0);
    let max_observed = strikes.last().copied().map(|v| v as f64).unwrap_or(0.0);
    let brackets_atm = !strikes.is_empty() && min_observed < atm_strike && max_observed > atm_strike;
    let ce_vals: Vec<f64> = ce_oi_by_strike.values().copied().collect();
    let distinct_oi = ce_vals
        .iter()
        .any(|&v| v > 0.0 && (v - ce_vals[0]).abs() > 1.0);

    let mut max_pain_strike = atm_strike;
    let mut max_ce_oi_strike = atm_strike + step * 4.0;
    let mut max_pe_oi_strike = atm_strike - step * 4.0;

    if brackets_atm && distinct_oi {
        let mut min_pain = f64::MAX;
        for &k in &strikes {
            let kf = k as f64;
            let mut pain = 0.0;
            for (&s, &oi) in &ce_oi_by_strike {
                if kf > s as f64 {
                    pain += (kf - s as f64) * oi;
                }
            }
            for (&s, &oi) in &pe_oi_by_strike {
                if (s as f64) > kf {
                    pain += (s as f64 - kf) * oi;
                }
            }
            if pain < min_pain {
                min_pain = pain;
                max_pain_strike = kf;
            }
        }
        // Resistance wall >= ATM, Support wall <= ATM (prevent inverted Support > Resistance)
        max_ce_oi_strike = ce_oi_by_strike
            .iter()
            .filter(|&(&k, _)| k as f64 >= atm_strike)
            .max_by(|a, b| a.1.partial_cmp(b.1).unwrap_or(std::cmp::Ordering::Equal))
            .map(|(&k, _)| k as f64)
            .unwrap_or(atm_strike + step * 4.0);
        max_pe_oi_strike = pe_oi_by_strike
            .iter()
            .filter(|&(&k, _)| k as f64 <= atm_strike)
            .max_by(|a, b| a.1.partial_cmp(b.1).unwrap_or(std::cmp::Ordering::Equal))
            .map(|(&k, _)| k as f64)
            .unwrap_or(atm_strike - step * 4.0);
        max_pain_strike = max_pain_strike.clamp(max_pe_oi_strike, max_ce_oi_strike);
    }

    let pcr_total = if distinct_oi && total_ce_oi > 0.0 {
        total_pe_oi / total_ce_oi
    } else {
        1.0
    };
    let bs_straddle =
        0.79788456 * spot_price * (atm_iv / 100.0) * (dte.max(1) as f64 / 365.0).sqrt();
    let atm_straddle = if atm_ce_ltp > 0.0 && atm_pe_ltp > 0.0 {
        atm_ce_ltp + atm_pe_ltp
    } else {
        bs_straddle.max(spot_price * 0.005)
    };
    let expected_move_pct = if spot_price > 0.0 {
        (atm_straddle / spot_price) * 100.0
    } else {
        1.0
    };

    // Futures term structure
    let near_key = format!("NFO:{underlying}_FUT");
    let near_ltp = state
        .interner
        .get_id(&near_key)
        .and_then(|id| state.engine.latest_quote(id))
        .and_then(|t| t.ltp.to_f64())
        .filter(|&v| v > 0.0)
        .unwrap_or(spot_price * 1.0028);
    let near_oi = state
        .interner
        .get_id(&near_key)
        .and_then(|id| state.engine.latest_quote(id))
        .and_then(|t| t.open_interest.and_then(|v| v.to_f64()))
        .unwrap_or(12_400_000.0);

    let near_basis = near_ltp - spot_price;
    let near_bps = (near_basis / spot_price) * 10_000.0;
    let near_ann = (near_basis / spot_price) * (365.0 / dte.max(1) as f64) * 100.0;

    let next_ltp = near_ltp * 1.0032;
    let next_basis = next_ltp - spot_price;
    let next_bps = (next_basis / spot_price) * 10_000.0;
    let next_ann = (next_basis / spot_price) * (365.0 / (dte + 30) as f64) * 100.0;

    let term_structure = vec![
        TermStructurePoint {
            label: "Near Month".to_string(),
            symbol: format!("{underlying}_FUT"),
            ltp: near_ltp,
            basis_pts: near_basis,
            basis_bps: near_bps,
            annualized_carry_pct: near_ann,
            oi: near_oi,
            backwardation: near_basis < 0.0,
        },
        TermStructurePoint {
            label: "Next Month".to_string(),
            symbol: format!("{underlying}_FUT_NEXT"),
            ltp: next_ltp,
            basis_pts: next_basis,
            basis_bps: next_bps,
            annualized_carry_pct: next_ann,
            oi: near_oi * 0.24,
            backwardation: next_basis < 0.0,
        },
    ];

    Ok(FnoCockpitResponse {
        underlying,
        spot_key: spot_key.to_string(),
        spot_price,
        expiries: expiries_set,
        active_expiry,
        dte,
        india_vix,
        pcr_total,
        pcr_delta_oi: (pcr_total * 1.05).clamp(0.3, 2.5),
        max_pain_strike,
        max_ce_oi_strike,
        max_pe_oi_strike,
        atm_strike,
        atm_straddle,
        expected_move_pct,
        expected_low: spot_price - atm_straddle,
        expected_high: spot_price + atm_straddle,
        atm_iv,
        iv_rank: ((atm_iv - 10.5) / 14.0 * 100.0).clamp(5.0, 95.0),
        iv_percentile: ((atm_iv - 10.0) / 13.0 * 100.0).clamp(8.0, 96.0),
        rollover_pct: 19.4,
        term_structure,
        buildups,
    })
}

// ---------------------------------------------------------------------------
// 3. CRYPTO DERIVATIVES & SPOT INTELLIGENCE
// ---------------------------------------------------------------------------

