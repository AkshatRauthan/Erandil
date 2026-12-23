use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
};
use chrono::{DateTime, TimeDelta, Utc};
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::collections::HashMap;
use uuid::Uuid;

use super::shared::{normalize_mode, resolve_user_id_for_profile};
use crate::daemons::fx::{
    fx_market_status, get_cross_rate_live, get_live_rate_per_usd, is_supported_currency,
};
use crate::state::AppState;

const MATRIX_CANDIDATES: &[&str] = &["INR", "USD", "EUR", "GBP", "CHF", "SGD", "JPY"];

#[derive(Deserialize)]
pub struct FxMacroQuery {
    pub baseline: Option<String>,
    pub horizon: Option<String>,
    pub mode: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CrossMatrixCell {
    pub base: String,
    pub quote: String,
    pub spot: f64,
    pub prev_spot: f64,
    pub change_pct: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct UsdtPegInfo {
    pub usdt_to_usd: f64,
    pub basis_bps: f64,
    pub min_30d: f64,
    pub max_30d: f64,
    pub mode: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct StrengthPoint {
    pub ts: i64,
    pub index: f64,
    pub spot_vs_baseline: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct CurrencyStrengthSeries {
    pub currency: String,
    pub latest_index: f64,
    pub points: Vec<StrengthPoint>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AccountExposureItem {
    pub account_id: Uuid,
    pub label: String,
    pub currency: String,
    pub native_equity: f64,
    pub spot_to_baseline: f64,
    pub baseline_equity: f64,
    pub is_foreign: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct FxMacroResponse {
    pub baseline: String,
    pub horizon: String,
    pub fx_market_status: &'static str,
    pub as_of: DateTime<Utc>,
    pub currencies: Vec<String>,
    pub matrix: Vec<CrossMatrixCell>,
    pub usdt_peg: UsdtPegInfo,
    pub strength_series: Vec<CurrencyStrengthSeries>,
    pub account_exposures: Vec<AccountExposureItem>,
}

pub fn cross_rate(rate_base_per_usd: f64, rate_quote_per_usd: f64) -> f64 {
    if rate_base_per_usd > 0.0 {
        rate_quote_per_usd / rate_base_per_usd
    } else {
        1.0
    }
}

pub fn index_from_base(spot_now: f64, spot_start: f64) -> f64 {
    if spot_start > 0.0 {
        100.0 * (spot_now / spot_start)
    } else {
        100.0
    }
}

fn horizon_spec(raw: Option<&str>) -> (&'static str, TimeDelta, &'static str) {
    match raw.unwrap_or("1M").trim().to_uppercase().as_str() {
        "1D" => ("1D", TimeDelta::days(2), "15 minutes"),
        "1W" => ("1W", TimeDelta::days(7), "2 hours"),
        "3M" => ("3M", TimeDelta::days(90), "1 day"),
        "1Y" => ("1Y", TimeDelta::days(365), "3 days"),
        _ => ("1M", TimeDelta::days(30), "1 day"),
    }
}

pub async fn get_fx_macro(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<FxMacroQuery>,
) -> Result<Json<FxMacroResponse>, (StatusCode, String)> {
    let uid = resolve_user_id_for_profile(&state, &headers).await?;
    let mode = normalize_mode(q.mode.as_deref());
    let (horizon, lookback, bucket) = horizon_spec(q.horizon.as_deref());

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
    let usdt_mode: String = urow
        .as_ref()
        .map(|r| r.get("fx_usdt_mode"))
        .unwrap_or_else(|| "LIVE_PEG".to_string());

    let baseline = q
        .baseline
        .as_deref()
        .map(|s| s.trim().to_uppercase())
        .filter(|s| is_supported_currency(s))
        .unwrap_or(saved_base);

    let now = Utc::now();
    let since = now - lookback;

    // Select 7 live major currencies for matrix (always include baseline if supported)
    let mut currencies: Vec<String> = MATRIX_CANDIDATES
        .iter()
        .map(|s| s.to_string())
        .collect();
    if !currencies.contains(&baseline) {
        currencies.pop();
        currencies.insert(0, baseline.clone());
    }

    // Current live rates per USD
    let mut spot_per_usd: HashMap<String, f64> = HashMap::new();
    for cur in currencies.iter().chain(["USDT".to_string()].iter()) {
        spot_per_usd.insert(cur.clone(), get_live_rate_per_usd(cur).rate_per_usd);
    }

    // Fetch historical bucketed series in a single TimescaleDB query
    let sql = format!(
        r#"
        SELECT time_bucket('{bucket}'::interval, ts) AS bts,
               currency,
               AVG(rate_per_usd)::double precision AS rate
        FROM fx_rates_history
        WHERE ts >= $1
          AND currency = ANY($2)
        GROUP BY bts, currency
        ORDER BY bts ASC
        "#
    );
    let mut query_curs = currencies.clone();
    query_curs.push("USDT".to_string());

    let rows = sqlx::query(&sql)
        .bind(since)
        .bind(&query_curs)
        .fetch_all(&state.pool)
        .await
        .unwrap_or_default();

    let mut series_per_usd: HashMap<String, Vec<(i64, f64)>> = HashMap::new();
    for r in rows {
        let ts: DateTime<Utc> = r.get("bts");
        let cur: String = r.get("currency");
        let rate: f64 = r.get("rate");
        if rate > 0.0 {
            series_per_usd
                .entry(cur)
                .or_default()
                .push((ts.timestamp(), rate));
        }
    }

    // Helper: rate_per_usd at horizon start (or live fallback)
    let start_per_usd = |cur: &str| -> f64 {
        if cur == "USD" {
            return 1.0;
        }
        series_per_usd
            .get(cur)
            .and_then(|v| v.first().map(|(_, r)| *r))
            .unwrap_or_else(|| spot_per_usd.get(cur).copied().unwrap_or(1.0))
    };

    // Build 7x7 cross-rate matrix
    let mut matrix = Vec::with_capacity(currencies.len() * currencies.len());
    for b in &currencies {
        let b_now = spot_per_usd.get(b).copied().unwrap_or(1.0);
        let b_prev = start_per_usd(b);
        for qt in &currencies {
            let q_now = spot_per_usd.get(qt).copied().unwrap_or(1.0);
            let q_prev = start_per_usd(qt);
            let spot = cross_rate(b_now, q_now);
            let prev = cross_rate(b_prev, q_prev);
            let chg = if b == qt {
                0.0
            } else if prev > 0.0 {
                (spot / prev - 1.0) * 100.0
            } else {
                0.0
            };
            matrix.push(CrossMatrixCell {
                base: b.clone(),
                quote: qt.clone(),
                spot,
                prev_spot: prev,
                change_pct: chg,
            });
        }
    }

    // Build indexed-to-100 strength series vs baseline for every other currency
    let base_series_map: HashMap<i64, f64> = if baseline == "USD" {
        HashMap::new()
    } else {
        series_per_usd
            .get(&baseline)
            .map(|v| v.iter().copied().collect())
            .unwrap_or_default()
    };
    let base_now = spot_per_usd.get(&baseline).copied().unwrap_or(1.0);
    let base_start = start_per_usd(&baseline);

    let mut strength_series = Vec::new();
    for cur in currencies.iter().filter(|c| *c != &baseline) {
        let cur_pts = if cur == "USD" {
            // Mirror timestamps from baseline (or any available currency)
            let ref_pts = base_series_map
                .iter()
                .map(|(t, _)| (*t, 1.0))
                .collect::<Vec<_>>();
            let mut sorted = ref_pts;
            sorted.sort_by_key(|(t, _)| *t);
            sorted
        } else {
            series_per_usd.get(cur).cloned().unwrap_or_default()
        };

        let mut points = Vec::new();
        let mut first_spot: Option<f64> = None;
        for (ts, r_cur) in cur_pts {
            let r_base = if baseline == "USD" {
                1.0
            } else {
                base_series_map.get(&ts).copied().unwrap_or(base_now)
            };
            let spot_vs_base = cross_rate(r_cur, r_base);
            let anchor = *first_spot.get_or_insert(spot_vs_base);
            points.push(StrengthPoint {
                ts,
                index: index_from_base(spot_vs_base, anchor),
                spot_vs_baseline: spot_vs_base,
            });
        }

        let live_spot = cross_rate(spot_per_usd.get(cur).copied().unwrap_or(1.0), base_now);
        let fallback_anchor = cross_rate(start_per_usd(cur), base_start);
        let latest_index = points
            .last()
            .map(|p| p.index)
            .unwrap_or_else(|| index_from_base(live_spot, fallback_anchor));

        strength_series.push(CurrencyStrengthSeries {
            currency: cur.clone(),
            latest_index,
            points,
        });
    }

    // USDT/USD Peg & 30d min/max
    let usdt_r = spot_per_usd.get("USDT").copied().unwrap_or(1.0);
    let usdt_to_usd = if usdt_r > 0.0 { 1.0 / usdt_r } else { 1.0 };
    let basis_bps = (usdt_to_usd - 1.0) * 10_000.0;
    let usdt_minmax = sqlx::query(
        r#"
        SELECT MIN(1.0 / NULLIF(rate_per_usd, 0))::double precision AS min_p,
               MAX(1.0 / NULLIF(rate_per_usd, 0))::double precision AS max_p
        FROM fx_rates_history
        WHERE currency = 'USDT' AND ts >= $1
        "#,
    )
    .bind(now - TimeDelta::days(30))
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten();
    let min_30d = usdt_minmax
        .as_ref()
        .and_then(|r| r.get::<Option<f64>, _>("min_p"))
        .unwrap_or(usdt_to_usd);
    let max_30d = usdt_minmax
        .as_ref()
        .and_then(|r| r.get::<Option<f64>, _>("max_p"))
        .unwrap_or(usdt_to_usd);

    // Live user account exposures
    let acc_rows = sqlx::query(
        r#"
        SELECT id, currency, available_cash, blocked_margin
        FROM trading_accounts
        WHERE user_id = $1 AND mode = $2
        ORDER BY currency ASC
        "#,
    )
    .bind(uid)
    .bind(mode)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let mut account_exposures = Vec::new();
    for r in acc_rows {
        let id: Uuid = r.get("id");
        let cur: String = r.get("currency");
        let avail = r.get::<Decimal, _>("available_cash").to_f64().unwrap_or(0.0);
        let margin = r.get::<Decimal, _>("blocked_margin").to_f64().unwrap_or(0.0);
        let native_equity = avail + margin;
        let (spot_to_baseline, _) = get_cross_rate_live(&cur, &baseline, &usdt_mode);
        let label = match cur.as_str() {
            "INR" => "India Equity & F&O",
            "USD" => "US Equity",
            "USDT" => "Crypto (Spot + Perps)",
            _ => "Trading Account",
        }
        .to_string();
        account_exposures.push(AccountExposureItem {
            account_id: id,
            label,
            is_foreign: cur != baseline,
            currency: cur,
            native_equity,
            spot_to_baseline,
            baseline_equity: native_equity * spot_to_baseline,
        });
    }

    Ok(Json(FxMacroResponse {
        baseline,
        horizon: horizon.to_string(),
        fx_market_status: fx_market_status(now),
        as_of: now,
        currencies,
        matrix,
        usdt_peg: UsdtPegInfo {
            usdt_to_usd,
            basis_bps,
            min_30d,
            max_30d,
            mode: usdt_mode,
        },
        strength_series,
        account_exposures,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cross_rate_triangulation_is_symmetric() {
        let usd_inr = 92.85;
        let usd_eur = 0.9365;
        let eur_to_inr = cross_rate(usd_eur, usd_inr);
        let inr_to_eur = cross_rate(usd_inr, usd_eur);
        assert!((eur_to_inr * inr_to_eur - 1.0).abs() < 1e-12);
    }

    #[test]
    fn index_from_base_scales_to_100() {
        assert!((index_from_base(92.85, 92.85) - 100.0).abs() < 1e-9);
        assert!((index_from_base(102.135, 92.85) - 110.0).abs() < 1e-4);
    }
}
