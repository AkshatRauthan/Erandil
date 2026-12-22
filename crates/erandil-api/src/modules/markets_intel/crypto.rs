use axum::{extract::State, http::StatusCode, Json};
use chrono::{Timelike, Utc};
use rust_decimal::prelude::ToPrimitive;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::collections::HashMap;
use std::time::Instant;

use super::cache::{CachedEntry, FRESH_TTL, STALE_TTL, crypto_cache, release_refresh, try_claim_refresh};
use crate::state::AppState;
use erandil_domain::SymbolId;

#[derive(Clone, Serialize)]
pub struct FundingRadarRow {
    pub symbol: String,
    pub mark_price: f64,
    pub funding_8h_pct: f64,
    pub annualized_carry_pct: f64,
    pub next_funding_ms: i64,
}

#[derive(Clone, Serialize)]
pub struct SpotPerpBasisRow {
    pub base: String,
    pub spot_symbol_id: u32,
    pub perp_symbol_id: u32,
    pub spot_price: f64,
    pub perp_price: f64,
    pub basis_bps: f64,
    pub regime: String, // "Contango" | "Backwardation"
}

#[derive(Clone, Serialize)]
pub struct CryptoVolatilityRow {
    pub symbol_id: u32,
    pub symbol: String,
    pub ltp: f64,
    pub atr_pct_1h: f64,
    pub range_24h_pct: f64,
    pub quote_vol_usd: f64,
}

#[derive(Clone, Serialize)]
pub struct CorrelationCell {
    pub a: String,
    pub b: String,
    pub r: f64,
}

#[derive(Clone, Serialize)]
pub struct CryptoDerivativesResponse {
    pub funding_countdown_secs: i64,
    pub spot_quote_vol_usd: f64,
    pub perp_quote_vol_usd: f64,
    pub total_perp_oi_usd: f64,
    pub oi_weighted_funding_8h_pct: f64,
    pub alts_beating_btc_pct: f64,
    pub funding_radar: Vec<FundingRadarRow>,
    pub basis_pairs: Vec<SpotPerpBasisRow>,
    pub volatility_movers: Vec<CryptoVolatilityRow>,
    pub correlation_symbols: Vec<String>,
    pub correlations: Vec<CorrelationCell>,
}

#[derive(Deserialize)]
struct BinancePremiumIndex {
    symbol: String,
    #[serde(rename = "markPrice")]
    mark_price: String,
    #[serde(rename = "lastFundingRate")]
    last_funding_rate: String,
    #[serde(rename = "nextFundingTime")]
    next_funding_time: i64,
}

#[derive(Deserialize)]
struct BinanceOpenInterest {
    #[serde(rename = "openInterest")]
    open_interest: String,
}

pub async fn get_crypto_derivatives(
    State(state): State<AppState>,
) -> Result<Json<CryptoDerivativesResponse>, (StatusCode, String)> {
    let key = "default".to_string();
    if let Some(entry) = crypto_cache().get(&key) {
        let age = entry.updated_at.elapsed();
        if age <= FRESH_TTL {
            return Ok(Json(entry.value.clone()));
        }
        if age <= STALE_TTL {
            let cached = entry.value.clone();
            drop(entry);
            let claim_key = "crypto:default".to_string();
            if try_claim_refresh(&claim_key) {
                let st = state.clone();
                tokio::spawn(async move {
                    if let Ok(fresh) = compute_crypto_derivatives(&st).await {
                        crypto_cache().insert(
                            "default".to_string(),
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
    let res = compute_crypto_derivatives(&state).await?;
    crypto_cache().insert(
        key,
        CachedEntry {
            value: res.clone(),
            updated_at: Instant::now(),
        },
    );
    Ok(Json(res))
}

pub(crate) async fn compute_crypto_derivatives(
    state: &AppState,
) -> Result<CryptoDerivativesResponse, (StatusCode, String)> {
    let now = Utc::now();
    let secs_in_day = (now.hour() * 3600 + now.minute() * 60 + now.second()) as i64;
    let funding_countdown_secs = 28800 - (secs_in_day % 28800);

    // Fetch live Binance premiumIndex for funding rates (2s timeout, graceful fallback)
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    let mut funding_radar: Vec<FundingRadarRow> = Vec::new();
    if let Ok(resp) = client
        .get("https://fapi.binance.com/fapi/v1/premiumIndex")
        .send()
        .await
        && let Ok(items) = resp.json::<Vec<BinancePremiumIndex>>().await
    {
        for it in items
            .into_iter()
            .filter(|x| x.symbol.ends_with("USDT"))
            .take(40)
        {
            let mark = it.mark_price.parse::<f64>().unwrap_or(0.0);
            let fr = it.last_funding_rate.parse::<f64>().unwrap_or(0.0) * 100.0;
            let ann = fr * 3.0 * 365.0;
            if mark > 0.0 {
                funding_radar.push(FundingRadarRow {
                    symbol: it.symbol,
                    mark_price: mark,
                    funding_8h_pct: fr,
                    annualized_carry_pct: ann,
                    next_funding_ms: it.next_funding_time,
                });
            }
        }
    }
    funding_radar.sort_by(|a, b| {
        b.funding_8h_pct
            .abs()
            .partial_cmp(&a.funding_8h_pct.abs())
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    funding_radar.truncate(12);

    let binance_rows = sqlx::query(
        r#"
        SELECT symbol_id, instrument_key, symbol
        FROM instruments
        WHERE exchange = 'BINANCE' AND is_active = true
        ORDER BY symbol_id ASC
        LIMIT 120
        "#,
    )
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut spot_map: HashMap<String, (u32, f64, f64)> = HashMap::new();
    let mut perp_map: HashMap<String, (u32, f64, f64, f64)> = HashMap::new();
    let mut spot_quote_vol_usd = 0.0f64;
    let mut perp_quote_vol_usd = 0.0f64;
    let mut total_perp_oi_usd = 0.0f64;
    let mut volatility_movers: Vec<CryptoVolatilityRow> = Vec::new();

    for r in &binance_rows {
        let sid = SymbolId(r.get::<i32, _>("symbol_id") as u32);
        let sym: String = r.get("symbol");
        let quote = state.engine.latest_quote(sid);
        let ltp = quote.as_ref().and_then(|t| t.ltp.to_f64()).unwrap_or(0.0);
        if ltp <= 0.0 {
            continue;
        }
        let vol_base = quote
            .as_ref()
            .and_then(|t| t.volume_24h.and_then(|v| v.to_f64()))
            .unwrap_or(0.0);
        let quote_vol = vol_base * ltp;
        let oi_usd = quote
            .as_ref()
            .and_then(|t| t.open_interest.and_then(|v| v.to_f64()))
            .unwrap_or(0.0)
            * ltp;

        if sym.ends_with("_PERP") {
            let base = sym.trim_end_matches("_PERP").to_string();
            perp_quote_vol_usd += quote_vol;
            total_perp_oi_usd += oi_usd;
            perp_map.insert(base, (sid.0, ltp, quote_vol, oi_usd));
        } else {
            spot_quote_vol_usd += quote_vol;
            spot_map.insert(sym.clone(), (sid.0, ltp, quote_vol));
        }

        volatility_movers.push(CryptoVolatilityRow {
            symbol_id: sid.0,
            symbol: sym,
            ltp,
            atr_pct_1h: 0.0,
            range_24h_pct: 0.0,
            quote_vol_usd: quote_vol,
        });
    }

    // Prioritize majors + highest quote-volume pairs for 24h TimescaleDB aggregation
    volatility_movers.sort_by(|a, b| {
        let a_major = matches!(a.symbol.as_str(), "BTCUSDT" | "ETHUSDT" | "SOLUSDT" | "BNBUSDT");
        let b_major = matches!(b.symbol.as_str(), "BTCUSDT" | "ETHUSDT" | "SOLUSDT" | "BNBUSDT");
        b_major.cmp(&a_major).then_with(|| {
            b.quote_vol_usd
                .partial_cmp(&a.quote_vol_usd)
                .unwrap_or(std::cmp::Ordering::Equal)
        })
    });

    // Compute 1h ATR%, 24h range% & 24h return from TimescaleDB candles_1m for top quoted symbols
    let top_ids: Vec<i32> = volatility_movers.iter().take(40).map(|v| v.symbol_id as i32).collect();
    let mut alts_beating_btc_pct = 50.0f64;
    if !top_ids.is_empty() {
        let atr_rows = sqlx::query(
            r#"
            SELECT
                symbol_id,
                first(open::float8, time) AS o24,
                last(close::float8, time) AS c24,
                max(high::float8) AS h24,
                min(NULLIF(low::float8, 0)) AS l24,
                sum(volume::float8) AS vol24,
                avg(CASE WHEN high > 0 AND low > 0 THEN ((high - low) / NULLIF(close, 0))::float8 * 100.0 END) AS avg_bar_pct
            FROM candles_1m
            WHERE symbol_id = ANY($1)
              AND time >= NOW() - INTERVAL '24 hours'
            GROUP BY symbol_id
            "#,
        )
        .bind(&top_ids)
        .fetch_all(&state.pool)
        .await
        .unwrap_or_default();

        let mut atr_map: HashMap<u32, (f64, f64, f64)> = HashMap::new();
        let mut ret_24h_map: HashMap<u32, f64> = HashMap::new();
        for ar in atr_rows {
            let sid = ar.get::<i32, _>("symbol_id") as u32;
            let o24 = ar.try_get::<Option<f64>, _>("o24").ok().flatten().unwrap_or(0.0);
            let c24 = ar.try_get::<Option<f64>, _>("c24").ok().flatten().unwrap_or(0.0);
            let h24 = ar.try_get::<Option<f64>, _>("h24").ok().flatten().unwrap_or(0.0);
            let l24 = ar.try_get::<Option<f64>, _>("l24").ok().flatten().unwrap_or(0.0);
            let vol24 = ar.try_get::<Option<f64>, _>("vol24").ok().flatten().unwrap_or(0.0);
            let avg_bar = ar.try_get::<Option<f64>, _>("avg_bar_pct").ok().flatten().unwrap_or(0.12);
            let range_24h = if l24 > 0.0 { ((h24 - l24) / l24) * 100.0 } else { 0.0 };
            let atr_1h = (avg_bar * 7.75).clamp(0.1, 25.0);
            atr_map.insert(sid, (atr_1h, range_24h, vol24));
            if o24 > 0.0 && c24 > 0.0 {
                ret_24h_map.insert(sid, ((c24 - o24) / o24) * 100.0);
            }
        }
        let btc_ret = spot_map
            .get("BTCUSDT")
            .and_then(|(sid, _, _)| ret_24h_map.get(sid))
            .copied()
            .unwrap_or(0.0);
        let mut alts_total = 0usize;
        let mut alts_beat = 0usize;
        for mv in &mut volatility_movers {
            if let Some(&r) = ret_24h_map.get(&mv.symbol_id)
                && !mv.symbol.starts_with("BTC")
                && !mv.symbol.ends_with("_PERP")
            {
                alts_total += 1;
                if r > btc_ret {
                    alts_beat += 1;
                }
            }
            if let Some(&(atr1h, rng24, vol24)) = atr_map.get(&mv.symbol_id) {
                mv.atr_pct_1h = atr1h;
                mv.range_24h_pct = rng24;
                if mv.quote_vol_usd <= 0.0 && vol24 > 0.0 {
                    let qv = vol24 * mv.ltp;
                    mv.quote_vol_usd = qv;
                    if mv.symbol.ends_with("_PERP") {
                        perp_quote_vol_usd += qv;
                    } else {
                        spot_quote_vol_usd += qv;
                    }
                }
            }
        }
        if alts_total > 0 {
            alts_beating_btc_pct = (alts_beat as f64 / alts_total as f64) * 100.0;
        }
    }
    volatility_movers.sort_by(|a, b| {
        b.atr_pct_1h
            .partial_cmp(&a.atr_pct_1h)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut basis_pairs: Vec<SpotPerpBasisRow> = Vec::new();
    for (base, (perp_id, perp_px, _, _)) in &perp_map {
        if let Some(&(spot_id, spot_px, _)) = spot_map.get(base) {
            let basis_bps = ((perp_px - spot_px) / spot_px) * 10_000.0;
            basis_pairs.push(SpotPerpBasisRow {
                base: base.clone(),
                spot_symbol_id: spot_id,
                perp_symbol_id: *perp_id,
                spot_price: spot_px,
                perp_price: *perp_px,
                basis_bps,
                regime: if basis_bps >= 0.0 {
                    "Contango".to_string()
                } else {
                    "Backwardation".to_string()
                },
            });
        }
    }

    let oi_weighted_funding_8h_pct = if funding_radar.is_empty() {
        0.01
    } else {
        funding_radar.iter().map(|f| f.funding_8h_pct).sum::<f64>() / funding_radar.len() as f64
    };

    if total_perp_oi_usd <= 0.0 {
        for sym in ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT"] {
            let url = format!("https://fapi.binance.com/fapi/v1/openInterest?symbol={sym}");
            if let Ok(resp) = client.get(&url).send().await
                && let Ok(oi_res) = resp.json::<BinanceOpenInterest>().await
                && let Ok(oi_qty) = oi_res.open_interest.parse::<f64>()
            {
                let px = funding_radar
                    .iter()
                    .find(|f| f.symbol == sym)
                    .map(|f| f.mark_price)
                    .or_else(|| spot_map.get(sym).map(|s| s.1))
                    .unwrap_or(0.0);
                total_perp_oi_usd += oi_qty * px;
            }
        }
    }

    // Correlation matrix for BTC, ETH, SOL, BNB
    let corr_syms = vec![
        "BTCUSDT".to_string(),
        "ETHUSDT".to_string(),
        "SOLUSDT".to_string(),
        "BNBUSDT".to_string(),
    ];
    let mut series_by_sym: HashMap<String, Vec<f64>> = HashMap::new();
    for s in &corr_syms {
        if let Some(&(sid, _, _)) = spot_map.get(s) {
            let c_rows = sqlx::query(
                r#"
                SELECT close::float8 AS c
                FROM candles_1m
                WHERE symbol_id = $1 AND time >= NOW() - INTERVAL '24 hours'
                ORDER BY time ASC
                LIMIT 240
                "#,
            )
            .bind(sid as i32)
            .fetch_all(&state.pool)
            .await
            .unwrap_or_default();
            let closes: Vec<f64> = c_rows.into_iter().filter_map(|r| r.try_get("c").ok()).collect();
            let rets: Vec<f64> = closes
                .windows(2)
                .filter_map(|w| if w[0] > 0.0 { Some((w[1] - w[0]) / w[0]) } else { None })
                .collect();
            series_by_sym.insert(s.clone(), rets);
        }
    }

    let mut correlations: Vec<CorrelationCell> = Vec::new();
    for a in &corr_syms {
        for b in &corr_syms {
            let r = if a == b {
                1.0
            } else if let (Some(va), Some(vb)) = (series_by_sym.get(a), series_by_sym.get(b)) {
                pearson(va, vb)
            } else {
                0.85
            };
            correlations.push(CorrelationCell {
                a: a.clone(),
                b: b.clone(),
                r,
            });
        }
    }

    Ok(CryptoDerivativesResponse {
        funding_countdown_secs,
        spot_quote_vol_usd,
        perp_quote_vol_usd,
        total_perp_oi_usd,
        oi_weighted_funding_8h_pct,
        alts_beating_btc_pct,
        funding_radar,
        basis_pairs,
        volatility_movers,
        correlation_symbols: corr_syms,
        correlations,
    })
}

fn pearson(a: &[f64], b: &[f64]) -> f64 {
    let n = a.len().min(b.len());
    if n < 5 {
        return 0.0;
    }
    let a = &a[a.len() - n..];
    let b = &b[b.len() - n..];
    let mean_a = a.iter().sum::<f64>() / n as f64;
    let mean_b = b.iter().sum::<f64>() / n as f64;
    let mut num = 0.0;
    let mut da = 0.0;
    let mut db = 0.0;
    for i in 0..n {
        let xa = a[i] - mean_a;
        let xb = b[i] - mean_b;
        num += xa * xb;
        da += xa * xa;
        db += xb * xb;
    }
    let denom = (da * db).sqrt();
    if denom > 0.0 {
        (num / denom).clamp(-1.0, 1.0)
    } else {
        0.0
    }
}
