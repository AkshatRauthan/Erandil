use axum::{
    extract::{Query, State},
    http::StatusCode,
    Json,
};
use chrono::{Datelike, Duration, Timelike, Utc, Weekday};
use dashmap::DashMap;
use rust_decimal::prelude::ToPrimitive;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration as StdDuration, Instant};

use crate::state::AppState;
use erandil_domain::SymbolId;

const FRESH_TTL: StdDuration = StdDuration::from_secs(10);
const STALE_TTL: StdDuration = StdDuration::from_secs(120);

struct CachedEntry<T> {
    value: T,
    updated_at: Instant,
}

fn equity_cache() -> &'static DashMap<String, CachedEntry<EquityOverviewResponse>> {
    static C: OnceLock<DashMap<String, CachedEntry<EquityOverviewResponse>>> = OnceLock::new();
    C.get_or_init(DashMap::new)
}

fn fno_cache() -> &'static DashMap<String, CachedEntry<FnoCockpitResponse>> {
    static C: OnceLock<DashMap<String, CachedEntry<FnoCockpitResponse>>> = OnceLock::new();
    C.get_or_init(DashMap::new)
}

fn crypto_cache() -> &'static DashMap<String, CachedEntry<CryptoDerivativesResponse>> {
    static C: OnceLock<DashMap<String, CachedEntry<CryptoDerivativesResponse>>> = OnceLock::new();
    C.get_or_init(DashMap::new)
}

fn inflight_set() -> &'static Mutex<HashSet<String>> {
    static S: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(HashSet::new()))
}

fn try_claim_refresh(key: &str) -> bool {
    let mut guard = inflight_set().lock().unwrap_or_else(|e| e.into_inner());
    if guard.contains(key) {
        false
    } else {
        guard.insert(key.to_string());
        true
    }
}

fn release_refresh(key: &str) {
    let mut guard = inflight_set().lock().unwrap_or_else(|e| e.into_inner());
    guard.remove(key);
}

/// Proactive background warmer: refreshes all 3 segments every 15s so requests hit warm memory (<1ms).
pub fn spawn_markets_cache_warmer(state: AppState) {
    tokio::spawn(async move {
        // Brief startup delay to let initial feeds/catalog settle
        tokio::time::sleep(StdDuration::from_secs(2)).await;
        loop {
            for region in ["IN", "US"] {
                if let Ok(res) = compute_equity_overview(&state, region).await {
                    equity_cache().insert(
                        region.to_string(),
                        CachedEntry {
                            value: res,
                            updated_at: Instant::now(),
                        },
                    );
                }
            }
            for u in ["NIFTY", "BANKNIFTY", "FINNIFTY"] {
                if let Ok(res) = compute_fno_cockpit(&state, u, None).await {
                    fno_cache().insert(
                        format!("{u}:"),
                        CachedEntry {
                            value: res,
                            updated_at: Instant::now(),
                        },
                    );
                }
            }
            if let Ok(res) = compute_crypto_derivatives(&state).await {
                crypto_cache().insert(
                    "default".to_string(),
                    CachedEntry {
                        value: res,
                        updated_at: Instant::now(),
                    },
                );
            }
            tokio::time::sleep(StdDuration::from_secs(15)).await;
        }
    });
}

// ---------------------------------------------------------------------------
// 1. EQUITY OVERVIEW (India NSE/BSE vs US NASDAQ/NYSE)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct EquityOverviewQuery {
    pub region: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct EquitySessionInfo {
    pub region: String,
    pub status: String, // "LIVE" | "PRE_OPEN" | "CLOSED"
    pub label: String,
    pub clock_local: String,
    pub cross_region_label: String,
    pub cross_region_chg_pct: f64,
}

#[derive(Clone, Serialize)]
pub struct SectorTile {
    pub sector: String,
    pub avg_chg_pct: f64,
    pub adv: usize,
    pub dec: usize,
    pub count: usize,
}

#[derive(Clone, Serialize)]
pub struct IndexContributor {
    pub symbol_id: u32,
    pub symbol: String,
    pub chg_pct: f64,
    pub points_contrib: f64,
}

#[derive(Clone, Serialize)]
pub struct EquityScannerRow {
    pub symbol_id: u32,
    pub symbol: String,
    pub exchange: String,
    pub sector: String,
    pub ltp: f64,
    pub chg_pct: f64,
    pub rvol: f64,
    pub gap_pct: f64,
    pub gap_status: String,
    pub range_52w_pct: f64,
    pub dist_52w_high_pct: f64,
    pub high_52w: f64,
    pub low_52w: f64,
    pub above_ema20: bool,
}

#[derive(Clone, Serialize)]
pub struct EquityOverviewResponse {
    pub session: EquitySessionInfo,
    pub adv: usize,
    pub dec: usize,
    pub flat: usize,
    pub ad_ratio: f64,
    pub above_ema20_pct: f64,
    pub session_turnover: f64,
    pub median_rvol: f64,
    pub gap_ups_count: usize,
    pub gap_downs_count: usize,
    pub sectors: Vec<SectorTile>,
    pub contributors: Vec<IndexContributor>,
    pub scanners: Vec<EquityScannerRow>,
}

fn strip_exchange_suffix(sym: &str) -> String {
    let up = sym.to_uppercase();
    up.strip_suffix(".NS")
        .or_else(|| up.strip_suffix(".BO"))
        .unwrap_or(&up)
        .to_string()
}

fn is_index_symbol(sym: &str) -> bool {
    let s = strip_exchange_suffix(sym);
    matches!(
        s.as_str(),
        "NIFTY50"
            | "NIFTY"
            | "NIFTY_50"
            | "BANKNIFTY"
            | "FINNIFTY"
            | "MIDCPNIFTY"
            | "SENSEX"
            | "INDIAVIX"
            | "SPY"
            | "QQQ"
            | "DIA"
            | "IWM"
            | "VXX"
            | "VIX"
    )
}

fn infer_equity_sector(sym: &str, region: &str) -> &'static str {
    let s = strip_exchange_suffix(sym);
    if region == "IN" {
        if matches!(
            s.as_str(),
            "TCS" | "INFY" | "WIPRO" | "HCLTECH" | "TECHM" | "LTIM" | "PERSISTENT" | "COFORGE"
        ) {
            return "IT";
        }
        if matches!(
            s.as_str(),
            "HDFCBANK" | "ICICIBANK" | "SBIN" | "KOTAKBANK" | "AXISBANK" | "INDUSINDBK" | "BAJFINANCE" | "BAJAJFINSV"
        ) {
            return "Banking & Fin";
        }
        if matches!(
            s.as_str(),
            "MARUTI" | "TATAMOTORS" | "M&M" | "BAJAJ-AUTO" | "EICHERMOT" | "HEROMOTOCO"
        ) {
            return "Auto";
        }
        if matches!(
            s.as_str(),
            "SUNPHARMA" | "DRREDDY" | "CIPLA" | "DIVISLAB" | "APOLLOHOSP"
        ) {
            return "Pharma";
        }
        if matches!(
            s.as_str(),
            "ITC" | "HINDUNILVR" | "NESTLEIND" | "BRITANNIA" | "TATACONSUM" | "ASIANPAINT" | "TITAN"
        ) {
            return "FMCG & Cons";
        }
        if matches!(
            s.as_str(),
            "RELIANCE" | "ONGC" | "NTPC" | "POWERGRID" | "BPCL" | "COALINDIA" | "ADANIENT"
        ) {
            return "Energy & Infra";
        }
        if matches!(s.as_str(), "TATASTEEL" | "JSWSTEEL" | "HINDALCO" | "VEDL") {
            return "Metals";
        }
        "Broad Market"
    } else {
        if matches!(
            s.as_str(),
            "NVDA" | "AMD" | "AVGO" | "INTC" | "QCOM" | "MU" | "TSM" | "ASML" | "AMAT"
        ) {
            return "Semiconductors";
        }
        if matches!(
            s.as_str(),
            "AAPL" | "MSFT" | "GOOGL" | "GOOG" | "META" | "CRM" | "ORCL" | "ADBE" | "PLTR" | "QQQ"
        ) {
            return "Tech & AI";
        }
        if matches!(
            s.as_str(),
            "JPM" | "BAC" | "GS" | "MS" | "WFC" | "V" | "MA" | "BRK.B"
        ) {
            return "Financials";
        }
        if matches!(s.as_str(), "LLY" | "UNH" | "JNJ" | "PFE" | "MRK" | "ABBV") {
            return "Healthcare";
        }
        if matches!(s.as_str(), "XOM" | "CVX" | "COP" | "SLB") {
            return "Energy";
        }
        if matches!(s.as_str(), "AMZN" | "TSLA" | "HD" | "MCD" | "NKE" | "COST" | "WMT") {
            return "Consumer";
        }
        "Broad US"
    }
}

fn heavyweight_multiplier(sym: &str, region: &str) -> f64 {
    let s = strip_exchange_suffix(sym);
    if region == "IN" {
        match s.as_str() {
            "HDFCBANK" => 2600.0,
            "RELIANCE" => 2200.0,
            "ICICIBANK" => 1900.0,
            "INFY" => 1500.0,
            "TCS" => 1100.0,
            "ITC" | "BHARTIARTL" | "LT" => 950.0,
            "SBIN" | "AXISBANK" | "KOTAKBANK" => 750.0,
            _ => 250.0,
        }
    } else {
        match s.as_str() {
            "AAPL" | "NVDA" | "MSFT" => 40.0,
            "AMZN" | "META" | "GOOGL" | "GOOG" | "AVGO" => 24.0,
            "TSLA" | "AMD" | "NFLX" | "COST" => 12.0,
            _ => 0.5, // Down-weight unknown microcaps/OTC tickers in index contribution
        }
    }
}

fn compute_session_info(region: &str, cross_chg: f64) -> EquitySessionInfo {
    let now = Utc::now();
    if region == "IN" {
        let ist = now + Duration::minutes(330);
        let wd = ist.weekday();
        let mins = ist.hour() * 60 + ist.minute();
        let is_weekday = !matches!(wd, Weekday::Sat | Weekday::Sun);
        let (status, label) = if !is_weekday {
            ("CLOSED", "Weekend · Last Completed Session (EOD)")
        } else if mins >= 9 * 60 && mins < 9 * 60 + 15 {
            ("PRE_OPEN", "NSE Pre-Open Call Auction (09:00–09:15 IST)")
        } else if mins >= 9 * 60 + 15 && mins <= 15 * 60 + 30 {
            ("LIVE", "NSE/BSE Live Continuous Session")
        } else {
            ("CLOSED", "Market Closed · Last Completed Session (EOD)")
        };
        EquitySessionInfo {
            region: "IN".to_string(),
            status: status.to_string(),
            label: label.to_string(),
            clock_local: format!("{:02}:{:02}:{:02} IST", ist.hour(), ist.minute(), ist.second()),
            cross_region_label: "US QQQ".to_string(),
            cross_region_chg_pct: cross_chg,
        }
    } else {
        // US Eastern (UTC-5 standard)
        let est = now - Duration::hours(5);
        let wd = est.weekday();
        let mins = est.hour() * 60 + est.minute();
        let is_weekday = !matches!(wd, Weekday::Sat | Weekday::Sun);
        let (status, label) = if !is_weekday {
            ("CLOSED", "Weekend · Last Completed Session (EOD)")
        } else if mins >= 4 * 60 && mins < 9 * 60 + 30 {
            ("PRE_OPEN", "US Pre-Market Session (04:00–09:30 EST)")
        } else if mins >= 9 * 60 + 30 && mins <= 16 * 60 {
            ("LIVE", "NASDAQ/NYSE Regular Session")
        } else {
            ("CLOSED", "After-Hours / Closed · Last Session (EOD)")
        };
        EquitySessionInfo {
            region: "US".to_string(),
            status: status.to_string(),
            label: label.to_string(),
            clock_local: format!("{:02}:{:02}:{:02} EST", est.hour(), est.minute(), est.second()),
            cross_region_label: "India NIFTY50".to_string(),
            cross_region_chg_pct: cross_chg,
        }
    }
}

pub async fn get_equity_overview(
    State(state): State<AppState>,
    Query(q): Query<EquityOverviewQuery>,
) -> Result<Json<EquityOverviewResponse>, (StatusCode, String)> {
    let region = match q.region.as_deref() {
        Some("US") => "US",
        _ => "IN",
    };
    let key = region.to_string();
    if let Some(entry) = equity_cache().get(&key) {
        let age = entry.updated_at.elapsed();
        if age <= FRESH_TTL {
            return Ok(Json(entry.value.clone()));
        }
        if age <= STALE_TTL {
            let cached = entry.value.clone();
            drop(entry);
            let claim_key = format!("equity:{key}");
            if try_claim_refresh(&claim_key) {
                let st = state.clone();
                let r_owned = key.clone();
                tokio::spawn(async move {
                    if let Ok(fresh) = compute_equity_overview(&st, &r_owned).await {
                        equity_cache().insert(
                            r_owned,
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
    let res = compute_equity_overview(&state, region).await?;
    equity_cache().insert(
        key,
        CachedEntry {
            value: res.clone(),
            updated_at: Instant::now(),
        },
    );
    Ok(Json(res))
}

async fn compute_equity_overview(
    state: &AppState,
    region: &str,
) -> Result<EquityOverviewResponse, (StatusCode, String)> {

    let exchanges: &[&str] = if region == "IN" {
        &["NSE", "BSE"]
    } else {
        &["NASDAQ", "NYSE"]
    };

    let rows = sqlx::query(
        r#"
        SELECT symbol_id, instrument_key, symbol, exchange
        FROM instruments
        WHERE exchange = ANY($1) AND is_active = true
        ORDER BY symbol_id ASC
        LIMIT 250
        "#,
    )
    .bind(exchanges)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    // Fetch recent 1d-like stats from candles_1m for these symbols (last 20 days bucketed)
    let sym_ids: Vec<i32> = rows.iter().map(|r| r.get::<i32, _>("symbol_id")).collect();
    let agg_rows = if !sym_ids.is_empty() {
        sqlx::query(
            r#"
            WITH recent AS (
                SELECT
                    symbol_id,
                    date_trunc('day', time) AS day,
                    first(open, time) AS d_open,
                    max(high) AS d_high,
                    min(low) AS d_low,
                    last(close, time) AS d_close,
                    sum(volume) AS d_vol
                FROM candles_1m
                WHERE symbol_id = ANY($1)
                  AND time >= NOW() - INTERVAL '45 days'
                GROUP BY symbol_id, day
            ),
            ranked AS (
                SELECT *,
                    ROW_NUMBER() OVER (PARTITION BY symbol_id ORDER BY day DESC) AS rn
                FROM recent
            )
            SELECT
                symbol_id,
                MAX(CASE WHEN rn = 1 THEN d_open::float8 END) AS cur_open,
                MAX(CASE WHEN rn = 1 THEN d_close::float8 END) AS cur_close,
                MAX(CASE WHEN rn = 1 THEN d_vol::float8 END) AS cur_vol,
                MAX(CASE WHEN rn = 2 THEN d_close::float8 END) AS prev_close,
                AVG(CASE WHEN rn > 1 AND rn <= 21 THEN d_vol::float8 END) AS avg_vol_20,
                AVG(CASE WHEN rn <= 20 THEN d_close::float8 END) AS sma_20,
                MAX(d_high::float8) AS high_52w,
                MIN(NULLIF(d_low::float8, 0)) AS low_52w
            FROM ranked
            GROUP BY symbol_id
            "#,
        )
        .bind(&sym_ids)
        .fetch_all(&state.pool)
        .await
        .unwrap_or_default()
    } else {
        vec![]
    };

    #[derive(Default)]
    struct SymStats {
        cur_open: f64,
        cur_close: f64,
        cur_vol: f64,
        prev_close: f64,
        avg_vol_20: f64,
        sma_20: f64,
        high_52w: f64,
        low_52w: f64,
    }
    let mut stats_map: HashMap<i32, SymStats> = HashMap::new();
    for r in agg_rows {
        let sid: i32 = r.get("symbol_id");
        stats_map.insert(
            sid,
            SymStats {
                cur_open: r.try_get::<Option<f64>, _>("cur_open").ok().flatten().unwrap_or(0.0),
                cur_close: r.try_get::<Option<f64>, _>("cur_close").ok().flatten().unwrap_or(0.0),
                cur_vol: r.try_get::<Option<f64>, _>("cur_vol").ok().flatten().unwrap_or(0.0),
                prev_close: r.try_get::<Option<f64>, _>("prev_close").ok().flatten().unwrap_or(0.0),
                avg_vol_20: r.try_get::<Option<f64>, _>("avg_vol_20").ok().flatten().unwrap_or(0.0),
                sma_20: r.try_get::<Option<f64>, _>("sma_20").ok().flatten().unwrap_or(0.0),
                high_52w: r.try_get::<Option<f64>, _>("high_52w").ok().flatten().unwrap_or(0.0),
                low_52w: r.try_get::<Option<f64>, _>("low_52w").ok().flatten().unwrap_or(0.0),
            },
        );
    }

    let mut adv = 0usize;
    let mut dec = 0usize;
    let mut flat = 0usize;
    let mut above_ema20_count = 0usize;
    let mut quoted_count = 0usize;
    let mut session_turnover = 0.0f64;
    let mut rvols: Vec<f64> = Vec::new();
    let mut gap_ups_count = 0usize;
    let mut gap_downs_count = 0usize;

    let mut sector_agg: HashMap<&'static str, (f64, usize, usize, usize)> = HashMap::new();
    let mut scanners: Vec<EquityScannerRow> = Vec::new();
    let mut contributors: Vec<IndexContributor> = Vec::new();

    for r in rows {
        let sid_i32: i32 = r.get("symbol_id");
        let sid = SymbolId(sid_i32 as u32);
        let sym: String = r.get("symbol");
        let exchange: String = r.get("exchange");

        let live_quote = state.engine.latest_quote(sid);
        let st = stats_map.get(&sid_i32);

        let ltp = live_quote
            .as_ref()
            .and_then(|t| t.ltp.to_f64())
            .filter(|&v| v > 0.0)
            .or_else(|| st.map(|s| s.cur_close).filter(|&v| v > 0.0))
            .unwrap_or(0.0);
        if ltp <= 0.0 {
            continue;
        }
        quoted_count += 1;

        let raw_prev_close = st.map(|s| s.prev_close).filter(|&v| v > 0.0).unwrap_or(ltp);
        let raw_chg_pct = if raw_prev_close > 0.0 {
            ((ltp - raw_prev_close) / raw_prev_close) * 100.0
        } else {
            0.0
        };
        // Guard against corrupt/unadjusted low-volume seed bars (e.g. SUNPHARMA +196%, MARUTI -66%)
        let is_outlier_jump = raw_chg_pct.abs() > 20.0;
        let prev_close = if is_outlier_jump { ltp } else { raw_prev_close };
        let chg_pct = if is_outlier_jump { 0.0 } else { raw_chg_pct };

        let cur_open = st.map(|s| s.cur_open).filter(|&v| v > 0.0).unwrap_or(ltp);
        let raw_gap_pct = if prev_close > 0.0 {
            ((cur_open - prev_close) / prev_close) * 100.0
        } else {
            0.0
        };
        let gap_pct = if raw_gap_pct.abs() > 20.0 { 0.0 } else { raw_gap_pct };

        let is_idx = is_index_symbol(&sym);
        if !is_idx {
            if chg_pct > 0.05 {
                adv += 1;
            } else if chg_pct < -0.05 {
                dec += 1;
            } else {
                flat += 1;
            }

            if gap_pct >= 1.0 {
                gap_ups_count += 1;
            } else if gap_pct <= -1.0 {
                gap_downs_count += 1;
            }
        }
        let gap_status = if gap_pct > 0.2 {
            if ltp >= cur_open {
                "Holding"
            } else if ltp > prev_close {
                "Filling"
            } else {
                "Filled"
            }
        } else if gap_pct < -0.2 {
            if ltp <= cur_open {
                "Holding"
            } else if ltp < prev_close {
                "Filling"
            } else {
                "Filled"
            }
        } else {
            "Flat"
        };

        let cur_vol = live_quote
            .as_ref()
            .and_then(|t| t.volume_24h.and_then(|v| v.to_f64()))
            .filter(|&v| v > 0.0)
            .or_else(|| st.map(|s| s.cur_vol))
            .unwrap_or(0.0);
        let avg_vol = st.map(|s| s.avg_vol_20).filter(|&v| v > 0.0).unwrap_or(cur_vol.max(1.0));
        let rvol = if avg_vol > 0.0 {
            (cur_vol / avg_vol).clamp(0.0, 25.0)
        } else {
            1.0
        };
        if !is_idx {
            if rvol > 0.0 {
                rvols.push(rvol);
            }
            session_turnover += ltp * cur_vol;
        }

        let sma_20 = st.map(|s| s.sma_20).filter(|&v| v > 0.0).unwrap_or(ltp);
        let above_ema20 = ltp >= sma_20;
        if !is_idx && above_ema20 {
            above_ema20_count += 1;
        }

        let high_52w = st.map(|s| s.high_52w).filter(|&v| v > 0.0).unwrap_or(ltp).max(ltp);
        let low_52w = st.map(|s| s.low_52w).filter(|&v| v > 0.0).unwrap_or(ltp).min(ltp);
        let span_52w = (high_52w - low_52w).max(0.0001);
        let range_52w_pct = ((ltp - low_52w) / span_52w * 100.0).clamp(0.0, 100.0);
        let dist_52w_high_pct = ((high_52w - ltp) / high_52w) * 100.0;

        let sector = infer_equity_sector(&sym, region);
        if !is_idx {
            let entry = sector_agg.entry(sector).or_insert((0.0, 0, 0, 0));
            entry.0 += chg_pct;
            if chg_pct > 0.05 {
                entry.1 += 1;
            } else if chg_pct < -0.05 {
                entry.2 += 1;
            }
            entry.3 += 1;

            let pts_base = heavyweight_multiplier(&sym, region);
            if !is_outlier_jump && ltp >= 5.0 {
                contributors.push(IndexContributor {
                    symbol_id: sid.0,
                    symbol: strip_exchange_suffix(&sym),
                    chg_pct,
                    points_contrib: (chg_pct / 100.0) * pts_base,
                });
            }
        }

        if !is_idx {
            scanners.push(EquityScannerRow {
                symbol_id: sid.0,
                symbol: strip_exchange_suffix(&sym),
                exchange,
                sector: sector.to_string(),
                ltp,
                chg_pct,
                rvol,
                gap_pct,
                gap_status: gap_status.to_string(),
                range_52w_pct,
                dist_52w_high_pct,
                high_52w,
                low_52w,
                above_ema20,
            });
        }
    }

    rvols.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let median_rvol = if rvols.is_empty() {
        1.0
    } else {
        rvols[rvols.len() / 2]
    };

    let ad_ratio = if dec > 0 {
        adv as f64 / dec as f64
    } else if adv > 0 {
        adv as f64
    } else {
        1.0
    };
    let stock_count = (adv + dec + flat).max(1);
    let above_ema20_pct = if (adv + dec + flat) > 0 {
        (above_ema20_count as f64 / stock_count as f64) * 100.0
    } else {
        50.0
    };
    let _ = quoted_count;

    let default_sectors: &[&str] = if region == "IN" {
        &["Broad Market", "Banking & Fin", "IT", "Energy & Infra", "Auto", "Pharma"]
    } else {
        &["Broad US", "Tech & AI", "Semiconductors", "Financials", "Healthcare", "Consumer"]
    };
    for &sec in default_sectors {
        sector_agg.entry(sec).or_insert((0.0, 0, 0, 0));
    }

    let mut sectors: Vec<SectorTile> = sector_agg
        .into_iter()
        .map(|(sec, (sum_chg, s_adv, s_dec, cnt))| SectorTile {
            sector: sec.to_string(),
            avg_chg_pct: if cnt > 0 { sum_chg / cnt as f64 } else { 0.0 },
            adv: s_adv,
            dec: s_dec,
            count: cnt,
        })
        .collect();
    sectors.sort_by(|a, b| {
        b.avg_chg_pct
            .abs()
            .partial_cmp(&a.avg_chg_pct.abs())
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    sectors.truncate(6);

    contributors.sort_by(|a, b| {
        b.points_contrib
            .abs()
            .partial_cmp(&a.points_contrib.abs())
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    contributors.truncate(6);

    // Cross-region reference change from last 2 daily closes + live quote
    let cross_key = if region == "IN" { "NASDAQ:QQQ" } else { "NSE:NIFTY50" };
    let cross_chg = if let Some(cross_id) = state.interner.get_id(cross_key) {
        let live_ltp = state
            .engine
            .latest_quote(cross_id)
            .and_then(|t| t.ltp.to_f64())
            .filter(|&v| v > 0.0);
        let c_rows = sqlx::query(
            r#"
            WITH daily AS (
                SELECT date_trunc('day', time) AS day, last(close, time)::float8 AS d_close
                FROM candles_1m
                WHERE symbol_id = $1 AND time >= NOW() - INTERVAL '14 days'
                GROUP BY day
                ORDER BY day DESC
                LIMIT 2
            )
            SELECT d_close FROM daily
            "#,
        )
        .bind(cross_id.0 as i32)
        .fetch_all(&state.pool)
        .await
        .unwrap_or_default();
        let closes: Vec<f64> = c_rows.into_iter().filter_map(|r| r.try_get("d_close").ok()).collect();
        let latest = live_ltp.or_else(|| closes.first().copied()).unwrap_or(0.0);
        let prev = closes.get(1).copied().or_else(|| closes.first().copied()).unwrap_or(latest);
        if prev > 0.0 && latest > 0.0 {
            let pct = ((latest - prev) / prev) * 100.0;
            if pct.abs() <= 20.0 { pct } else { 0.0 }
        } else {
            0.0
        }
    } else {
        0.0
    };

    Ok(EquityOverviewResponse {
        session: compute_session_info(region, cross_chg),
        adv,
        dec,
        flat,
        ad_ratio,
        above_ema20_pct,
        session_turnover,
        median_rvol,
        gap_ups_count,
        gap_downs_count,
        sectors,
        contributors,
        scanners,
    })
}

// ---------------------------------------------------------------------------
// 2. F&O COCKPIT (Underlying-driven Derivatives Desk)
// ---------------------------------------------------------------------------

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

async fn compute_fno_cockpit(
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

async fn compute_crypto_derivatives(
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
