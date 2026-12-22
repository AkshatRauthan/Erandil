use axum::{extract::{Query, State}, http::StatusCode, Json};
use chrono::{Datelike, Duration, Timelike, Utc, Weekday};
use rust_decimal::prelude::ToPrimitive;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::collections::HashMap;
use std::time::Instant;

use super::cache::{CachedEntry, FRESH_TTL, STALE_TTL, equity_cache, release_refresh, try_claim_refresh};
use crate::state::AppState;
use erandil_domain::SymbolId;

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

pub(crate) async fn compute_equity_overview(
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

