use crate::middleware::auth::{authorize_account_access, resolve_scoped_account_id};
use crate::state::AppState;
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use chrono::{DateTime, Timelike, Utc};
use chrono_tz::Tz;
use erandil_analytics::{ClosedTrade, pair_fifo_trades};
use erandil_domain::{Candle, SymbolId};
use erandil_storage::{list_fills_chronological, query_candles_before};
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::Row;
use std::collections::HashMap;
use std::str::FromStr;
use uuid::Uuid;

#[derive(Deserialize)]
pub struct JournalListQuery {
    pub account_id: Option<Uuid>,
    pub from: Option<DateTime<Utc>>,
    pub to: Option<DateTime<Utc>>,
    pub segment: Option<String>,
    pub setup_tag: Option<String>,
    pub emotion_tag: Option<String>,
    pub min_rating: Option<i16>,
    pub max_rating: Option<i16>,
    pub unreviewed_only: Option<bool>,
}

#[derive(Deserialize)]
pub struct ReplayContextQuery {
    pub account_id: Option<Uuid>,
    pub tf: Option<String>,
    pub bars_before: Option<i64>,
    pub bars_after: Option<i64>,
}

#[derive(Deserialize)]
pub struct UpsertJournalBody {
    pub account_id: Option<Uuid>,
    pub symbol_id: i32,
    pub instrument_key: String,
    pub side: String,
    pub setup_tags: Option<Vec<String>>,
    pub emotion_tags: Option<Vec<String>>,
    pub execution_rating: Option<i16>,
    pub planned_sl: Option<Decimal>,
    pub planned_tp: Option<Decimal>,
    pub markdown_notes: Option<String>,
    pub study_snapshot_json: Option<Value>,
}

#[derive(Deserialize)]
pub struct AttributionQuery {
    pub account_id: Option<Uuid>,
    pub segment: Option<String>,
    pub from: Option<DateTime<Utc>>,
    pub to: Option<DateTime<Utc>>,
    pub tz: Option<String>,
}

#[derive(Debug, Serialize, Clone)]
pub struct EnrichedJournalTrade {
    pub trade_id: String,
    pub symbol_id: u32,
    pub instrument_key: String,
    pub exchange: String,
    pub symbol: String,
    pub segment: String,
    pub direction: String,
    pub qty: Decimal,
    pub entry_price: Decimal,
    pub exit_price: Decimal,
    pub gross_pnl: Decimal,
    pub fees: Decimal,
    pub net_pnl: Decimal,
    pub return_pct: f64,
    pub opened_at: DateTime<Utc>,
    pub closed_at: DateTime<Utc>,
    pub holding_secs: i64,
    pub setup_tags: Vec<String>,
    pub emotion_tags: Vec<String>,
    pub execution_rating: Option<i16>,
    pub planned_sl: Option<Decimal>,
    pub planned_tp: Option<Decimal>,
    pub r_multiple: Option<f64>,
    pub markdown_notes: String,
    pub study_snapshot_json: Option<Value>,
    pub reviewed: bool,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Serialize)]
pub struct TradeReplayContext {
    pub trade: EnrichedJournalTrade,
    pub candles: Vec<Candle>,
    pub mfe_price: Option<f64>,
    pub mae_price: Option<f64>,
    pub mfe_pct: Option<f64>,
    pub mae_pct: Option<f64>,
}

#[derive(Serialize)]
pub struct TagAttributionRow {
    pub tag_name: String,
    pub trades: usize,
    pub win_rate: f64,
    pub avg_win: f64,
    pub avg_loss: f64,
    pub profit_factor: f64,
    pub expectancy: f64,
    pub total_net_pnl: f64,
    pub avg_rating: f64,
}

#[derive(Serialize)]
pub struct RatingExpectancyBucket {
    pub rating: i16,
    pub trades: usize,
    pub win_rate: f64,
    pub expectancy: f64,
    pub total_net_pnl: f64,
}

#[derive(Serialize)]
pub struct HourEdgeBucket {
    pub hour_utc: u32,
    pub hour_local: u32,
    pub trades: usize,
    pub win_rate: f64,
    pub total_net_pnl: f64,
}

#[derive(Serialize)]
pub struct JournalAttributionResponse {
    pub timezone: String,
    pub rule_followed_win_rate: f64,
    pub mistake_win_rate: f64,
    pub cost_of_mistakes: f64,
    pub actual_net_pnl: f64,
    pub mistake_adjusted_pnl: f64,
    pub avg_execution_score: f64,
    pub best_setup_name: Option<String>,
    pub best_setup_expectancy: f64,
    pub reviewed_count: usize,
    pub total_count: usize,
    pub setup_attribution: Vec<TagAttributionRow>,
    pub emotion_attribution: Vec<TagAttributionRow>,
    pub rating_buckets: Vec<RatingExpectancyBucket>,
    pub hour_heatmap: Vec<HourEdgeBucket>,
}

pub fn trade_segment(instrument_key: &str) -> &'static str {
    let upper = instrument_key.to_uppercase();
    if upper.starts_with("BINANCE:") {
        "CRYPTO"
    } else if upper.starts_with("NFO:") || upper.ends_with("_FUT") || upper.ends_with("CE") || upper.ends_with("PE") {
        "FNO"
    } else {
        "EQUITY"
    }
}

pub fn make_trade_id(t: &ClosedTrade) -> String {
    format!(
        "trd_{}_{}_{}",
        t.symbol_id,
        t.opened_at.timestamp_millis(),
        t.closed_at.timestamp_millis()
    )
}

pub(crate) async fn resolve_aid(
    state: &AppState,
    headers: &HeaderMap,
    requested: Option<Uuid>,
) -> Result<Uuid, (StatusCode, String)> {
    let scoped = resolve_scoped_account_id(state, headers, requested).await?;
    let aid = scoped.ok_or((
        StatusCode::BAD_REQUEST,
        "account_id query parameter or Bearer token required".to_string(),
    ))?;
    authorize_account_access(state, headers, aid).await?;
    Ok(aid)
}

pub(crate) async fn load_enriched_trades(
    state: &AppState,
    aid: Uuid,
) -> Result<Vec<EnrichedJournalTrade>, (StatusCode, String)> {
    let fills = list_fills_chronological(&state.pool, aid)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let closed = pair_fifo_trades(&fills);

    let inst_rows = sqlx::query("SELECT symbol_id, instrument_key, exchange, symbol FROM instruments")
        .fetch_all(&state.pool)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let mut inst_map: HashMap<u32, (String, String, String)> = HashMap::new();
    for r in inst_rows {
        let sid: i32 = r.get("symbol_id");
        let key: String = r.get("instrument_key");
        let exch: String = r.get("exchange");
        let sym: String = r.get("symbol");
        inst_map.insert(sid as u32, (key, exch, sym));
    }

    let entry_rows = sqlx::query(
        r#"
        SELECT trade_id, setup_tags, emotion_tags, execution_rating, planned_sl, planned_tp, markdown_notes, study_snapshot_json, updated_at
        FROM trade_journal_entries
        WHERE account_id = $1
        "#,
    )
    .bind(aid)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut journal_map: HashMap<String, sqlx::postgres::PgRow> = HashMap::new();
    for r in entry_rows {
        let tid: String = r.get("trade_id");
        journal_map.insert(tid, r);
    }

    let mut out = Vec::with_capacity(closed.len());
    for t in closed.into_iter().rev() {
        let tid = make_trade_id(&t);
        let (ikey, exch, sym) = inst_map.get(&t.symbol_id).cloned().unwrap_or_else(|| {
            let k = state
                .interner
                .resolve(SymbolId(t.symbol_id))
                .unwrap_or_else(|| format!("NSE:SYM{}", t.symbol_id));
            let parts: Vec<&str> = k.splitn(2, ':').collect();
            let e = parts.first().copied().unwrap_or("NSE").to_string();
            let s = parts.get(1).copied().unwrap_or(&k).to_string();
            (k, e, s)
        });
        let seg = trade_segment(&ikey).to_string();

        let (setup_tags, emotion_tags, execution_rating, planned_sl, planned_tp, markdown_notes, study_snapshot_json, updated_at) =
            if let Some(row) = journal_map.get(&tid) {
                let st: Value = row.get("setup_tags");
                let et: Value = row.get("emotion_tags");
                let st_vec: Vec<String> = serde_json::from_value(st).unwrap_or_default();
                let et_vec: Vec<String> = serde_json::from_value(et).unwrap_or_default();
                (
                    st_vec,
                    et_vec,
                    row.get::<Option<i16>, _>("execution_rating"),
                    row.get::<Option<Decimal>, _>("planned_sl"),
                    row.get::<Option<Decimal>, _>("planned_tp"),
                    row.get::<String, _>("markdown_notes"),
                    row.get::<Option<Value>, _>("study_snapshot_json"),
                    row.get::<Option<DateTime<Utc>>, _>("updated_at"),
                )
            } else {
                (Vec::new(), Vec::new(), None, None, None, String::new(), None, None)
            };

        let r_multiple = planned_sl.and_then(|sl| {
            let risk_per_unit = (t.entry_price - sl).abs();
            if risk_per_unit > Decimal::ZERO && t.qty > Decimal::ZERO {
                let total_risk = risk_per_unit * t.qty;
                (t.net_pnl / total_risk).to_f64()
            } else {
                None
            }
        });

        let reviewed = execution_rating.is_some()
            || !setup_tags.is_empty()
            || !emotion_tags.is_empty()
            || !markdown_notes.trim().is_empty();

        out.push(EnrichedJournalTrade {
            trade_id: tid,
            symbol_id: t.symbol_id,
            instrument_key: ikey,
            exchange: exch,
            symbol: sym,
            segment: seg,
            direction: t.direction.to_string(),
            qty: t.qty,
            entry_price: t.entry_price,
            exit_price: t.exit_price,
            gross_pnl: t.gross_pnl,
            fees: t.fees,
            net_pnl: t.net_pnl,
            return_pct: t.return_pct,
            opened_at: t.opened_at,
            closed_at: t.closed_at,
            holding_secs: t.holding_secs,
            setup_tags,
            emotion_tags,
            execution_rating,
            planned_sl,
            planned_tp,
            r_multiple,
            markdown_notes,
            study_snapshot_json,
            reviewed,
            updated_at,
        });
    }
    Ok(out)
}

pub async fn list_journal_trades(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<JournalListQuery>,
) -> Result<Json<Vec<EnrichedJournalTrade>>, (StatusCode, String)> {
    let aid = resolve_aid(&state, &headers, q.account_id).await?;
    let mut trades = load_enriched_trades(&state, aid).await?;

    if let Some(seg) = q.segment.as_deref().filter(|s| !s.is_empty() && *s != "ALL") {
        trades.retain(|t| t.segment.eq_ignore_ascii_case(seg));
    }
    if let Some(from) = q.from {
        trades.retain(|t| t.closed_at >= from);
    }
    if let Some(to) = q.to {
        trades.retain(|t| t.closed_at <= to);
    }
    if let Some(st) = q.setup_tag.as_deref().filter(|s| !s.is_empty()) {
        trades.retain(|t| t.setup_tags.iter().any(|x| x.eq_ignore_ascii_case(st)));
    }
    if let Some(et) = q.emotion_tag.as_deref().filter(|s| !s.is_empty()) {
        trades.retain(|t| t.emotion_tags.iter().any(|x| x.eq_ignore_ascii_case(et)));
    }
    if let Some(min_r) = q.min_rating {
        trades.retain(|t| t.execution_rating.unwrap_or(0) >= min_r);
    }
    if let Some(max_r) = q.max_rating {
        trades.retain(|t| t.execution_rating.map(|r| r <= max_r).unwrap_or(false));
    }
    if q.unreviewed_only.unwrap_or(false) {
        trades.retain(|t| !t.reviewed);
    }

    Ok(Json(trades))
}

pub async fn get_trade_replay_context(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(trade_id): Path<String>,
    Query(q): Query<ReplayContextQuery>,
) -> Result<Json<TradeReplayContext>, (StatusCode, String)> {
    let aid = resolve_aid(&state, &headers, q.account_id).await?;
    let trades = load_enriched_trades(&state, aid).await?;
    let trade = trades
        .into_iter()
        .find(|t| t.trade_id == trade_id)
        .ok_or((StatusCode::NOT_FOUND, "trade not found".to_string()))?;

    let tf = q.tf.as_deref().unwrap_or("5m");
    let before_bars = q.bars_before.unwrap_or(40).clamp(10, 200);
    let after_bars = q.bars_after.unwrap_or(25).clamp(5, 200);
    let step_secs: i64 = match tf {
        "1m" => 60,
        "15m" => 900,
        "1h" => 3600,
        "1d" => 86400,
        _ => 300,
    };

    let end_anchor = trade.closed_at + chrono::Duration::seconds(after_bars * step_secs);
    let span_bars = ((trade.closed_at - trade.opened_at).num_seconds() / step_secs).max(1)
        + before_bars
        + after_bars;
    let mut candles = query_candles_before(
        &state.pool,
        SymbolId(trade.symbol_id),
        tf,
        span_bars.clamp(60, 500),
        Some(end_anchor),
    )
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    candles.sort_by_key(|c| c.time);

    let entry_f = trade.entry_price.to_f64().unwrap_or(0.0);
    let mut mfe_price: Option<f64> = None;
    let mut mae_price: Option<f64> = None;

    for c in &candles {
        if c.time >= trade.opened_at && c.time <= trade.closed_at {
            let hi = c.high.to_f64().unwrap_or(entry_f);
            let lo = c.low.to_f64().unwrap_or(entry_f);
            if trade.direction == "LONG" {
                mfe_price = Some(mfe_price.map_or(hi, |m| m.max(hi)));
                mae_price = Some(mae_price.map_or(lo, |m| m.min(lo)));
            } else {
                mfe_price = Some(mfe_price.map_or(lo, |m| m.min(lo)));
                mae_price = Some(mae_price.map_or(hi, |m| m.max(hi)));
            }
        }
    }

    let mfe_pct = mfe_price.and_then(|p| {
        if entry_f > 0.0 {
            Some(if trade.direction == "LONG" {
                (p - entry_f) / entry_f * 100.0
            } else {
                (entry_f - p) / entry_f * 100.0
            })
        } else {
            None
        }
    });
    let mae_pct = mae_price.and_then(|p| {
        if entry_f > 0.0 {
            Some(if trade.direction == "LONG" {
                (p - entry_f) / entry_f * 100.0
            } else {
                (entry_f - p) / entry_f * 100.0
            })
        } else {
            None
        }
    });

    Ok(Json(TradeReplayContext {
        trade,
        candles,
        mfe_price,
        mae_price,
        mfe_pct,
        mae_pct,
    }))
}

pub async fn upsert_journal_trade(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(trade_id): Path<String>,
    Json(body): Json<UpsertJournalBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let aid = resolve_aid(&state, &headers, body.account_id).await?;
    let setup_json = serde_json::to_value(body.setup_tags.unwrap_or_default())
        .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?;
    let emotion_json = serde_json::to_value(body.emotion_tags.unwrap_or_default())
        .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?;
    let notes = body.markdown_notes.unwrap_or_default();

    sqlx::query(
        r#"
        INSERT INTO trade_journal_entries (
            trade_id, account_id, symbol_id, instrument_key, side,
            setup_tags, emotion_tags, execution_rating, planned_sl, planned_tp,
            markdown_notes, study_snapshot_json, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())
        ON CONFLICT (trade_id) DO UPDATE SET
            setup_tags = EXCLUDED.setup_tags,
            emotion_tags = EXCLUDED.emotion_tags,
            execution_rating = EXCLUDED.execution_rating,
            planned_sl = EXCLUDED.planned_sl,
            planned_tp = EXCLUDED.planned_tp,
            markdown_notes = EXCLUDED.markdown_notes,
            study_snapshot_json = COALESCE(EXCLUDED.study_snapshot_json, trade_journal_entries.study_snapshot_json),
            updated_at = NOW()
        "#,
    )
    .bind(&trade_id)
    .bind(aid)
    .bind(body.symbol_id)
    .bind(&body.instrument_key)
    .bind(&body.side)
    .bind(setup_json)
    .bind(emotion_json)
    .bind(body.execution_rating)
    .bind(body.planned_sl)
    .bind(body.planned_tp)
    .bind(notes)
    .bind(body.study_snapshot_json)
    .execute(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(serde_json::json!({ "saved": true, "trade_id": trade_id, "updated_at": Utc::now() })))
}

fn aggregate_tags<'a, F>(trades: &'a [EnrichedJournalTrade], get_tags: F) -> Vec<TagAttributionRow>
where
    F: Fn(&'a EnrichedJournalTrade) -> &'a [String],
{
    let mut map: HashMap<String, Vec<&'a EnrichedJournalTrade>> = HashMap::new();
    for t in trades {
        for tag in get_tags(t) {
            map.entry(tag.clone()).or_default().push(t);
        }
    }
    let mut rows: Vec<TagAttributionRow> = map
        .into_iter()
        .map(|(tag_name, list)| {
            let n = list.len();
            let mut wins = Vec::new();
            let mut losses = Vec::new();
            let mut total_net = 0.0;
            let mut rating_sum = 0.0;
            let mut rating_cnt = 0.0;
            for t in &list {
                let pnl = t.net_pnl.to_f64().unwrap_or(0.0);
                total_net += pnl;
                if pnl >= 0.0 {
                    wins.push(pnl);
                } else {
                    losses.push(pnl.abs());
                }
                if let Some(r) = t.execution_rating {
                    rating_sum += r as f64;
                    rating_cnt += 1.0;
                }
            }
            let win_rate = if n > 0 { wins.len() as f64 / n as f64 * 100.0 } else { 0.0 };
            let avg_win = if !wins.is_empty() { wins.iter().sum::<f64>() / wins.len() as f64 } else { 0.0 };
            let avg_loss = if !losses.is_empty() { losses.iter().sum::<f64>() / losses.len() as f64 } else { 0.0 };
            let gross_w: f64 = wins.iter().sum();
            let gross_l: f64 = losses.iter().sum();
            let profit_factor = if gross_l > 0.0 { gross_w / gross_l } else if gross_w > 0.0 { 99.0 } else { 0.0 };
            let expectancy = if n > 0 { total_net / n as f64 } else { 0.0 };
            let avg_rating = if rating_cnt > 0.0 { rating_sum / rating_cnt } else { 0.0 };
            TagAttributionRow {
                tag_name,
                trades: n,
                win_rate,
                avg_win,
                avg_loss,
                profit_factor,
                expectancy,
                total_net_pnl: total_net,
                avg_rating,
            }
        })
        .collect();
    rows.sort_by(|a, b| b.total_net_pnl.partial_cmp(&a.total_net_pnl).unwrap_or(std::cmp::Ordering::Equal));
    rows
}

pub async fn get_journal_attribution(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<AttributionQuery>,
) -> Result<Json<JournalAttributionResponse>, (StatusCode, String)> {
    let aid = resolve_aid(&state, &headers, q.account_id).await?;
    let mut trades = load_enriched_trades(&state, aid).await?;
    if let Some(seg) = q.segment.as_deref().filter(|s| !s.is_empty() && *s != "ALL") {
        trades.retain(|t| t.segment.eq_ignore_ascii_case(seg));
    }
    if let Some(from) = q.from {
        trades.retain(|t| t.closed_at >= from);
    }
    if let Some(to) = q.to {
        trades.retain(|t| t.closed_at <= to);
    }

    let negative_emotions = ["FOMO", "Over-sized", "Early Exit", "No SL", "Revenge Trade", "Moved SL"];
    let mut rule_wins = 0usize;
    let mut rule_total = 0usize;
    let mut mistake_wins = 0usize;
    let mut mistake_total = 0usize;
    let mut cost_of_mistakes = 0.0;
    let mut actual_net_pnl = 0.0;
    let mut rating_sum = 0.0;
    let mut rating_cnt = 0.0;
    let mut reviewed_count = 0usize;

    for t in &trades {
        let pnl = t.net_pnl.to_f64().unwrap_or(0.0);
        actual_net_pnl += pnl;
        if t.reviewed {
            reviewed_count += 1;
        }
        if let Some(r) = t.execution_rating {
            rating_sum += r as f64;
            rating_cnt += 1.0;
        }
        let has_mistake = t
            .emotion_tags
            .iter()
            .any(|e| negative_emotions.iter().any(|neg| neg.eq_ignore_ascii_case(e)));
        if has_mistake {
            mistake_total += 1;
            if pnl >= 0.0 {
                mistake_wins += 1;
            }
            if pnl < 0.0 {
                cost_of_mistakes += pnl;
            }
        } else if t.emotion_tags.iter().any(|e| e.eq_ignore_ascii_case("Rule Followed")) {
            rule_total += 1;
            if pnl >= 0.0 {
                rule_wins += 1;
            }
        }
    }

    let setup_attribution = aggregate_tags(&trades, |t| &t.setup_tags);
    let emotion_attribution = aggregate_tags(&trades, |t| &t.emotion_tags);
    let best_setup = setup_attribution
        .iter()
        .max_by(|a, b| a.expectancy.partial_cmp(&b.expectancy).unwrap_or(std::cmp::Ordering::Equal));

    let mut rating_buckets = Vec::new();
    for r in 1..=5i16 {
        let list: Vec<&EnrichedJournalTrade> = trades
            .iter()
            .filter(|t| t.execution_rating == Some(r))
            .collect();
        let n = list.len();
        let w = list.iter().filter(|t| t.net_pnl >= Decimal::ZERO).count();
        let tot: f64 = list.iter().map(|t| t.net_pnl.to_f64().unwrap_or(0.0)).sum();
        rating_buckets.push(RatingExpectancyBucket {
            rating: r,
            trades: n,
            win_rate: if n > 0 { w as f64 / n as f64 * 100.0 } else { 0.0 },
            expectancy: if n > 0 { tot / n as f64 } else { 0.0 },
            total_net_pnl: tot,
        });
    }

    let tz = q
        .tz
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| Tz::from_str(s).ok())
        .unwrap_or(chrono_tz::Asia::Kolkata);

    let mut hour_map: HashMap<u32, (usize, usize, f64)> = HashMap::new();
    for t in &trades {
        let hr = t.opened_at.with_timezone(&tz).hour();
        let e = hour_map.entry(hr).or_insert((0, 0, 0.0));
        e.0 += 1;
        let pnl = t.net_pnl.to_f64().unwrap_or(0.0);
        if pnl >= 0.0 {
            e.1 += 1;
        }
        e.2 += pnl;
    }
    let mut hour_heatmap: Vec<HourEdgeBucket> = hour_map
        .into_iter()
        .map(|(hr, (n, w, tot))| HourEdgeBucket {
            hour_utc: hr,
            hour_local: hr,
            trades: n,
            win_rate: if n > 0 { w as f64 / n as f64 * 100.0 } else { 0.0 },
            total_net_pnl: tot,
        })
        .collect();
    hour_heatmap.sort_by_key(|h| h.hour_local);

    Ok(Json(JournalAttributionResponse {
        timezone: tz.name().to_string(),
        rule_followed_win_rate: if rule_total > 0 { rule_wins as f64 / rule_total as f64 * 100.0 } else { 0.0 },
        mistake_win_rate: if mistake_total > 0 { mistake_wins as f64 / mistake_total as f64 * 100.0 } else { 0.0 },
        cost_of_mistakes,
        actual_net_pnl,
        mistake_adjusted_pnl: actual_net_pnl - cost_of_mistakes,
        avg_execution_score: if rating_cnt > 0.0 { rating_sum / rating_cnt } else { 0.0 },
        best_setup_name: best_setup.map(|b| b.tag_name.clone()),
        best_setup_expectancy: best_setup.map(|b| b.expectancy).unwrap_or(0.0),
        reviewed_count,
        total_count: trades.len(),
        setup_attribution,
        emotion_attribution,
        rating_buckets,
        hour_heatmap,
    }))
}
