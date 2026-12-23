use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
};
use chrono::{DateTime, Utc};
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::collections::HashMap;
use uuid::Uuid;

use crate::daemons::fx::{
    SUPPORTED_BASELINES, fx_market_status, get_cross_rate_asof, get_cross_rate_live,
    get_live_rate_per_usd,
};
use crate::middleware::auth::optional_bearer_user_id;
use crate::modules::journal::handlers::load_enriched_trades;
use crate::state::AppState;

// ---------------------------------------------------------------------------
// Public live FX rates endpoint
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct FxRateItem {
    pub currency: String,
    pub rate_per_usd: f64,
    pub source: String,
    pub is_stale: bool,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FxRatesResponse {
    pub base: &'static str,
    pub market_status: &'static str,
    pub as_of: DateTime<Utc>,
    pub rates: Vec<FxRateItem>,
}

pub async fn get_fx_rates() -> Json<FxRatesResponse> {
    let now = Utc::now();
    let mut rates = Vec::new();
    for cur in ["INR", "EUR", "GBP", "AED", "SGD", "JPY", "USDT"] {
        let spot = get_live_rate_per_usd(cur);
        rates.push(FxRateItem {
            currency: cur.to_string(),
            rate_per_usd: spot.rate_per_usd,
            source: spot.source,
            is_stale: spot.is_stale,
            updated_at: spot.updated_at,
        });
    }
    Json(FxRatesResponse {
        base: "USD",
        market_status: fx_market_status(now),
        as_of: now,
        rates,
    })
}

// ---------------------------------------------------------------------------
// Exact FX return decomposition (pure math)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Serialize)]
pub struct FxDecomposition {
    pub asset_return_pct: f64,
    pub fx_return_pct: f64,
    pub cross_term_pct: f64,
    pub net_home_return_pct: f64,
    pub asset_pnl_home: f64,
    pub principal_fx_home: f64,
    pub cross_term_home: f64,
    pub net_home_pnl: f64,
}

/// Decomposes a foreign position entered with value `v0` at `fx0` and exited/marked at `v1` at `fx1`
/// using direct quotes (`fx = units of home currency per 1 unit of foreign currency`).
pub fn decompose_fx_return(v0: f64, v1: f64, fx0: f64, fx1: f64) -> FxDecomposition {
    let asset_pnl_home = (v1 - v0) * fx0;
    let principal_fx_home = v0 * (fx1 - fx0);
    let cross_term_home = (v1 - v0) * (fx1 - fx0);
    let net_home_pnl = v1 * fx1 - v0 * fx0;

    let r_asset = if v0.abs() > 1e-9 { (v1 - v0) / v0 } else { 0.0 };
    let r_fx = if fx0.abs() > 1e-9 { (fx1 - fx0) / fx0 } else { 0.0 };
    let cross = r_asset * r_fx;
    let r_home = r_asset + r_fx + cross;

    FxDecomposition {
        asset_return_pct: r_asset * 100.0,
        fx_return_pct: r_fx * 100.0,
        cross_term_pct: cross * 100.0,
        net_home_return_pct: r_home * 100.0,
        asset_pnl_home,
        principal_fx_home,
        cross_term_home,
        net_home_pnl,
    }
}

// ---------------------------------------------------------------------------
// FX Attribution API
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct FxAttributionQuery {
    pub mode: Option<String>,
    pub baseline: Option<String>,
    pub usdt_mode: Option<String>,
    pub days: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CurrencyFxBreakdown {
    pub currency: String,
    pub native_equity: f64,
    pub native_initial: f64,
    pub live_fx_to_baseline: f64,
    pub start_fx_to_baseline: f64,
    pub home_equity_now: f64,
    pub asset_pnl_home: f64,
    pub principal_fx_home: f64,
    pub cross_term_home: f64,
    pub idle_cash_fx_home: f64,
    pub net_home_pnl: f64,
    pub is_foreign: bool,
    pub is_stale: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct FxAttributionResponse {
    pub mode: String,
    pub baseline_currency: String,
    pub usdt_mode: String,
    pub market_status: &'static str,
    pub lookback_days: i64,
    pub total_nav_home: f64,
    pub total_initial_home: f64,
    pub asset_pnl_home: f64,
    pub principal_fx_home: f64,
    pub cross_term_home: f64,
    pub idle_cash_fx_home: f64,
    pub net_home_pnl: f64,
    pub asset_return_pct: f64,
    pub fx_return_pct: f64,
    pub cross_term_pct: f64,
    pub idle_cash_fx_pct: f64,
    pub net_home_return_pct: f64,
    pub net_foreign_exposure_home: f64,
    pub foreign_nav_share_pct: f64,
    pub fx_sensitivity_1pct_home: f64,
    pub usdt_usd_peg: f64,
    pub insight: String,
    pub currencies: Vec<CurrencyFxBreakdown>,
}

pub async fn get_fx_attribution(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<FxAttributionQuery>,
) -> Result<Json<FxAttributionResponse>, (StatusCode, String)> {
    let uid: Uuid = match optional_bearer_user_id(&headers, &state)? {
        Some(id) => id,
        None => sqlx::query_scalar("SELECT user_id FROM trading_accounts ORDER BY updated_at DESC LIMIT 1")
            .fetch_optional(&state.pool)
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            .ok_or((StatusCode::NOT_FOUND, "no trading accounts found".to_string()))?,
    };

    let urow = sqlx::query("SELECT reporting_currency, fx_usdt_mode FROM users WHERE id = $1")
        .bind(uid)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten();

    let saved_base: String = urow
        .as_ref()
        .map(|r| r.get("reporting_currency"))
        .unwrap_or_else(|| "INR".to_string());
    let saved_usdt_mode: String = urow
        .as_ref()
        .map(|r| r.get("fx_usdt_mode"))
        .unwrap_or_else(|| "LIVE_PEG".to_string());

    let baseline = q
        .baseline
        .as_deref()
        .map(|s| s.trim().to_uppercase())
        .filter(|s| SUPPORTED_BASELINES.contains(&s.as_str()))
        .unwrap_or(saved_base);

    let usdt_mode = match q.usdt_mode.as_deref().map(|s| s.trim().to_uppercase()).as_deref() {
        Some("PARITY") => "PARITY".to_string(),
        Some("LIVE_PEG") => "LIVE_PEG".to_string(),
        _ => saved_usdt_mode,
    };

    let mode = match q.mode.as_deref().unwrap_or("LIVE_PAPER").trim().to_uppercase().as_str() {
        "REPLAY_SANDBOX" | "REPLAY" => "REPLAY_SANDBOX",
        _ => "LIVE_PAPER",
    };

    let days = q.days.unwrap_or(30).clamp(1, 365);
    let now = Utc::now();
    let period_start = now - chrono::TimeDelta::days(days);

    let rows = sqlx::query(
        r#"
        SELECT id, currency, initial_capital, available_cash, blocked_margin
        FROM trading_accounts
        WHERE user_id = $1 AND mode = $2
        ORDER BY currency ASC
        "#,
    )
    .bind(uid)
    .bind(mode)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut cur_map: HashMap<String, (f64, f64, f64, f64)> = HashMap::new(); // (init, eq, avail, realized)
    for r in rows {
        let id: Uuid = r.get("id");
        let cur: String = r.get("currency");
        let init = r.get::<Decimal, _>("initial_capital").to_f64().unwrap_or(0.0);
        let avail = r.get::<Decimal, _>("available_cash").to_f64().unwrap_or(0.0);
        let margin = r.get::<Decimal, _>("blocked_margin").to_f64().unwrap_or(0.0);
        let eq = avail + margin;
        let trades = load_enriched_trades(&state, id).await.unwrap_or_default();
        let realized: f64 = trades
            .iter()
            .filter(|t| t.closed_at >= period_start)
            .map(|t| t.net_pnl.to_f64().unwrap_or(0.0))
            .sum();
        let e = cur_map.entry(cur).or_insert((0.0, 0.0, 0.0, 0.0));
        e.0 += init;
        e.1 += eq;
        e.2 += avail;
        e.3 += realized;
    }

    let mut currencies = Vec::new();
    let mut total_nav_home = 0.0;
    let mut total_initial_home = 0.0;
    let mut total_asset_pnl = 0.0;
    let mut total_principal_fx = 0.0;
    let mut total_cross_term = 0.0;
    let mut total_idle_cash_fx = 0.0;
    let mut net_foreign_exposure_home = 0.0;

    for cur in ["INR", "USD", "USDT"] {
        let Some(&(init, eq, avail, _realized)) = cur_map.get(cur) else {
            continue;
        };
        let is_foreign = cur != baseline;
        let (fx_now, is_stale) = get_cross_rate_live(cur, &baseline, &usdt_mode);
        let (fx_start, _) = get_cross_rate_asof(&state.pool, period_start, cur, &baseline, &usdt_mode).await;

        let decomp = decompose_fx_return(init, eq, fx_start, fx_now);
        // Idle cash FX is isolated so traders see how uninvested foreign cash moved
        let idle_cash_fx_home = if is_foreign {
            avail * (fx_now - fx_start)
        } else {
            0.0
        };
        let deployed_fx_home = decomp.principal_fx_home - idle_cash_fx_home;
        let home_equity_now = eq * fx_now;

        total_nav_home += home_equity_now;
        total_initial_home += init * fx_start;
        total_asset_pnl += decomp.asset_pnl_home;
        total_principal_fx += deployed_fx_home;
        total_cross_term += decomp.cross_term_home;
        total_idle_cash_fx += idle_cash_fx_home;
        if is_foreign {
            net_foreign_exposure_home += home_equity_now;
        }

        currencies.push(CurrencyFxBreakdown {
            currency: cur.to_string(),
            native_equity: eq,
            native_initial: init,
            live_fx_to_baseline: fx_now,
            start_fx_to_baseline: fx_start,
            home_equity_now,
            asset_pnl_home: decomp.asset_pnl_home,
            principal_fx_home: deployed_fx_home,
            cross_term_home: decomp.cross_term_home,
            idle_cash_fx_home,
            net_home_pnl: decomp.net_home_pnl,
            is_foreign,
            is_stale,
        });
    }

    let net_home_pnl = total_asset_pnl + total_principal_fx + total_cross_term + total_idle_cash_fx;
    let denom = if total_initial_home.abs() > 1e-6 {
        total_initial_home
    } else {
        1.0
    };
    let asset_return_pct = total_asset_pnl / denom * 100.0;
    let fx_return_pct = total_principal_fx / denom * 100.0;
    let cross_term_pct = total_cross_term / denom * 100.0;
    let idle_cash_fx_pct = total_idle_cash_fx / denom * 100.0;
    let net_home_return_pct = net_home_pnl / denom * 100.0;
    let foreign_nav_share_pct = if total_nav_home > 0.0 {
        net_foreign_exposure_home / total_nav_home * 100.0
    } else {
        0.0
    };
    let fx_sensitivity_1pct_home = net_foreign_exposure_home * 0.01;
    let usdt_spot = get_live_rate_per_usd("USDT");
    let usdt_usd_peg = if usdt_spot.rate_per_usd > 0.0 {
        1.0 / usdt_spot.rate_per_usd
    } else {
        1.0
    };

    let total_fx_all = total_principal_fx + total_cross_term + total_idle_cash_fx;
    let insight = if total_fx_all.abs() < 1.0 {
        format!("FX impact over the last {days}d was negligible relative to your {baseline} baseline.")
    } else if total_fx_all > 0.0 {
        format!(
            "FX tailwind added {:.2}% to your {baseline}-denominated net return over the last {days}d.",
            total_fx_all / denom * 100.0
        )
    } else {
        format!(
            "FX headwind subtracted {:.2}% from your {baseline}-denominated net return over the last {days}d.",
            total_fx_all.abs() / denom * 100.0
        )
    };

    Ok(Json(FxAttributionResponse {
        mode: mode.to_string(),
        baseline_currency: baseline,
        usdt_mode,
        market_status: fx_market_status(now),
        lookback_days: days,
        total_nav_home,
        total_initial_home,
        asset_pnl_home: total_asset_pnl,
        principal_fx_home: total_principal_fx,
        cross_term_home: total_cross_term,
        idle_cash_fx_home: total_idle_cash_fx,
        net_home_pnl,
        asset_return_pct,
        fx_return_pct,
        cross_term_pct,
        idle_cash_fx_pct,
        net_home_return_pct,
        net_foreign_exposure_home,
        foreign_nav_share_pct,
        fx_sensitivity_1pct_home,
        usdt_usd_peg,
        insight,
        currencies,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fx_decomposition_matches_exact_multiplicative_math() {
        // +10% asset, -10% FX => -1.0% home return (0.10 - 0.10 - 0.01 = -0.01)
        let d = decompose_fx_return(1000.0, 1100.0, 90.0, 81.0);
        assert!((d.asset_return_pct - 10.0).abs() < 1e-6);
        assert!((d.fx_return_pct - (-10.0)).abs() < 1e-6);
        assert!((d.cross_term_pct - (-1.0)).abs() < 1e-6);
        assert!((d.net_home_return_pct - (-1.0)).abs() < 1e-6);
        // Monetary waterfall sums exactly to V1*FX1 - V0*FX0
        let sum = d.asset_pnl_home + d.principal_fx_home + d.cross_term_home;
        assert!((sum - d.net_home_pnl).abs() < 1e-6);

        // +10% asset, +10% FX => +21.0% home return
        let d2 = decompose_fx_return(1000.0, 1100.0, 90.0, 99.0);
        assert!((d2.net_home_return_pct - 21.0).abs() < 1e-6);
    }
}
