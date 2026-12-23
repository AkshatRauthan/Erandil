use super::shared::{
    AccMeta, MISTAKE_TAGS, classify_sub_segment, compute_day_streak, convert_currency,
    live_usd_inr_rate, load_user_accounts, normalize_mode, parse_month, parse_segments_filter,
    resolve_user_id_for_profile, segment_canonical_tz,
};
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
use chrono::{DateTime, NaiveDate, Utc};
use rust_decimal::prelude::ToPrimitive;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::Row;
use std::collections::{BTreeMap, HashMap};
use uuid::Uuid;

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
            est_base_pnl += convert_currency(pnl, cur, &reporting_currency, live_usd_inr_rate());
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
        fx_rate_usdinr: live_usd_inr_rate(),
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
        fx_rate_usdinr: live_usd_inr_rate(),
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

