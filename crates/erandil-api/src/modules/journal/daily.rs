use crate::middleware::auth::optional_bearer_user_id;
use crate::modules::journal::handlers::{
    EnrichedJournalTrade, load_enriched_trades, resolve_aid,
};
use crate::state::AppState;
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Datelike, NaiveDate, NaiveTime, TimeZone, Utc};
use chrono_tz::Tz;
use erandil_domain::{Fill, Side};
use erandil_storage::list_fills_chronological;
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::Row;
use std::collections::{BTreeMap, HashMap};
use std::str::FromStr;
use uuid::Uuid;

// ---------------------------------------------------------------------------
// Query / Body / Response types
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct CalendarQuery {
    pub account_id: Option<Uuid>,
    pub segment: Option<String>,
    pub month: Option<String>, // YYYY-MM
    pub tz: Option<String>,
}

#[derive(Deserialize)]
pub struct DayQuery {
    pub account_id: Option<Uuid>,
    pub segment: Option<String>,
    pub tz: Option<String>,
}

#[derive(Deserialize)]
pub struct TimelineQuery {
    pub account_id: Option<Uuid>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DailyScores {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub discipline: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub risk_management: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub execution: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub emotional_control: Option<u8>,
}

impl DailyScores {
    pub fn avg(&self) -> Option<f64> {
        let mut sum = 0.0;
        let mut cnt = 0.0;
        for v in [
            self.discipline,
            self.risk_management,
            self.execution,
            self.emotional_control,
        ]
        .into_iter()
        .flatten()
        {
            sum += v as f64;
            cnt += 1.0;
        }
        if cnt > 0.0 { Some(sum / cnt) } else { None }
    }

    pub fn validate(&self) -> Result<(), (StatusCode, String)> {
        for (name, v) in [
            ("discipline", self.discipline),
            ("risk_management", self.risk_management),
            ("execution", self.execution),
            ("emotional_control", self.emotional_control),
        ] {
            if let Some(n) = v
                && !(1..=10).contains(&n)
            {
                return Err((
                    StatusCode::BAD_REQUEST,
                    format!("{name} score must be between 1 and 10"),
                ));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DailySessionRecord {
    pub id: Option<Uuid>,
    pub account_id: Uuid,
    pub segment: String,
    pub session_date: String,
    pub market_tz: String,
    pub pre_market_notes: String,
    pub post_market_notes: String,
    pub rules_for_tomorrow: Vec<String>,
    pub scores_json: DailyScores,
    pub linked_report_id: Option<Uuid>,
    pub version: i32,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CalendarDaySummary {
    pub date: String,
    pub net_pnl: f64,
    pub trades: usize,
    pub wins: usize,
    pub win_rate: f64,
    pub has_pre_notes: bool,
    pub has_post_notes: bool,
    pub is_no_trade_day: bool,
    pub avg_score: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CalendarSummary {
    pub winning_days: usize,
    pub losing_days: usize,
    pub flat_days: usize,
    pub current_streak: i32, // positive = win streak, negative = loss streak
    pub best_win_streak: usize,
    pub month_net_pnl: f64,
    pub total_trades: usize,
    pub logged_days: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct JournalCalendarResponse {
    pub month: String,
    pub segment: String,
    pub timezone: String,
    pub summary: CalendarSummary,
    pub days: Vec<CalendarDaySummary>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DailyKpis {
    pub net_pnl: f64,
    pub total_trades: usize,
    pub wins: usize,
    pub losses: usize,
    pub win_rate: f64,
    pub profit_factor: f64,
    pub avg_win: f64,
    pub avg_loss: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct IntradayPnlPoint {
    pub time: DateTime<Utc>,
    pub cumulative_pnl: f64,
    pub trade_pnl: f64,
    pub symbol: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DayTradeItem {
    #[serde(flatten)]
    pub trade: EnrichedJournalTrade,
    pub is_overnight_open: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct LinkedCoachingReportSummary {
    pub report_id: Uuid,
    pub report_type: String,
    pub segment: String,
    pub period_start: DateTime<Utc>,
    pub markdown_body: String,
    pub action_items: Value,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct JournalDayResponse {
    pub session_date: String,
    pub segment: String,
    pub timezone: String,
    pub session: DailySessionRecord,
    pub kpis: DailyKpis,
    pub intraday_curve: Vec<IntradayPnlPoint>,
    pub trades: Vec<DayTradeItem>,
    pub linked_report: Option<LinkedCoachingReportSummary>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PutDailySessionBody {
    pub account_id: Option<Uuid>,
    pub segment: String,
    pub market_tz: Option<String>,
    pub pre_market_notes: Option<String>,
    pub post_market_notes: Option<String>,
    pub rules_for_tomorrow: Option<Vec<String>>,
    pub scores_json: Option<DailyScores>,
    pub linked_report_id: Option<Uuid>,
    pub expected_version: Option<i32>,
    #[serde(default)]
    pub force: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct TimelineLeg {
    pub fill_id: Uuid,
    pub order_id: Uuid,
    pub executed_at: DateTime<Utc>,
    pub side: String,
    pub leg_type: &'static str, // ENTRY | ADD | PARTIAL_EXIT | EXIT
    pub qty: Decimal,
    pub price: Decimal,
    pub fee: Decimal,
    pub running_net_qty: Decimal,
    pub running_avg_price: Decimal,
    pub leg_realized_pnl: Decimal,
    pub cumulative_realized_pnl: Decimal,
}

#[derive(Debug, Clone, Serialize)]
pub struct TradeTimelineResponse {
    pub trade_id: String,
    pub symbol_id: u32,
    pub total_fees: Decimal,
    pub total_realized_pnl: Decimal,
    pub legs: Vec<TimelineLeg>,
}

// ---------------------------------------------------------------------------
// DST-safe timezone & date helpers
// ---------------------------------------------------------------------------

pub fn parse_tz_or_default(raw: Option<&str>) -> Result<Tz, (StatusCode, String)> {
    let s = raw.map(str::trim).filter(|v| !v.is_empty());
    match s {
        Some(name) => Tz::from_str(name)
            .map_err(|_| (StatusCode::BAD_REQUEST, format!("invalid IANA timezone: {name}"))),
        None => Ok(chrono_tz::Asia::Kolkata),
    }
}

pub fn normalize_segment(raw: Option<&str>) -> Result<&'static str, (StatusCode, String)> {
    match raw.unwrap_or("EQUITY").trim().to_uppercase().as_str() {
        "EQUITY" | "ALL" => Ok("EQUITY"),
        "FNO" => Ok("FNO"),
        "CRYPTO" => Ok("CRYPTO"),
        other => Err((
            StatusCode::BAD_REQUEST,
            format!("invalid segment '{other}'; expected EQUITY, FNO, or CRYPTO"),
        )),
    }
}

pub fn local_date_in_tz(ts: DateTime<Utc>, tz: Tz) -> NaiveDate {
    ts.with_timezone(&tz).date_naive()
}

/// Computes DST-safe UTC bounds `[start_utc, end_utc)` for a local calendar date in `tz`.
pub fn day_bounds_utc(date: NaiveDate, tz: Tz) -> (DateTime<Utc>, DateTime<Utc>) {
    let start_naive = date.and_time(NaiveTime::MIN);
    let next_date = date.succ_opt().unwrap_or(date);
    let end_naive = next_date.and_time(NaiveTime::MIN);

    let resolve = |naive| {
        tz.from_local_datetime(&naive)
            .earliest()
            .or_else(|| tz.from_local_datetime(&naive).latest())
            .map(|dt| dt.with_timezone(&Utc))
            .unwrap_or_else(|| Utc.from_utc_datetime(&naive))
    };

    (resolve(start_naive), resolve(end_naive))
}

fn parse_year_month(raw: Option<&str>, tz: Tz) -> Result<(NaiveDate, NaiveDate, String), (StatusCode, String)> {
    let fallback = Utc::now().with_timezone(&tz).date_naive();
    let (year, month) = if let Some(s) = raw.map(str::trim).filter(|v| !v.is_empty()) {
        let parts: Vec<&str> = s.split('-').collect();
        if parts.len() != 2 {
            return Err((StatusCode::BAD_REQUEST, "month must be YYYY-MM".to_string()));
        }
        let y: i32 = parts[0]
            .parse()
            .map_err(|_| (StatusCode::BAD_REQUEST, "invalid year in month".to_string()))?;
        let m: u32 = parts[1]
            .parse()
            .map_err(|_| (StatusCode::BAD_REQUEST, "invalid month number".to_string()))?;
        if !(1..=12).contains(&m) {
            return Err((StatusCode::BAD_REQUEST, "month must be between 01 and 12".to_string()));
        }
        (y, m)
    } else {
        (fallback.year(), fallback.month())
    };

    let start = NaiveDate::from_ymd_opt(year, month, 1)
        .ok_or((StatusCode::BAD_REQUEST, "invalid month start date".to_string()))?;
    let end = if month == 12 {
        NaiveDate::from_ymd_opt(year + 1, 1, 1)
    } else {
        NaiveDate::from_ymd_opt(year, month + 1, 1)
    }
    .ok_or((StatusCode::BAD_REQUEST, "invalid month end date".to_string()))?;
    Ok((start, end, format!("{year:04}-{month:02}")))
}

fn parse_trade_id(trade_id: &str) -> Result<(u32, i64, i64), (StatusCode, String)> {
    let parts: Vec<&str> = trade_id.split('_').collect();
    if parts.len() != 4 || parts[0] != "trd" {
        return Err((StatusCode::BAD_REQUEST, "invalid trade_id format".to_string()));
    }
    let sym: u32 = parts[1]
        .parse()
        .map_err(|_| (StatusCode::BAD_REQUEST, "invalid symbol_id in trade_id".to_string()))?;
    let open_ms: i64 = parts[2]
        .parse()
        .map_err(|_| (StatusCode::BAD_REQUEST, "invalid opened_at in trade_id".to_string()))?;
    let close_ms: i64 = parts[3]
        .parse()
        .map_err(|_| (StatusCode::BAD_REQUEST, "invalid closed_at in trade_id".to_string()))?;
    Ok((sym, open_ms, close_ms))
}

/// Pure function to classify chronological fills belonging to a single symbol round-trip.
pub fn build_timeline_legs(fills: &[Fill]) -> Vec<TimelineLeg> {
    let mut legs = Vec::with_capacity(fills.len());
    let mut running_qty = Decimal::ZERO; // signed: +long, -short
    let mut running_avg = Decimal::ZERO;
    let mut cum_pnl = Decimal::ZERO;

    for f in fills {
        let signed = match f.side {
            Side::Buy => f.qty,
            Side::Sell => -f.qty,
        };
        let fee = f.brokerage + f.exchange_fee + f.taxes;
        let prev_qty = running_qty;
        let mut leg_pnl = -fee;
        let leg_type: &'static str;

        if prev_qty == Decimal::ZERO {
            leg_type = "ENTRY";
            running_qty = signed;
            running_avg = f.price;
        } else if (prev_qty > Decimal::ZERO && signed > Decimal::ZERO)
            || (prev_qty < Decimal::ZERO && signed < Decimal::ZERO)
        {
            leg_type = "ADD";
            let total_abs = prev_qty.abs() + signed.abs();
            if total_abs > Decimal::ZERO {
                running_avg = (running_avg * prev_qty.abs() + f.price * signed.abs()) / total_abs;
            }
            running_qty = prev_qty + signed;
        } else {
            let close_qty = prev_qty.abs().min(signed.abs());
            let dir_sign = if prev_qty > Decimal::ZERO {
                Decimal::ONE
            } else {
                -Decimal::ONE
            };
            leg_pnl += (f.price - running_avg) * close_qty * dir_sign;
            let new_qty = prev_qty + signed;
            if new_qty == Decimal::ZERO {
                leg_type = "EXIT";
                running_qty = Decimal::ZERO;
                running_avg = Decimal::ZERO;
            } else if (prev_qty > Decimal::ZERO && new_qty < Decimal::ZERO)
                || (prev_qty < Decimal::ZERO && new_qty > Decimal::ZERO)
            {
                leg_type = "EXIT";
                running_qty = new_qty;
                running_avg = f.price;
            } else {
                leg_type = "PARTIAL_EXIT";
                running_qty = new_qty;
            }
        }

        cum_pnl += leg_pnl;
        legs.push(TimelineLeg {
            fill_id: f.id,
            order_id: f.order_id,
            executed_at: f.executed_at,
            side: format!("{:?}", f.side).to_uppercase(),
            leg_type,
            qty: f.qty,
            price: f.price,
            fee,
            running_net_qty: running_qty,
            running_avg_price: running_avg,
            leg_realized_pnl: leg_pnl,
            cumulative_realized_pnl: cum_pnl,
        });
    }

    legs
}

fn row_to_session(row: &sqlx::postgres::PgRow) -> DailySessionRecord {
    let rules_val: Value = row.get("rules_for_tomorrow");
    let scores_val: Value = row.get("scores_json");
    let date: NaiveDate = row.get("session_date");
    DailySessionRecord {
        id: Some(row.get("id")),
        account_id: row.get("account_id"),
        segment: row.get("segment"),
        session_date: date.format("%Y-%m-%d").to_string(),
        market_tz: row.get("market_tz"),
        pre_market_notes: row.get("pre_market_notes"),
        post_market_notes: row.get("post_market_notes"),
        rules_for_tomorrow: serde_json::from_value(rules_val).unwrap_or_default(),
        scores_json: serde_json::from_value(scores_val).unwrap_or_default(),
        linked_report_id: row.get("linked_report_id"),
        version: row.get("version"),
        updated_at: row.get("updated_at"),
    }
}

fn compute_streaks(days: &[CalendarDaySummary]) -> (i32, usize) {
    let mut best_win = 0usize;
    let mut run_win = 0usize;
    for d in days {
        if d.trades == 0 {
            continue;
        }
        if d.net_pnl > 0.0 {
            run_win += 1;
            if run_win > best_win {
                best_win = run_win;
            }
        } else if d.net_pnl < 0.0 {
            run_win = 0;
        }
    }

    let mut current = 0i32;
    for d in days.iter().rev() {
        if d.trades == 0 || d.net_pnl == 0.0 {
            continue;
        }
        if current == 0 {
            current = if d.net_pnl > 0.0 { 1 } else { -1 };
        } else if current > 0 && d.net_pnl > 0.0 {
            current += 1;
        } else if current < 0 && d.net_pnl < 0.0 {
            current -= 1;
        } else {
            break;
        }
    }
    (current, best_win)
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

pub async fn get_journal_calendar(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<CalendarQuery>,
) -> Result<Json<JournalCalendarResponse>, (StatusCode, String)> {
    let aid = resolve_aid(&state, &headers, q.account_id).await?;
    let segment = normalize_segment(q.segment.as_deref())?;
    let tz = parse_tz_or_default(q.tz.as_deref())?;
    let (month_start, month_end, month_str) = parse_year_month(q.month.as_deref(), tz)?;

    let mut trades = load_enriched_trades(&state, aid).await?;
    trades.retain(|t| t.segment.eq_ignore_ascii_case(segment));

    let mut trade_map: BTreeMap<NaiveDate, (f64, usize, usize)> = BTreeMap::new();
    for t in &trades {
        let d = local_date_in_tz(t.closed_at, tz);
        if d >= month_start && d < month_end {
            let entry = trade_map.entry(d).or_insert((0.0, 0, 0));
            let pnl = t.net_pnl.to_f64().unwrap_or(0.0);
            entry.0 += pnl;
            entry.1 += 1;
            if pnl >= 0.0 {
                entry.2 += 1;
            }
        }
    }

    let rows = sqlx::query(
        r#"
        SELECT id, account_id, segment, session_date, market_tz,
               pre_market_notes, post_market_notes, rules_for_tomorrow,
               scores_json, linked_report_id, version, updated_at
        FROM daily_journal_sessions
        WHERE account_id = $1 AND segment = $2 AND session_date >= $3 AND session_date < $4
        ORDER BY session_date ASC
        "#,
    )
    .bind(aid)
    .bind(segment)
    .bind(month_start)
    .bind(month_end)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut session_map: HashMap<NaiveDate, DailySessionRecord> = HashMap::new();
    for r in rows {
        let date: NaiveDate = r.get("session_date");
        session_map.insert(date, row_to_session(&r));
    }

    let mut all_dates: BTreeMap<NaiveDate, ()> = BTreeMap::new();
    for d in trade_map.keys() {
        all_dates.insert(*d, ());
    }
    for d in session_map.keys() {
        all_dates.insert(*d, ());
    }

    let mut days = Vec::with_capacity(all_dates.len());
    let mut winning_days = 0usize;
    let mut losing_days = 0usize;
    let mut flat_days = 0usize;
    let mut month_net_pnl = 0.0;
    let mut total_trades = 0usize;
    let mut logged_days = 0usize;

    for (d, _) in all_dates {
        let (net_pnl, trades_cnt, wins) = trade_map.get(&d).copied().unwrap_or((0.0, 0, 0));
        let sess = session_map.get(&d);
        let has_pre = sess.map(|s| !s.pre_market_notes.trim().is_empty()).unwrap_or(false);
        let has_post = sess.map(|s| !s.post_market_notes.trim().is_empty()).unwrap_or(false);
        let avg_score = sess.and_then(|s| s.scores_json.avg());

        if has_pre || has_post || avg_score.is_some() {
            logged_days += 1;
        }
        month_net_pnl += net_pnl;
        total_trades += trades_cnt;
        if trades_cnt > 0 {
            if net_pnl > 0.0 {
                winning_days += 1;
            } else if net_pnl < 0.0 {
                losing_days += 1;
            } else {
                flat_days += 1;
            }
        }

        days.push(CalendarDaySummary {
            date: d.format("%Y-%m-%d").to_string(),
            net_pnl,
            trades: trades_cnt,
            wins,
            win_rate: if trades_cnt > 0 {
                wins as f64 / trades_cnt as f64 * 100.0
            } else {
                0.0
            },
            has_pre_notes: has_pre,
            has_post_notes: has_post,
            is_no_trade_day: trades_cnt == 0,
            avg_score,
        });
    }

    let (current_streak, best_win_streak) = compute_streaks(&days);

    Ok(Json(JournalCalendarResponse {
        month: month_str,
        segment: segment.to_string(),
        timezone: tz.name().to_string(),
        summary: CalendarSummary {
            winning_days,
            losing_days,
            flat_days,
            current_streak,
            best_win_streak,
            month_net_pnl,
            total_trades,
            logged_days,
        },
        days,
    }))
}

pub async fn get_journal_day(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(date_str): Path<String>,
    Query(q): Query<DayQuery>,
) -> Result<Json<JournalDayResponse>, (StatusCode, String)> {
    let date = NaiveDate::parse_from_str(date_str.trim(), "%Y-%m-%d")
        .map_err(|_| (StatusCode::BAD_REQUEST, "date must be YYYY-MM-DD".to_string()))?;
    let aid = resolve_aid(&state, &headers, q.account_id).await?;
    let segment = normalize_segment(q.segment.as_deref())?;
    let tz = parse_tz_or_default(q.tz.as_deref())?;

    let sess_row = sqlx::query(
        r#"
        SELECT id, account_id, segment, session_date, market_tz,
               pre_market_notes, post_market_notes, rules_for_tomorrow,
               scores_json, linked_report_id, version, updated_at
        FROM daily_journal_sessions
        WHERE account_id = $1 AND segment = $2 AND session_date = $3
        "#,
    )
    .bind(aid)
    .bind(segment)
    .bind(date)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let session = sess_row
        .as_ref()
        .map(row_to_session)
        .unwrap_or(DailySessionRecord {
            id: None,
            account_id: aid,
            segment: segment.to_string(),
            session_date: date.format("%Y-%m-%d").to_string(),
            market_tz: tz.name().to_string(),
            pre_market_notes: String::new(),
            post_market_notes: String::new(),
            rules_for_tomorrow: Vec::new(),
            scores_json: DailyScores::default(),
            linked_report_id: None,
            version: 0,
            updated_at: None,
        });

    let all_trades = load_enriched_trades(&state, aid).await?;
    let mut closed_today: Vec<EnrichedJournalTrade> = Vec::new();
    let mut overnight_opened: Vec<EnrichedJournalTrade> = Vec::new();

    for t in all_trades {
        if !t.segment.eq_ignore_ascii_case(segment) {
            continue;
        }
        let close_d = local_date_in_tz(t.closed_at, tz);
        let open_d = local_date_in_tz(t.opened_at, tz);
        if close_d == date {
            closed_today.push(t);
        } else if open_d == date && close_d > date {
            overnight_opened.push(t);
        }
    }

    closed_today.sort_by_key(|t| t.closed_at);

    let mut cum_pnl = 0.0;
    let mut wins_vec = Vec::new();
    let mut losses_vec = Vec::new();
    let mut intraday_curve = Vec::with_capacity(closed_today.len());

    for t in &closed_today {
        let pnl = t.net_pnl.to_f64().unwrap_or(0.0);
        cum_pnl += pnl;
        if pnl >= 0.0 {
            wins_vec.push(pnl);
        } else {
            losses_vec.push(pnl.abs());
        }
        intraday_curve.push(IntradayPnlPoint {
            time: t.closed_at,
            cumulative_pnl: cum_pnl,
            trade_pnl: pnl,
            symbol: t.symbol.clone(),
        });
    }

    let gross_w: f64 = wins_vec.iter().sum();
    let gross_l: f64 = losses_vec.iter().sum();
    let total_closed = closed_today.len();
    let kpis = DailyKpis {
        net_pnl: cum_pnl,
        total_trades: total_closed,
        wins: wins_vec.len(),
        losses: losses_vec.len(),
        win_rate: if total_closed > 0 {
            wins_vec.len() as f64 / total_closed as f64 * 100.0
        } else {
            0.0
        },
        profit_factor: if gross_l > 0.0 {
            gross_w / gross_l
        } else if gross_w > 0.0 {
            99.0
        } else {
            0.0
        },
        avg_win: if !wins_vec.is_empty() {
            gross_w / wins_vec.len() as f64
        } else {
            0.0
        },
        avg_loss: if !losses_vec.is_empty() {
            gross_l / losses_vec.len() as f64
        } else {
            0.0
        },
    };

    let mut day_trades: Vec<DayTradeItem> = closed_today
        .into_iter()
        .map(|trade| DayTradeItem {
            trade,
            is_overnight_open: false,
        })
        .collect();
    for trade in overnight_opened {
        day_trades.push(DayTradeItem {
            trade,
            is_overnight_open: true,
        });
    }

    // Lookup linked DAILY_EOD report if available
    let (day_start, day_end) = day_bounds_utc(date, tz);
    let report_row = if let Some(rid) = session.linked_report_id {
        sqlx::query(
            r#"
            SELECT report_id, report_type, segment, period_start, markdown_body, action_items, created_at
            FROM ai_coaching_reports
            WHERE report_id = $1
            "#,
        )
        .bind(rid)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten()
    } else if let Ok(Some(uid)) = optional_bearer_user_id(&headers, &state) {
        let seg_match: &[&str] = match segment {
            "FNO" => &["FNO_IN"],
            "CRYPTO" => &["CRYPTO"],
            _ => &["EQUITY_IN", "EQUITY_US"],
        };
        sqlx::query(
            r#"
            SELECT report_id, report_type, segment, period_start, markdown_body, action_items, created_at
            FROM ai_coaching_reports
            WHERE user_id = $1
              AND report_type = 'DAILY_EOD'
              AND segment = ANY($2)
              AND period_start >= $3 AND period_start < $4
            ORDER BY created_at DESC
            LIMIT 1
            "#,
        )
        .bind(uid)
        .bind(seg_match)
        .bind(day_start)
        .bind(day_end)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten()
    } else {
        None
    };

    let linked_report = report_row.map(|r| LinkedCoachingReportSummary {
        report_id: r.get("report_id"),
        report_type: r.get("report_type"),
        segment: r.get("segment"),
        period_start: r.get("period_start"),
        markdown_body: r.get("markdown_body"),
        action_items: r.get("action_items"),
        created_at: r.get("created_at"),
    });

    Ok(Json(JournalDayResponse {
        session_date: date.format("%Y-%m-%d").to_string(),
        segment: segment.to_string(),
        timezone: tz.name().to_string(),
        session,
        kpis,
        intraday_curve,
        trades: day_trades,
        linked_report,
    }))
}

pub async fn put_journal_day(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(date_str): Path<String>,
    Json(body): Json<PutDailySessionBody>,
) -> Response {
    let date = match NaiveDate::parse_from_str(date_str.trim(), "%Y-%m-%d") {
        Ok(d) => d,
        Err(_) => {
            return (StatusCode::BAD_REQUEST, "date must be YYYY-MM-DD".to_string()).into_response();
        }
    };
    let aid = match resolve_aid(&state, &headers, body.account_id).await {
        Ok(id) => id,
        Err(e) => return e.into_response(),
    };
    let segment = match normalize_segment(Some(&body.segment)) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    let market_tz = match parse_tz_or_default(body.market_tz.as_deref()) {
        Ok(tz) => tz.name().to_string(),
        Err(e) => return e.into_response(),
    };
    let scores = body.scores_json.unwrap_or_default();
    if let Err(e) = scores.validate() {
        return e.into_response();
    }
    let mut rules = body.rules_for_tomorrow.unwrap_or_default();
    if rules.len() > 3 {
        return (
            StatusCode::BAD_REQUEST,
            "rules_for_tomorrow supports at most 3 items".to_string(),
        )
            .into_response();
    }
    rules = rules
        .into_iter()
        .map(|s| s.trim().to_string())
        .collect();

    let acc_row = match sqlx::query("SELECT user_id FROM trading_accounts WHERE id = $1")
        .bind(aid)
        .fetch_optional(&state.pool)
        .await
    {
        Ok(Some(r)) => r,
        Ok(None) => return (StatusCode::NOT_FOUND, "account not found".to_string()).into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    let user_id: Uuid = acc_row.get("user_id");

    let existing_row = match sqlx::query(
        r#"
        SELECT id, account_id, segment, session_date, market_tz,
               pre_market_notes, post_market_notes, rules_for_tomorrow,
               scores_json, linked_report_id, version, updated_at
        FROM daily_journal_sessions
        WHERE account_id = $1 AND segment = $2 AND session_date = $3
        "#,
    )
    .bind(aid)
    .bind(segment)
    .bind(date)
    .fetch_optional(&state.pool)
    .await
    {
        Ok(r) => r,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };

    if let Some(ref ex) = existing_row {
        let server_version: i32 = ex.get("version");
        if !body.force
            && let Some(expected) = body.expected_version
            && expected != server_version
        {
            let server_session = row_to_session(ex);
            return (
                StatusCode::CONFLICT,
                Json(serde_json::json!({
                    "error": "VERSION_CONFLICT",
                    "server_session": server_session,
                })),
            )
                .into_response();
        }
    }

    let pre = body.pre_market_notes.unwrap_or_default();
    let post = body.post_market_notes.unwrap_or_default();
    let rules_json = serde_json::to_value(&rules).unwrap_or_else(|_| serde_json::json!([]));
    let scores_val = serde_json::to_value(&scores).unwrap_or_else(|_| serde_json::json!({}));

    let saved = if existing_row.is_some() {
        sqlx::query(
            r#"
            UPDATE daily_journal_sessions
            SET pre_market_notes   = $1,
                post_market_notes  = $2,
                rules_for_tomorrow = $3,
                scores_json        = $4,
                linked_report_id   = COALESCE($5, linked_report_id),
                version            = version + 1,
                updated_at         = NOW()
            WHERE account_id = $6 AND segment = $7 AND session_date = $8
            RETURNING id, account_id, segment, session_date, market_tz,
                      pre_market_notes, post_market_notes, rules_for_tomorrow,
                      scores_json, linked_report_id, version, updated_at
            "#,
        )
        .bind(&pre)
        .bind(&post)
        .bind(&rules_json)
        .bind(&scores_val)
        .bind(body.linked_report_id)
        .bind(aid)
        .bind(segment)
        .bind(date)
        .fetch_one(&state.pool)
        .await
    } else {
        sqlx::query(
            r#"
            INSERT INTO daily_journal_sessions (
                user_id, account_id, segment, session_date, market_tz,
                pre_market_notes, post_market_notes, rules_for_tomorrow,
                scores_json, linked_report_id, version
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1)
            RETURNING id, account_id, segment, session_date, market_tz,
                      pre_market_notes, post_market_notes, rules_for_tomorrow,
                      scores_json, linked_report_id, version, updated_at
            "#,
        )
        .bind(user_id)
        .bind(aid)
        .bind(segment)
        .bind(date)
        .bind(&market_tz)
        .bind(&pre)
        .bind(&post)
        .bind(&rules_json)
        .bind(&scores_val)
        .bind(body.linked_report_id)
        .fetch_one(&state.pool)
        .await
    };

    match saved {
        Ok(row) => (StatusCode::OK, Json(row_to_session(&row))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn get_trade_timeline(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(trade_id): Path<String>,
    Query(q): Query<TimelineQuery>,
) -> Result<Json<TradeTimelineResponse>, (StatusCode, String)> {
    let aid = resolve_aid(&state, &headers, q.account_id).await?;
    let (sym_id, open_ms, close_ms) = parse_trade_id(&trade_id)?;

    let fills = list_fills_chronological(&state.pool, aid)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let slice: Vec<Fill> = fills
        .into_iter()
        .filter(|f| {
            f.symbol_id.0 == sym_id
                && f.executed_at.timestamp_millis() >= open_ms
                && f.executed_at.timestamp_millis() <= close_ms
        })
        .collect();

    let legs = build_timeline_legs(&slice);
    let total_fees: Decimal = legs.iter().map(|l| l.fee).sum();
    let total_realized_pnl = legs
        .last()
        .map(|l| l.cumulative_realized_pnl)
        .unwrap_or(Decimal::ZERO);

    Ok(Json(TradeTimelineResponse {
        trade_id,
        symbol_id: sym_id,
        total_fees,
        total_realized_pnl,
        legs,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use erandil_domain::SymbolId;

    #[test]
    fn dst_bounds_america_new_york_spring_forward() {
        // 2025-03-09 in America/New_York is a 23-hour day (DST spring forward).
        let d = NaiveDate::from_ymd_opt(2025, 3, 9).unwrap();
        let (start, end) = day_bounds_utc(d, chrono_tz::America::New_York);
        let duration_hours = (end - start).num_hours();
        assert_eq!(duration_hours, 23);
    }

    #[test]
    fn ist_and_utc_midnight_bucketing() {
        // 2026-12-22 20:00:00 UTC is already 2026-12-23 01:30:00 IST.
        let ts = Utc.with_ymd_and_hms(2026, 12, 22, 20, 0, 0).unwrap();
        assert_eq!(
            local_date_in_tz(ts, chrono_tz::UTC),
            NaiveDate::from_ymd_opt(2026, 12, 22).unwrap()
        );
        assert_eq!(
            local_date_in_tz(ts, chrono_tz::Asia::Kolkata),
            NaiveDate::from_ymd_opt(2026, 12, 23).unwrap()
        );
    }

    #[test]
    fn timeline_classifies_entry_add_partial_exit_and_exit() {
        let base = Utc.with_ymd_and_hms(2026, 12, 22, 10, 0, 0).unwrap();
        let mk = |side: Side, qty: Decimal, price: Decimal, mins: i64| Fill {
            id: Uuid::new_v4(),
            order_id: Uuid::new_v4(),
            account_id: Uuid::new_v4(),
            symbol_id: SymbolId(1),
            side,
            qty,
            price,
            brokerage: Decimal::ONE,
            exchange_fee: Decimal::ZERO,
            taxes: Decimal::ZERO,
            executed_at: base + chrono::TimeDelta::minutes(mins),
        };

        let fills = vec![
            mk(Side::Buy, Decimal::from(10), Decimal::from(100), 0),  // ENTRY avg=100
            mk(Side::Buy, Decimal::from(10), Decimal::from(110), 5),  // ADD   avg=105, qty=20
            mk(Side::Sell, Decimal::from(5), Decimal::from(120), 10), // PARTIAL_EXIT +75-1=+74, qty=15
            mk(Side::Sell, Decimal::from(15), Decimal::from(115), 20), // EXIT +150-1=+149, qty=0
        ];
        let legs = build_timeline_legs(&fills);
        assert_eq!(legs.len(), 4);
        assert_eq!(legs[0].leg_type, "ENTRY");
        assert_eq!(legs[1].leg_type, "ADD");
        assert_eq!(legs[1].running_avg_price, Decimal::from(105));
        assert_eq!(legs[2].leg_type, "PARTIAL_EXIT");
        assert_eq!(legs[2].running_net_qty, Decimal::from(15));
        assert_eq!(legs[3].leg_type, "EXIT");
        assert_eq!(legs[3].running_net_qty, Decimal::ZERO);
        // Gross = (120-105)*5 + (115-105)*15 = 75 + 150 = 225; fees = 4 => 221
        assert_eq!(legs[3].cumulative_realized_pnl, Decimal::from(221));
    }

    #[test]
    fn scores_validate_range() {
        let ok = DailyScores {
            discipline: Some(8),
            risk_management: Some(10),
            execution: Some(1),
            emotional_control: None,
        };
        assert!(ok.validate().is_ok());

        let bad = DailyScores {
            discipline: Some(11),
            ..Default::default()
        };
        assert!(bad.validate().is_err());
    }
}
