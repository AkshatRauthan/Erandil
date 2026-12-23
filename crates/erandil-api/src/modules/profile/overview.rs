use super::shared::{
    classify_sub_segment, compute_day_streak, convert_currency, has_mistake, live_usd_inr_rate,
    load_user_accounts, normalize_mode, resolve_user_id_for_profile,
};
use crate::modules::journal::daily::{local_date_in_tz, parse_tz_or_default};
use crate::modules::journal::handlers::{EnrichedJournalTrade, load_enriched_trades};
use crate::state::AppState;
use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
};
use chrono::{DateTime, NaiveDate, Utc};
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::collections::{BTreeMap, HashMap};
use uuid::Uuid;

#[derive(Deserialize)]
pub struct ProfileOverviewQuery {
    pub mode: Option<String>,
    pub range: Option<String>,
    pub reporting_currency: Option<String>,
}

#[derive(Deserialize)]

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
    let live_usdinr = live_usd_inr_rate();
    let fx_stale = crate::daemons::fx::get_live_rate_per_usd("INR").is_stale;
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
        let (rate_to_rep, _) = crate::daemons::fx::get_cross_rate_live(cur, &reporting_currency, "LIVE_PEG");
        let _ = convert_currency;
        combined_nav_est += eq * rate_to_rep;
        combined_init_est += init * rate_to_rep;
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
        fx_rate_usdinr: live_usdinr,
        fx_is_indicative: fx_stale,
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

