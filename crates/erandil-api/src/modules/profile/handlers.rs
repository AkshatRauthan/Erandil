use crate::middleware::auth::optional_bearer_user_id;
use crate::modules::journal::daily::{
    DailySessionRecord, LinkedCoachingReportSummary, day_bounds_utc, local_date_in_tz,
    parse_tz_or_default,
};
use crate::modules::journal::handlers::{EnrichedJournalTrade, load_enriched_trades};
use crate::state::AppState;
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use chrono::{DateTime, Datelike, NaiveDate, Utc};
use chrono_tz::Tz;
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::Row;
use std::collections::{BTreeMap, HashMap, HashSet};
use uuid::Uuid;

const INDICATIVE_USD_INR: f64 = 84.50;
const MISTAKE_TAGS: &[&str] = &[
    "FOMO",
    "Over-sized",
    "Early Exit",
    "No SL",
    "Revenge Trade",
    "Moved SL",
];

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct ProfileOverviewQuery {
    pub mode: Option<String>,
    pub range: Option<String>,
    pub reporting_currency: Option<String>,
}

#[derive(Deserialize)]
pub struct IntegratedCalendarQuery {
    pub mode: Option<String>,
    pub month: Option<String>,
    pub tz: Option<String>,
    pub segments: Option<String>,
}

#[derive(Deserialize)]
pub struct IntegratedDayQuery {
    pub mode: Option<String>,
    pub tz: Option<String>,
    pub segments: Option<String>,
}

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct ProfileIdentity {
    pub user_id: Uuid,
    pub email: String,
    pub handle: Option<String>,
    pub display_name: Option<String>,
    pub bio: Option<String>,
    pub visible_segments: Vec<String>,
    pub totp_enabled: bool,
    pub timezone_mode: String,
    pub timezone_override: String,
    pub reporting_currency: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AccountSummaryItem {
    pub id: Uuid,
    pub mode: String,
    pub currency: String,
    pub initial_capital: f64,
    pub available_cash: f64,
    pub blocked_margin: f64,
    pub equity: f64,
    pub return_pct: f64,
    pub closed_trades: usize,
    pub realized_pnl: f64,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CurrencyFootprintCard {
    pub currency: String,
    pub initial_capital: f64,
    pub equity: f64,
    pub available_cash: f64,
    pub blocked_margin: f64,
    pub realized_pnl: f64,
    pub return_pct: f64,
    pub closed_trades: usize,
    pub account_ids: Vec<Uuid>,
}

#[derive(Debug, Clone, Serialize)]
pub struct IndexedCurvePoint {
    pub date: String,
    pub equity_in: f64,
    pub fno_in: f64,
    pub equity_us: f64,
    pub crypto: f64,
    pub composite: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SegmentBehavioralRow {
    pub segment: String,
    pub trades: usize,
    pub win_rate: f64,
    pub avg_r: f64,
    pub avg_rating: f64,
    pub mistake_rate: f64,
    pub review_coverage: f64,
    pub return_pct: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct RecentCrossSegmentTrade {
    pub trade_id: String,
    pub account_id: Uuid,
    pub sub_segment: String,
    pub segment: String,
    pub currency: String,
    pub symbol: String,
    pub direction: String,
    pub native_net_pnl: f64,
    pub return_pct: f64,
    pub r_multiple: Option<f64>,
    pub execution_rating: Option<i16>,
    pub setup_tags: Vec<String>,
    pub emotion_tags: Vec<String>,
    pub closed_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProfileOverviewResponse {
    pub identity: ProfileIdentity,
    pub mode: String,
    pub range: String,
    pub reporting_currency: String,
    pub fx_rate_usdinr: f64,
    pub fx_is_indicative: bool,
    pub combined_nav_estimate: f64,
    pub combined_initial_estimate: f64,
    pub combined_return_pct: f64,
    pub global_discipline_score: f64,
    pub cross_segment_win_rate: f64,
    pub avg_execution_rating: f64,
    pub active_streak_days: i32,
    pub active_challenges_count: usize,
    pub currency_cards: Vec<CurrencyFootprintCard>,
    pub all_accounts: Vec<AccountSummaryItem>,
    pub indexed_curve: Vec<IndexedCurvePoint>,
    pub segment_health: Vec<SegmentBehavioralRow>,
    pub recent_trades: Vec<RecentCrossSegmentTrade>,
}

#[derive(Debug, Clone, Serialize)]
pub struct IntegratedCurrencyDayPnl {
    pub currency: String,
    pub net_pnl: f64,
    pub return_pct: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct IntegratedSegmentDayInfo {
    pub sub_segment: String,
    pub segment: String,
    pub currency: String,
    pub net_pnl: f64,
    pub return_pct: f64,
    pub trade_count: usize,
    pub has_pre_notes: bool,
    pub has_post_notes: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct IntegratedCalendarDay {
    pub date: String,
    pub trade_count: usize,
    pub win_count: usize,
    pub win_rate: f64,
    pub total_r: f64,
    pub composite_return_pct: f64,
    pub est_base_pnl: f64,
    pub by_currency: Vec<IntegratedCurrencyDayPnl>,
    pub segments_traded: Vec<IntegratedSegmentDayInfo>,
    pub has_any_notes: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct IntegratedCalendarResponse {
    pub mode: String,
    pub month: String,
    pub timezone: String,
    pub reporting_currency: String,
    pub fx_rate_usdinr: f64,
    pub winning_days: usize,
    pub losing_days: usize,
    pub current_streak: i32,
    pub total_trades: usize,
    pub top_mistakes: Vec<(String, usize, f64)>, // (tag, count, avg_r)
    pub days: Vec<IntegratedCalendarDay>,
}

#[derive(Debug, Clone, Serialize)]
pub struct IntegratedDayTrade {
    pub trade_id: String,
    pub account_id: Uuid,
    pub sub_segment: String,
    pub segment: String,
    pub currency: String,
    pub symbol: String,
    pub direction: String,
    pub qty: String,
    pub entry_price: String,
    pub exit_price: String,
    pub native_net_pnl: f64,
    pub return_pct: f64,
    pub r_multiple: Option<f64>,
    pub execution_rating: Option<i16>,
    pub setup_tags: Vec<String>,
    pub emotion_tags: Vec<String>,
    pub opened_at: DateTime<Utc>,
    pub closed_at: DateTime<Utc>,
    pub segment_session_date: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct IntegratedIntradayPoint {
    pub time: DateTime<Utc>,
    pub cumulative_return_pct: f64,
    pub cumulative_r: f64,
    pub symbol: String,
    pub sub_segment: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct IntegratedDayResponse {
    pub mode: String,
    pub date: String,
    pub timezone: String,
    pub reporting_currency: String,
    pub fx_rate_usdinr: f64,
    pub total_trades: usize,
    pub win_rate: f64,
    pub total_r: f64,
    pub avg_rating: f64,
    pub by_currency: Vec<IntegratedCurrencyDayPnl>,
    pub intraday_curve: Vec<IntegratedIntradayPoint>,
    pub trades: Vec<IntegratedDayTrade>,
    pub sessions: Vec<DailySessionRecord>,
    pub linked_reports: Vec<LinkedCoachingReportSummary>,
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

pub fn classify_sub_segment(trade: &EnrichedJournalTrade) -> &'static str {
    let key = trade.instrument_key.to_uppercase();
    let is_option_suffix = (key.ends_with("CE") || key.ends_with("PE"))
        && key.len() > 2
        && key.as_bytes()[key.len() - 3].is_ascii_digit();
    if key.starts_with("BINANCE:") || trade.segment.eq_ignore_ascii_case("CRYPTO") {
        "CRYPTO"
    } else if trade.segment.eq_ignore_ascii_case("FNO")
        || key.starts_with("NFO:")
        || key.ends_with("_FUT")
        || key.ends_with("_CE")
        || key.ends_with("_PE")
        || is_option_suffix
    {
        "FNO_IN"
    } else if key.starts_with("NASDAQ:") || key.starts_with("NYSE:") || key.starts_with("US:") {
        "EQUITY_US"
    } else {
        "EQUITY_IN"
    }
}

pub fn segment_canonical_tz(sub_segment: &str) -> Tz {
    match sub_segment {
        "CRYPTO" => chrono_tz::UTC,
        "EQUITY_US" => chrono_tz::America::New_York,
        _ => chrono_tz::Asia::Kolkata,
    }
}

pub fn convert_currency(amount: f64, from: &str, to: &str, usd_inr: f64) -> f64 {
    let from_u = from.to_uppercase();
    let to_u = to.to_uppercase();
    let norm_from = if from_u == "USDT" { "USD" } else { from_u.as_str() };
    let norm_to = if to_u == "USDT" { "USD" } else { to_u.as_str() };
    if norm_from == norm_to {
        return amount;
    }
    match (norm_from, norm_to) {
        ("USD", "INR") => amount * usd_inr,
        ("INR", "USD") => amount / usd_inr,
        _ => amount,
    }
}

fn normalize_mode(raw: Option<&str>) -> &'static str {
    match raw.unwrap_or("LIVE_PAPER").trim().to_uppercase().as_str() {
        "REPLAY_SANDBOX" | "REPLAY" => "REPLAY_SANDBOX",
        _ => "LIVE_PAPER",
    }
}

fn parse_segments_filter(raw: Option<&str>) -> HashSet<String> {
    let all = ["EQUITY_IN", "EQUITY_US", "FNO_IN", "CRYPTO"];
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => s
            .split(',')
            .map(|p| p.trim().to_uppercase())
            .filter(|p| all.contains(&p.as_str()))
            .collect(),
        None => all.iter().map(|s| s.to_string()).collect(),
    }
}

fn has_mistake(trade: &EnrichedJournalTrade) -> bool {
    trade
        .emotion_tags
        .iter()
        .any(|t| MISTAKE_TAGS.iter().any(|m| m.eq_ignore_ascii_case(t)))
}

async fn resolve_user_id_for_profile(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<Uuid, (StatusCode, String)> {
    if let Some(uid) = optional_bearer_user_id(headers, state)? {
        return Ok(uid);
    }
    // Guest / dev mode: use first seeded user with accounts
    let row = sqlx::query("SELECT user_id FROM trading_accounts ORDER BY updated_at DESC LIMIT 1")
        .fetch_optional(&state.pool)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "no trading accounts found".to_string()))?;
    Ok(row.get("user_id"))
}

struct AccMeta {
    id: Uuid,
    mode: String,
    currency: String,
    initial_capital: f64,
    available_cash: f64,
    blocked_margin: f64,
    updated_at: DateTime<Utc>,
}

async fn load_user_accounts(state: &AppState, uid: Uuid) -> Result<Vec<AccMeta>, (StatusCode, String)> {
    let rows = sqlx::query(
        r#"
        SELECT id, mode, currency, initial_capital, available_cash, blocked_margin, updated_at
        FROM trading_accounts
        WHERE user_id = $1
        ORDER BY mode ASC, currency ASC
        "#,
    )
    .bind(uid)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(rows
        .into_iter()
        .map(|r| AccMeta {
            id: r.get("id"),
            mode: r.get("mode"),
            currency: r.get("currency"),
            initial_capital: r.get::<Decimal, _>("initial_capital").to_f64().unwrap_or(0.0),
            available_cash: r.get::<Decimal, _>("available_cash").to_f64().unwrap_or(0.0),
            blocked_margin: r.get::<Decimal, _>("blocked_margin").to_f64().unwrap_or(0.0),
            updated_at: r.get("updated_at"),
        })
        .collect())
}

fn parse_month(raw: Option<&str>, tz: Tz) -> Result<(NaiveDate, NaiveDate, String), (StatusCode, String)> {
    let fallback = Utc::now().with_timezone(&tz).date_naive();
    let (y, m) = if let Some(s) = raw.map(str::trim).filter(|v| !v.is_empty()) {
        let parts: Vec<&str> = s.split('-').collect();
        if parts.len() != 2 {
            return Err((StatusCode::BAD_REQUEST, "month must be YYYY-MM".to_string()));
        }
        let yy: i32 = parts[0].parse().map_err(|_| (StatusCode::BAD_REQUEST, "invalid year".to_string()))?;
        let mm: u32 = parts[1].parse().map_err(|_| (StatusCode::BAD_REQUEST, "invalid month".to_string()))?;
        if !(1..=12).contains(&mm) {
            return Err((StatusCode::BAD_REQUEST, "month must be 01..12".to_string()));
        }
        (yy, mm)
    } else {
        (fallback.year(), fallback.month())
    };
    let start = NaiveDate::from_ymd_opt(y, m, 1).ok_or((StatusCode::BAD_REQUEST, "invalid date".to_string()))?;
    let end = if m == 12 {
        NaiveDate::from_ymd_opt(y + 1, 1, 1)
    } else {
        NaiveDate::from_ymd_opt(y, m + 1, 1)
    }
    .ok_or((StatusCode::BAD_REQUEST, "invalid date".to_string()))?;
    Ok((start, end, format!("{y:04}-{m:02}")))
}

fn compute_day_streak(daily_returns: &BTreeMap<NaiveDate, f64>) -> i32 {
    let mut streak = 0i32;
    for (_, ret) in daily_returns.iter().rev() {
        if *ret == 0.0 {
            continue;
        }
        if streak == 0 {
            streak = if *ret > 0.0 { 1 } else { -1 };
        } else if streak > 0 && *ret > 0.0 {
            streak += 1;
        } else if streak < 0 && *ret < 0.0 {
            streak -= 1;
        } else {
            break;
        }
    }
    streak
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

pub async fn get_profile_overview(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<ProfileOverviewQuery>,
) -> Result<Json<ProfileOverviewResponse>, (StatusCode, String)> {
    let uid = resolve_user_id_for_profile(&state, &headers).await?;
    let mode = normalize_mode(q.mode.as_deref());
    let range = q.range.as_deref().unwrap_or("30D").trim().to_uppercase();
    let cutoff: Option<DateTime<Utc>> = match range.as_str() {
        "7D" => Some(Utc::now() - chrono::TimeDelta::days(7)),
        "30D" => Some(Utc::now() - chrono::TimeDelta::days(30)),
        "90D" => Some(Utc::now() - chrono::TimeDelta::days(90)),
        _ => None,
    };

    // Load user + public profile
    let urow = sqlx::query(
        r#"
        SELECT email, totp_enabled, timezone_mode, timezone_override, reporting_currency, created_at
        FROM users WHERE id = $1
        "#,
    )
    .bind(uid)
    .fetch_one(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let prow = sqlx::query(
        "SELECT handle, display_name, bio, visible_segments FROM public_profiles WHERE user_id = $1",
    )
    .bind(uid)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten();

    let saved_rep_cur: String = urow.get("reporting_currency");
    let reporting_currency = match q.reporting_currency.as_deref().map(str::to_uppercase).as_deref() {
        Some("USD") => "USD".to_string(),
        Some("INR") => "INR".to_string(),
        _ => saved_rep_cur.clone(),
    };

    let identity = ProfileIdentity {
        user_id: uid,
        email: urow.get("email"),
        handle: prow.as_ref().map(|r| r.get("handle")),
        display_name: prow.as_ref().map(|r| r.get("display_name")),
        bio: prow.as_ref().map(|r| r.get("bio")),
        visible_segments: prow
            .as_ref()
            .map(|r| r.get::<Vec<String>, _>("visible_segments"))
            .unwrap_or_default(),
        totp_enabled: urow.get("totp_enabled"),
        timezone_mode: urow.get("timezone_mode"),
        timezone_override: urow.get("timezone_override"),
        reporting_currency: reporting_currency.clone(),
        created_at: urow.get("created_at"),
    };

    let accounts = load_user_accounts(&state, uid).await?;
    let mut all_account_summaries = Vec::with_capacity(accounts.len());
    let mut mode_trades: Vec<(Uuid, String, f64, EnrichedJournalTrade)> = Vec::new();
    let mut mode_acc_map: HashMap<Uuid, (String, f64)> = HashMap::new();

    for acc in &accounts {
        let trades = load_enriched_trades(&state, acc.id).await.unwrap_or_default();
        let realized: f64 = trades.iter().map(|t| t.net_pnl.to_f64().unwrap_or(0.0)).sum();
        let equity = acc.available_cash + acc.blocked_margin;
        let ret_pct = if acc.initial_capital > 0.0 {
            (equity - acc.initial_capital) / acc.initial_capital * 100.0
        } else {
            0.0
        };
        all_account_summaries.push(AccountSummaryItem {
            id: acc.id,
            mode: acc.mode.clone(),
            currency: acc.currency.clone(),
            initial_capital: acc.initial_capital,
            available_cash: acc.available_cash,
            blocked_margin: acc.blocked_margin,
            equity,
            return_pct: ret_pct,
            closed_trades: trades.len(),
            realized_pnl: realized,
            updated_at: acc.updated_at,
        });

        if acc.mode == mode {
            mode_acc_map.insert(acc.id, (acc.currency.clone(), acc.initial_capital));
            for t in trades {
                if cutoff.map(|c| t.closed_at >= c).unwrap_or(true) {
                    mode_trades.push((acc.id, acc.currency.clone(), acc.initial_capital, t));
                }
            }
        }
    }

    // Group active-mode accounts into native currency cards (INR, USD, USDT)
    let mut currency_cards = Vec::new();
    let mut combined_nav_est = 0.0;
    let mut combined_init_est = 0.0;
    for cur in ["INR", "USD", "USDT"] {
        let subset: Vec<&AccountSummaryItem> = all_account_summaries
            .iter()
            .filter(|a| a.mode == mode && a.currency == cur)
            .collect();
        if subset.is_empty() {
            continue;
        }
        let init: f64 = subset.iter().map(|a| a.initial_capital).sum();
        let eq: f64 = subset.iter().map(|a| a.equity).sum();
        let avail: f64 = subset.iter().map(|a| a.available_cash).sum();
        let margin: f64 = subset.iter().map(|a| a.blocked_margin).sum();
        let real: f64 = subset.iter().map(|a| a.realized_pnl).sum();
        let ret = if init > 0.0 { (eq - init) / init * 100.0 } else { 0.0 };
        let cnt: usize = subset.iter().map(|a| a.closed_trades).sum();
        combined_nav_est += convert_currency(eq, cur, &reporting_currency, INDICATIVE_USD_INR);
        combined_init_est += convert_currency(init, cur, &reporting_currency, INDICATIVE_USD_INR);
        currency_cards.push(CurrencyFootprintCard {
            currency: cur.to_string(),
            initial_capital: init,
            equity: eq,
            available_cash: avail,
            blocked_margin: margin,
            realized_pnl: real,
            return_pct: ret,
            closed_trades: cnt,
            account_ids: subset.iter().map(|a| a.id).collect(),
        });
    }
    let combined_return_pct = if combined_init_est > 0.0 {
        (combined_nav_est - combined_init_est) / combined_init_est * 100.0
    } else {
        0.0
    };

    // Behavioral summary & segment health
    let tz = parse_tz_or_default(if identity.timezone_mode == "MANUAL_OVERRIDE" {
        Some(&identity.timezone_override)
    } else {
        Some("Asia/Kolkata")
    })
    .unwrap_or(chrono_tz::Asia::Kolkata);

    let mut seg_stats: HashMap<&'static str, Vec<(f64, &EnrichedJournalTrade)>> = HashMap::new();
    let mut daily_rets: BTreeMap<NaiveDate, f64> = BTreeMap::new();
    let mut daily_seg_rets: BTreeMap<NaiveDate, HashMap<&'static str, f64>> = BTreeMap::new();
    let mut total_wins = 0usize;
    let mut total_rating_sum = 0.0;
    let mut total_rating_cnt = 0.0;
    let mut total_mistakes = 0usize;
    let mut total_reviewed = 0usize;

    for (_, _, init_cap, t) in &mode_trades {
        let sub = classify_sub_segment(t);
        let pnl = t.net_pnl.to_f64().unwrap_or(0.0);
        let ret_pct = if *init_cap > 0.0 { pnl / *init_cap * 100.0 } else { t.return_pct };
        seg_stats.entry(sub).or_default().push((ret_pct, t));
        if pnl >= 0.0 {
            total_wins += 1;
        }
        if let Some(r) = t.execution_rating {
            total_rating_sum += r as f64;
            total_rating_cnt += 1.0;
        }
        if has_mistake(t) {
            total_mistakes += 1;
        }
        if t.reviewed {
            total_reviewed += 1;
        }
        let d = local_date_in_tz(t.closed_at, tz);
        *daily_rets.entry(d).or_insert(0.0) += ret_pct;
        *daily_seg_rets.entry(d).or_default().entry(sub).or_insert(0.0) += ret_pct;
    }

    let total_n = mode_trades.len();
    let cross_segment_win_rate = if total_n > 0 { total_wins as f64 / total_n as f64 * 100.0 } else { 0.0 };
    let avg_execution_rating = if total_rating_cnt > 0.0 { total_rating_sum / total_rating_cnt } else { 0.0 };
    let mistake_ratio = if total_n > 0 { total_mistakes as f64 / total_n as f64 } else { 0.0 };
    let review_ratio = if total_n > 0 { total_reviewed as f64 / total_n as f64 } else { 0.0 };
    let global_discipline_score = if total_n > 0 {
        let rating_part = (avg_execution_rating / 5.0) * 40.0;
        let clean_part = (1.0 - mistake_ratio) * 35.0;
        let review_part = review_ratio * 25.0;
        (rating_part + clean_part + review_part).clamp(0.0, 100.0)
    } else {
        0.0
    };

    let mut segment_health = Vec::new();
    for seg in ["EQUITY_IN", "FNO_IN", "EQUITY_US", "CRYPTO"] {
        let list = seg_stats.get(seg).map(|v| v.as_slice()).unwrap_or(&[]);
        let n = list.len();
        let w = list.iter().filter(|(_, t)| t.net_pnl >= Decimal::ZERO).count();
        let r_vals: Vec<f64> = list.iter().filter_map(|(_, t)| t.r_multiple).collect();
        let avg_r = if !r_vals.is_empty() { r_vals.iter().sum::<f64>() / r_vals.len() as f64 } else { 0.0 };
        let rt_vals: Vec<f64> = list.iter().filter_map(|(_, t)| t.execution_rating.map(|v| v as f64)).collect();
        let avg_rt = if !rt_vals.is_empty() { rt_vals.iter().sum::<f64>() / rt_vals.len() as f64 } else { 0.0 };
        let m_cnt = list.iter().filter(|(_, t)| has_mistake(t)).count();
        let rev_cnt = list.iter().filter(|(_, t)| t.reviewed).count();
        let ret_sum: f64 = list.iter().map(|(rp, _)| *rp).sum();
        segment_health.push(SegmentBehavioralRow {
            segment: seg.to_string(),
            trades: n,
            win_rate: if n > 0 { w as f64 / n as f64 * 100.0 } else { 0.0 },
            avg_r,
            avg_rating: avg_rt,
            mistake_rate: if n > 0 { m_cnt as f64 / n as f64 * 100.0 } else { 0.0 },
            review_coverage: if n > 0 { rev_cnt as f64 / n as f64 * 100.0 } else { 0.0 },
            return_pct: ret_sum,
        });
    }

    // Indexed-to-100 multi-segment curve
    let mut eq_in = 100.0;
    let mut fno_in = 100.0;
    let mut eq_us = 100.0;
    let mut cr = 100.0;
    let mut indexed_curve = Vec::new();
    for (d, seg_map) in &daily_seg_rets {
        eq_in *= 1.0 + seg_map.get("EQUITY_IN").copied().unwrap_or(0.0) / 100.0;
        fno_in *= 1.0 + seg_map.get("FNO_IN").copied().unwrap_or(0.0) / 100.0;
        eq_us *= 1.0 + seg_map.get("EQUITY_US").copied().unwrap_or(0.0) / 100.0;
        cr *= 1.0 + seg_map.get("CRYPTO").copied().unwrap_or(0.0) / 100.0;
        let composite = (eq_in + fno_in + eq_us + cr) / 4.0;
        indexed_curve.push(IndexedCurvePoint {
            date: d.format("%Y-%m-%d").to_string(),
            equity_in: eq_in,
            fno_in,
            equity_us: eq_us,
            crypto: cr,
            composite,
        });
    }

    // Recent top 8 cross-segment trades
    mode_trades.sort_by(|a, b| b.3.closed_at.cmp(&a.3.closed_at));
    let recent_trades = mode_trades
        .iter()
        .take(8)
        .map(|(aid, cur, init_cap, t)| {
            let pnl = t.net_pnl.to_f64().unwrap_or(0.0);
            RecentCrossSegmentTrade {
                trade_id: t.trade_id.clone(),
                account_id: *aid,
                sub_segment: classify_sub_segment(t).to_string(),
                segment: t.segment.clone(),
                currency: cur.clone(),
                symbol: t.symbol.clone(),
                direction: t.direction.clone(),
                native_net_pnl: pnl,
                return_pct: if *init_cap > 0.0 { pnl / *init_cap * 100.0 } else { t.return_pct },
                r_multiple: t.r_multiple,
                execution_rating: t.execution_rating,
                setup_tags: t.setup_tags.clone(),
                emotion_tags: t.emotion_tags.clone(),
                closed_at: t.closed_at,
            }
        })
        .collect();

    let active_challenges_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM prop_challenges WHERE user_id = $1 AND status = 'ACTIVE'",
    )
    .bind(uid)
    .fetch_one(&state.pool)
    .await
    .unwrap_or(0);

    Ok(Json(ProfileOverviewResponse {
        identity,
        mode: mode.to_string(),
        range,
        reporting_currency,
        fx_rate_usdinr: INDICATIVE_USD_INR,
        fx_is_indicative: true,
        combined_nav_estimate: combined_nav_est,
        combined_initial_estimate: combined_init_est,
        combined_return_pct,
        global_discipline_score,
        cross_segment_win_rate,
        avg_execution_rating,
        active_streak_days: compute_day_streak(&daily_rets),
        active_challenges_count: active_challenges_count as usize,
        currency_cards,
        all_accounts: all_account_summaries,
        indexed_curve,
        segment_health,
        recent_trades,
    }))
}

pub async fn get_integrated_calendar(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<IntegratedCalendarQuery>,
) -> Result<Json<IntegratedCalendarResponse>, (StatusCode, String)> {
    let uid = resolve_user_id_for_profile(&state, &headers).await?;
    let mode = normalize_mode(q.mode.as_deref());
    let tz = parse_tz_or_default(q.tz.as_deref())?;
    let (month_start, month_end, month_str) = parse_month(q.month.as_deref(), tz)?;
    let seg_filter = parse_segments_filter(q.segments.as_deref());

    let urow = sqlx::query("SELECT reporting_currency FROM users WHERE id = $1")
        .bind(uid)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten();
    let reporting_currency: String = urow
        .map(|r| r.get("reporting_currency"))
        .unwrap_or_else(|| "INR".to_string());

    let accounts: Vec<AccMeta> = load_user_accounts(&state, uid)
        .await?
        .into_iter()
        .filter(|a| a.mode == mode)
        .collect();
    let acc_ids: Vec<Uuid> = accounts.iter().map(|a| a.id).collect();

    // Load daily session notes for the month across all mode accounts
    let mut notes_by_date: HashMap<NaiveDate, HashMap<String, (bool, bool)>> = HashMap::new();
    if !acc_ids.is_empty() {
        let srows = sqlx::query(
            r#"
            SELECT session_date, segment, pre_market_notes, post_market_notes
            FROM daily_journal_sessions
            WHERE account_id = ANY($1) AND session_date >= $2 AND session_date < $3
            "#,
        )
        .bind(&acc_ids)
        .bind(month_start)
        .bind(month_end)
        .fetch_all(&state.pool)
        .await
        .unwrap_or_default();
        for r in srows {
            let d: NaiveDate = r.get("session_date");
            let seg: String = r.get("segment");
            let has_pre = !r.get::<String, _>("pre_market_notes").trim().is_empty();
            let has_post = !r.get::<String, _>("post_market_notes").trim().is_empty();
            notes_by_date.entry(d).or_default().insert(seg, (has_pre, has_post));
        }
    }

    let mut day_trades_map: BTreeMap<NaiveDate, Vec<(String, f64, EnrichedJournalTrade)>> = BTreeMap::new();
    let mut mistake_counts: HashMap<String, (usize, f64, usize)> = HashMap::new();

    for acc in &accounts {
        let trades = load_enriched_trades(&state, acc.id).await.unwrap_or_default();
        for t in trades {
            let sub = classify_sub_segment(&t);
            if !seg_filter.contains(sub) {
                continue;
            }
            let d = local_date_in_tz(t.closed_at, tz);
            if d < month_start || d >= month_end {
                continue;
            }
            for em in &t.emotion_tags {
                if MISTAKE_TAGS.iter().any(|m| m.eq_ignore_ascii_case(em)) {
                    let e = mistake_counts.entry(em.clone()).or_insert((0, 0.0, 0));
                    e.0 += 1;
                    if let Some(rm) = t.r_multiple {
                        e.1 += rm;
                        e.2 += 1;
                    }
                }
            }
            day_trades_map
                .entry(d)
                .or_default()
                .push((acc.currency.clone(), acc.initial_capital, t));
        }
    }

    let mut all_dates: BTreeMap<NaiveDate, ()> = BTreeMap::new();
    for d in day_trades_map.keys() {
        all_dates.insert(*d, ());
    }
    for d in notes_by_date.keys() {
        all_dates.insert(*d, ());
    }

    let mut days = Vec::new();
    let mut daily_rets: BTreeMap<NaiveDate, f64> = BTreeMap::new();
    let mut winning_days = 0usize;
    let mut losing_days = 0usize;
    let mut total_trades = 0usize;

    for (d, _) in all_dates {
        let list = day_trades_map.get(&d).map(|v| v.as_slice()).unwrap_or(&[]);
        let mut by_cur: HashMap<String, (f64, f64)> = HashMap::new();
        let mut by_seg: HashMap<String, (String, String, f64, f64, usize)> = HashMap::new();
        let mut wins = 0usize;
        let mut total_r = 0.0;
        let mut composite_ret = 0.0;
        let mut est_base_pnl = 0.0;

        for (cur, init_cap, t) in list {
            let pnl = t.net_pnl.to_f64().unwrap_or(0.0);
            let ret_pct = if *init_cap > 0.0 { pnl / *init_cap * 100.0 } else { t.return_pct };
            if pnl >= 0.0 {
                wins += 1;
            }
            total_r += t.r_multiple.unwrap_or(0.0);
            composite_ret += ret_pct;
            est_base_pnl += convert_currency(pnl, cur, &reporting_currency, INDICATIVE_USD_INR);
            let ce = by_cur.entry(cur.clone()).or_insert((0.0, 0.0));
            ce.0 += pnl;
            ce.1 += ret_pct;
            let sub = classify_sub_segment(t).to_string();
            let se = by_seg
                .entry(sub)
                .or_insert((t.segment.clone(), cur.clone(), 0.0, 0.0, 0));
            se.2 += pnl;
            se.3 += ret_pct;
            se.4 += 1;
        }

        let day_notes = notes_by_date.get(&d);
        let has_any_notes = day_notes
            .map(|m| m.values().any(|(pre, post)| *pre || *post))
            .unwrap_or(false);

        let segments_traded: Vec<IntegratedSegmentDayInfo> = by_seg
            .into_iter()
            .map(|(sub, (seg, cur, np, rp, cnt))| {
                let (hp, hpost) = day_notes
                    .and_then(|m| m.get(&seg))
                    .copied()
                    .unwrap_or((false, false));
                IntegratedSegmentDayInfo {
                    sub_segment: sub,
                    segment: seg,
                    currency: cur,
                    net_pnl: np,
                    return_pct: rp,
                    trade_count: cnt,
                    has_pre_notes: hp,
                    has_post_notes: hpost,
                }
            })
            .collect();

        let by_currency: Vec<IntegratedCurrencyDayPnl> = by_cur
            .into_iter()
            .map(|(currency, (net_pnl, return_pct))| IntegratedCurrencyDayPnl {
                currency,
                net_pnl,
                return_pct,
            })
            .collect();

        let tc = list.len();
        total_trades += tc;
        if tc > 0 {
            daily_rets.insert(d, composite_ret);
            if composite_ret > 0.0 {
                winning_days += 1;
            } else if composite_ret < 0.0 {
                losing_days += 1;
            }
        }

        days.push(IntegratedCalendarDay {
            date: d.format("%Y-%m-%d").to_string(),
            trade_count: tc,
            win_count: wins,
            win_rate: if tc > 0 { wins as f64 / tc as f64 * 100.0 } else { 0.0 },
            total_r,
            composite_return_pct: composite_ret,
            est_base_pnl,
            by_currency,
            segments_traded,
            has_any_notes,
        });
    }

    let mut top_mistakes: Vec<(String, usize, f64)> = mistake_counts
        .into_iter()
        .map(|(tag, (cnt, rsum, rcnt))| {
            let avg_r = if rcnt > 0 { rsum / rcnt as f64 } else { 0.0 };
            (tag, cnt, avg_r)
        })
        .collect();
    top_mistakes.sort_by(|a, b| b.1.cmp(&a.1));
    top_mistakes.truncate(6);

    Ok(Json(IntegratedCalendarResponse {
        mode: mode.to_string(),
        month: month_str,
        timezone: tz.name().to_string(),
        reporting_currency,
        fx_rate_usdinr: INDICATIVE_USD_INR,
        winning_days,
        losing_days,
        current_streak: compute_day_streak(&daily_rets),
        total_trades,
        top_mistakes,
        days,
    }))
}

pub async fn get_integrated_day(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(date_str): Path<String>,
    Query(q): Query<IntegratedDayQuery>,
) -> Result<Json<IntegratedDayResponse>, (StatusCode, String)> {
    let date = NaiveDate::parse_from_str(date_str.trim(), "%Y-%m-%d")
        .map_err(|_| (StatusCode::BAD_REQUEST, "date must be YYYY-MM-DD".to_string()))?;
    let uid = resolve_user_id_for_profile(&state, &headers).await?;
    let mode = normalize_mode(q.mode.as_deref());
    let tz = parse_tz_or_default(q.tz.as_deref())?;
    let seg_filter = parse_segments_filter(q.segments.as_deref());

    let urow = sqlx::query("SELECT reporting_currency FROM users WHERE id = $1")
        .bind(uid)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten();
    let reporting_currency: String = urow
        .map(|r| r.get("reporting_currency"))
        .unwrap_or_else(|| "INR".to_string());

    let accounts: Vec<AccMeta> = load_user_accounts(&state, uid)
        .await?
        .into_iter()
        .filter(|a| a.mode == mode)
        .collect();
    let acc_ids: Vec<Uuid> = accounts.iter().map(|a| a.id).collect();

    let mut day_trades: Vec<IntegratedDayTrade> = Vec::new();
    let mut by_cur: HashMap<String, (f64, f64)> = HashMap::new();
    let mut wins = 0usize;
    let mut total_r = 0.0;
    let mut rt_sum = 0.0;
    let mut rt_cnt = 0.0;

    for acc in &accounts {
        let trades = load_enriched_trades(&state, acc.id).await.unwrap_or_default();
        for t in trades {
            let sub = classify_sub_segment(&t);
            if !seg_filter.contains(sub) {
                continue;
            }
            if local_date_in_tz(t.closed_at, tz) != date {
                continue;
            }
            let pnl = t.net_pnl.to_f64().unwrap_or(0.0);
            let ret_pct = if acc.initial_capital > 0.0 {
                pnl / acc.initial_capital * 100.0
            } else {
                t.return_pct
            };
            if pnl >= 0.0 {
                wins += 1;
            }
            total_r += t.r_multiple.unwrap_or(0.0);
            if let Some(r) = t.execution_rating {
                rt_sum += r as f64;
                rt_cnt += 1.0;
            }
            let ce = by_cur.entry(acc.currency.clone()).or_insert((0.0, 0.0));
            ce.0 += pnl;
            ce.1 += ret_pct;

            let seg_date = local_date_in_tz(t.closed_at, segment_canonical_tz(sub))
                .format("%Y-%m-%d")
                .to_string();

            day_trades.push(IntegratedDayTrade {
                trade_id: t.trade_id,
                account_id: acc.id,
                sub_segment: sub.to_string(),
                segment: t.segment,
                currency: acc.currency.clone(),
                symbol: t.symbol,
                direction: t.direction,
                qty: t.qty.to_string(),
                entry_price: t.entry_price.to_string(),
                exit_price: t.exit_price.to_string(),
                native_net_pnl: pnl,
                return_pct: ret_pct,
                r_multiple: t.r_multiple,
                execution_rating: t.execution_rating,
                setup_tags: t.setup_tags,
                emotion_tags: t.emotion_tags,
                opened_at: t.opened_at,
                closed_at: t.closed_at,
                segment_session_date: seg_date,
            });
        }
    }

    day_trades.sort_by_key(|t| t.closed_at);
    let mut cum_ret = 0.0;
    let mut cum_r = 0.0;
    let intraday_curve: Vec<IntegratedIntradayPoint> = day_trades
        .iter()
        .map(|t| {
            cum_ret += t.return_pct;
            cum_r += t.r_multiple.unwrap_or(0.0);
            IntegratedIntradayPoint {
                time: t.closed_at,
                cumulative_return_pct: cum_ret,
                cumulative_r: cum_r,
                symbol: t.symbol.clone(),
                sub_segment: t.sub_segment.clone(),
            }
        })
        .collect();

    // Load matching daily_journal_sessions across all mode accounts
    let mut sessions = Vec::new();
    if !acc_ids.is_empty() {
        let rows = sqlx::query(
            r#"
            SELECT id, account_id, segment, session_date, market_tz,
                   pre_market_notes, post_market_notes, rules_for_tomorrow,
                   scores_json, linked_report_id, version, updated_at
            FROM daily_journal_sessions
            WHERE account_id = ANY($1) AND session_date = $2
            ORDER BY segment ASC
            "#,
        )
        .bind(&acc_ids)
        .bind(date)
        .fetch_all(&state.pool)
        .await
        .unwrap_or_default();

        for r in rows {
            let rv: Value = r.get("rules_for_tomorrow");
            let sv: Value = r.get("scores_json");
            let sd: NaiveDate = r.get("session_date");
            sessions.push(DailySessionRecord {
                id: Some(r.get("id")),
                account_id: r.get("account_id"),
                segment: r.get("segment"),
                session_date: sd.format("%Y-%m-%d").to_string(),
                market_tz: r.get("market_tz"),
                pre_market_notes: r.get("pre_market_notes"),
                post_market_notes: r.get("post_market_notes"),
                rules_for_tomorrow: serde_json::from_value(rv).unwrap_or_default(),
                scores_json: serde_json::from_value(sv).unwrap_or_default(),
                linked_report_id: r.get("linked_report_id"),
                version: r.get("version"),
                updated_at: r.get("updated_at"),
            });
        }
    }

    // Load matching DAILY_EOD AI coaching reports across all segments for this day
    let (day_start, day_end) = day_bounds_utc(date, tz);
    let rrows = sqlx::query(
        r#"
        SELECT report_id, report_type, segment, period_start, markdown_body, action_items, created_at
        FROM ai_coaching_reports
        WHERE user_id = $1 AND report_type = 'DAILY_EOD'
          AND period_start >= $2 AND period_start < $3
        ORDER BY created_at DESC
        "#,
    )
    .bind(uid)
    .bind(day_start)
    .bind(day_end)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let linked_reports = rrows
        .into_iter()
        .map(|r| LinkedCoachingReportSummary {
            report_id: r.get("report_id"),
            report_type: r.get("report_type"),
            segment: r.get("segment"),
            period_start: r.get("period_start"),
            markdown_body: r.get("markdown_body"),
            action_items: r.get("action_items"),
            created_at: r.get("created_at"),
        })
        .collect();

    let by_currency: Vec<IntegratedCurrencyDayPnl> = by_cur
        .into_iter()
        .map(|(currency, (net_pnl, return_pct))| IntegratedCurrencyDayPnl {
            currency,
            net_pnl,
            return_pct,
        })
        .collect();

    let total_trades = day_trades.len();
    Ok(Json(IntegratedDayResponse {
        mode: mode.to_string(),
        date: date.format("%Y-%m-%d").to_string(),
        timezone: tz.name().to_string(),
        reporting_currency,
        fx_rate_usdinr: INDICATIVE_USD_INR,
        total_trades,
        win_rate: if total_trades > 0 { wins as f64 / total_trades as f64 * 100.0 } else { 0.0 },
        total_r,
        avg_rating: if rt_cnt > 0.0 { rt_sum / rt_cnt } else { 0.0 },
        by_currency,
        intraday_curve,
        trades: day_trades,
        sessions,
        linked_reports,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_currencies_with_usdt_parity() {
        assert!((convert_currency(100.0, "USD", "INR", 84.5) - 8450.0).abs() < 1e-6);
        assert!((convert_currency(100.0, "USDT", "INR", 84.5) - 8450.0).abs() < 1e-6);
        assert!((convert_currency(8450.0, "INR", "USD", 84.5) - 100.0).abs() < 1e-6);
        assert!((convert_currency(50.0, "USDT", "USD", 84.5) - 50.0).abs() < 1e-6);
        assert!((convert_currency(500.0, "INR", "INR", 84.5) - 500.0).abs() < 1e-6);
    }

    #[test]
    fn classifies_sub_segments_correctly() {
        let mk = |key: &str, seg: &str| EnrichedJournalTrade {
            trade_id: "t".to_string(),
            symbol_id: 1,
            instrument_key: key.to_string(),
            exchange: "".to_string(),
            symbol: "".to_string(),
            segment: seg.to_string(),
            direction: "LONG".to_string(),
            qty: Decimal::ONE,
            entry_price: Decimal::ONE,
            exit_price: Decimal::ONE,
            gross_pnl: Decimal::ZERO,
            fees: Decimal::ZERO,
            net_pnl: Decimal::ZERO,
            return_pct: 0.0,
            opened_at: Utc::now(),
            closed_at: Utc::now(),
            holding_secs: 0,
            setup_tags: vec![],
            emotion_tags: vec![],
            execution_rating: None,
            planned_sl: None,
            planned_tp: None,
            r_multiple: None,
            markdown_notes: String::new(),
            study_snapshot_json: None,
            reviewed: false,
            updated_at: None,
        };
        assert_eq!(classify_sub_segment(&mk("NSE:RELIANCE", "EQUITY")), "EQUITY_IN");
        assert_eq!(classify_sub_segment(&mk("NASDAQ:NVDA", "EQUITY")), "EQUITY_US");
        assert_eq!(classify_sub_segment(&mk("NFO:NIFTY_FUT", "FNO")), "FNO_IN");
        assert_eq!(classify_sub_segment(&mk("BINANCE:BTCUSDT", "CRYPTO")), "CRYPTO");
    }
}
