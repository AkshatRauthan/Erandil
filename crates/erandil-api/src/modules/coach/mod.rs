use crate::middleware::auth::optional_bearer_user_id;
use crate::state::AppState;
use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
};
use chrono::{DateTime, Duration, Utc};
use erandil_analytics::coach_export::{CoachSnapshot, CoachTradeInput, compute_coach_snapshot};
use erandil_analytics::pair_fifo_trades;
use erandil_domain::{Fill, Side, SymbolId};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Deserialize)]
pub struct CooldownRequest {
    pub segment: String,
    pub duration_mins: Option<i64>,
}

#[derive(Serialize)]
pub struct CooldownResponse {
    pub segment: String,
    pub is_locked: bool,
    pub reason: String,
    pub unlocks_at: String,
}

pub async fn activate_cooldown(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CooldownRequest>,
) -> Result<Json<CooldownResponse>, (StatusCode, String)> {
    let user_id = optional_bearer_user_id(&headers, &state)?
        .ok_or((StatusCode::UNAUTHORIZED, "authentication required".to_string()))?;
    let mins = body.duration_mins.unwrap_or(15).clamp(1, 240);
    let unlocks_at = Utc::now() + Duration::minutes(mins);

    sqlx::query(
        r#"
        INSERT INTO rms_kill_switch_state
            (user_id, segment, is_locked, reason, triggered_at, unlocks_at, consecutive_losses, updated_at)
        VALUES ($1, $2, TRUE, 'TILT_COOLDOWN', NOW(), $3, 0, NOW())
        ON CONFLICT (user_id, segment) DO UPDATE SET
            is_locked = TRUE,
            reason = 'TILT_COOLDOWN',
            triggered_at = NOW(),
            unlocks_at = EXCLUDED.unlocks_at,
            updated_at = NOW()
        "#,
    )
    .bind(user_id)
    .bind(&body.segment)
    .bind(unlocks_at)
    .execute(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(CooldownResponse {
        segment: body.segment,
        is_locked: true,
        reason: "TILT_COOLDOWN".to_string(),
        unlocks_at: unlocks_at.to_rfc3339(),
    }))
}

#[derive(Deserialize)]
pub struct CoachQuery {
    pub segment: Option<String>,
    pub days: Option<i64>,
    pub limit: Option<i64>,
}

async fn load_coach_snapshot_for_user(
    state: &AppState,
    user_id: Uuid,
    segment: &str,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> Result<CoachSnapshot, (StatusCode, String)> {
    let account_ids = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM trading_accounts WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    if account_ids.is_empty() {
        return Ok(compute_coach_snapshot(user_id, segment, from, to, &[]));
    }

    let rows = sqlx::query_as::<_, (Uuid, Uuid, Uuid, i32, String, Decimal, Decimal, Decimal, Decimal, Decimal, DateTime<Utc>)>(
        r#"
        SELECT f.id, f.order_id, f.account_id, f.symbol_id, f.side, f.qty, f.price,
               f.brokerage, f.exchange_fee, f.taxes, f.executed_at
        FROM fills f
        WHERE f.account_id = ANY($1)
          AND f.executed_at >= $2
          AND f.executed_at <= $3
        ORDER BY f.executed_at ASC
        "#,
    )
    .bind(&account_ids)
    .bind(from)
    .bind(to)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let fills: Vec<Fill> = rows
        .into_iter()
        .map(|r| Fill {
            id: r.0,
            order_id: r.1,
            account_id: r.2,
            symbol_id: SymbolId(r.3 as u32),
            side: if r.4.eq_ignore_ascii_case("BUY") {
                Side::Buy
            } else {
                Side::Sell
            },
            qty: r.5,
            price: r.6,
            brokerage: r.7,
            exchange_fee: r.8,
            taxes: r.9,
            executed_at: r.10,
        })
        .collect();

    let closed = pair_fifo_trades(&fills);
    let journal_rows = sqlx::query_as::<_, (String, Vec<String>, Vec<String>, Option<i32>)>(
        r#"
        SELECT trade_id, setup_tags, emotion_tags, execution_rating
        FROM trade_journal_entries
        WHERE account_id = ANY($1)
        "#,
    )
    .bind(&account_ids)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let jmap: HashMap<String, (Vec<String>, Vec<String>, Option<i32>)> = journal_rows
        .into_iter()
        .map(|(tid, s, e, r)| (tid, (s, e, r)))
        .collect();

    let inputs: Vec<CoachTradeInput> = closed
        .into_iter()
        .map(|t| {
            let tid = format!("{}_{}", t.symbol_id, t.closed_at.timestamp());
            let (setup_tags, emotion_tags, execution_rating) =
                jmap.get(&tid).cloned().unwrap_or_default();
            let sym = state
                .interner
                .resolve(SymbolId(t.symbol_id))
                .unwrap_or_else(|| format!("SYM#{}", t.symbol_id));
            CoachTradeInput {
                trade_id: tid,
                symbol: sym,
                is_long: t.direction == "LONG",
                entry_price: t.entry_price,
                exit_price: t.exit_price,
                qty: t.qty,
                net_pnl: t.net_pnl,
                fees_and_slippage: t.fees,
                opened_at: t.opened_at,
                closed_at: t.closed_at,
                setup_tags,
                emotion_tags,
                execution_rating,
                mfe_pct: None,
                mae_pct: None,
                post_exit_15m_favorable_pct: None,
                slippage_bps: 0.0,
                risk_fraction: 0.01,
            }
        })
        .collect();

    Ok(compute_coach_snapshot(user_id, segment, from, to, &inputs))
}

pub async fn get_coach_snapshot(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<CoachQuery>,
) -> Result<Json<CoachSnapshot>, (StatusCode, String)> {
    let user_id = optional_bearer_user_id(&headers, &state)?
        .ok_or((StatusCode::UNAUTHORIZED, "authentication required".to_string()))?;
    let segment = q.segment.unwrap_or_else(|| "EQUITY_IN".to_string());
    let days = q.days.unwrap_or(30).clamp(1, 365);
    let to = Utc::now();
    let from = to - Duration::days(days);
    let snap = load_coach_snapshot_for_user(&state, user_id, &segment, from, to).await?;
    Ok(Json(snap))
}

#[derive(Serialize)]
pub struct CoachingReportDto {
    pub report_id: Uuid,
    pub segment: String,
    pub report_type: String,
    pub period_start: DateTime<Utc>,
    pub period_end: DateTime<Utc>,
    pub markdown_body: String,
    pub action_items: Vec<String>,
    pub model_used: String,
    pub created_at: DateTime<Utc>,
}

pub fn synthesize_report_from_snapshot(snap: &CoachSnapshot) -> (String, Vec<String>) {
    let mut actions = Vec::new();
    if snap.cost_of_mistakes.negative_emotion_pnl < Decimal::ZERO {
        actions.push(format!(
            "Eliminate negative-emotion entries (costing {} this period) by activating a 15m Cooldown after 2 consecutive losses.",
            snap.cost_of_mistakes.negative_emotion_pnl
        ));
    }
    if snap.kelly_efficiency.oversized_trade_count > 0 {
        actions.push(format!(
            "Cap position risk near Quarter-Kelly ({:.2}%); {} oversized trades caused {} sizing drag.",
            snap.kelly_efficiency.recommended_quarter_kelly * 100.0,
            snap.kelly_efficiency.oversized_trade_count,
            snap.kelly_efficiency.sizing_drag_pnl
        ));
    }
    if snap.excursion_audit.premature_exit_count > 0 {
        actions.push(format!(
            "Review {} premature exits that left {} on the table using trailing stops.",
            snap.excursion_audit.premature_exit_count,
            snap.excursion_audit.premature_exit_left_on_table
        ));
    }
    if actions.is_empty() {
        actions.push("Continue journaling 100% of closed trades with setup tags and 1–5★ execution ratings.".to_string());
    }

    let best_bucket = snap
        .attribution_matrix
        .first()
        .map(|b| format!("{} (`{}`): {} ({:.1}% WR)", b.dimension, b.key, b.net_pnl, b.win_rate * 100.0))
        .unwrap_or_else(|| "No attributed trades yet".to_string());

    let markdown = format!(
        "### 1. Session Verdict & Edge Summary\n\
         - **Total Trades:** `{}` | **Net PnL:** `{}` | **Expectancy:** `{}` | **Profit Factor:** `{:.2}`\n\n\
         ### 2. Execution & Sizing Audit\n\
         - **Avg MFE Capture:** `{:.1}%` | **Quarter-Kelly Target:** `{:.2}%` | **Fees & Slippage:** `{}`\n\n\
         ### 3. Behavioral Attribution\n\
         - **Top Edge Bucket:** {}\n\
         - **Cost of Mistakes:** `{}` (Counterfactual Net PnL: `{}` | Sharpe: `{:.2}` vs `{:.2}`)\n\n\
         ### 4. Next-Session Prescriptions\n{}",
        snap.total_trades,
        snap.net_pnl,
        snap.expectancy_per_trade,
        snap.profit_factor,
        snap.excursion_audit.avg_capture_ratio * 100.0,
        snap.kelly_efficiency.recommended_quarter_kelly * 100.0,
        snap.total_fees_and_slippage,
        best_bucket,
        snap.cost_of_mistakes.negative_emotion_pnl,
        snap.cost_of_mistakes.counterfactual_net_pnl,
        snap.cost_of_mistakes.counterfactual_sharpe,
        snap.cost_of_mistakes.actual_sharpe,
        actions
            .iter()
            .enumerate()
            .map(|(i, a)| format!("{}. {}", i + 1, a))
            .collect::<Vec<_>>()
            .join("\n")
    );
    (markdown, actions)
}

pub async fn list_coaching_reports(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<CoachQuery>,
) -> Result<Json<Vec<CoachingReportDto>>, (StatusCode, String)> {
    let user_id = optional_bearer_user_id(&headers, &state)?
        .ok_or((StatusCode::UNAUTHORIZED, "authentication required".to_string()))?;
    let segment = q.segment.unwrap_or_else(|| "EQUITY_IN".to_string());
    let limit = q.limit.unwrap_or(20).clamp(1, 50);

    let rows = sqlx::query_as::<_, (Uuid, String, String, DateTime<Utc>, DateTime<Utc>, String, serde_json::Value, String, DateTime<Utc>)>(
        r#"
        SELECT report_id, segment, report_type, period_start, period_end,
               markdown_body, action_items, model_used, created_at
        FROM ai_coaching_reports
        WHERE user_id = $1 AND segment = $2
        ORDER BY created_at DESC
        LIMIT $3
        "#,
    )
    .bind(user_id)
    .bind(&segment)
    .bind(limit)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let out = rows
        .into_iter()
        .map(|r| CoachingReportDto {
            report_id: r.0,
            segment: r.1,
            report_type: r.2,
            period_start: r.3,
            period_end: r.4,
            markdown_body: r.5,
            action_items: serde_json::from_value(r.6).unwrap_or_default(),
            model_used: r.7,
            created_at: r.8,
        })
        .collect();
    Ok(Json(out))
}

#[derive(Deserialize)]
pub struct GenerateReportRequest {
    pub segment: Option<String>,
    pub report_type: Option<String>,
    pub days: Option<i64>,
}

pub async fn generate_coaching_report(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<GenerateReportRequest>,
) -> Result<Json<CoachingReportDto>, (StatusCode, String)> {
    let user_id = optional_bearer_user_id(&headers, &state)?
        .ok_or((StatusCode::UNAUTHORIZED, "authentication required".to_string()))?;
    let segment = body.segment.unwrap_or_else(|| "EQUITY_IN".to_string());
    let report_type = body.report_type.unwrap_or_else(|| "DAILY_EOD".to_string());
    let days = body.days.unwrap_or(if report_type == "WEEKLY_REVIEW" { 7 } else { 1 }).clamp(1, 30);

    let to = Utc::now();
    let from = (to - Duration::days(days))
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .unwrap()
        .and_utc();

    let snap = load_coach_snapshot_for_user(&state, user_id, &segment, from, to).await?;
    let (markdown_body, action_items) = synthesize_report_from_snapshot(&snap);
    let snap_json = serde_json::to_value(&snap).unwrap_or_default();
    let actions_json = serde_json::to_value(&action_items).unwrap_or_default();

    let row = sqlx::query_as::<_, (Uuid, DateTime<Utc>)>(
        r#"
        INSERT INTO ai_coaching_reports
            (user_id, segment, report_type, period_start, period_end, snapshot_json, markdown_body, action_items, model_used)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'erandil-deterministic-coach-v1')
        ON CONFLICT (user_id, segment, report_type, period_start) DO UPDATE SET
            period_end = EXCLUDED.period_end,
            snapshot_json = EXCLUDED.snapshot_json,
            markdown_body = EXCLUDED.markdown_body,
            action_items = EXCLUDED.action_items
        RETURNING report_id, created_at
        "#,
    )
    .bind(user_id)
    .bind(&segment)
    .bind(&report_type)
    .bind(from)
    .bind(to)
    .bind(snap_json)
    .bind(&markdown_body)
    .bind(actions_json)
    .fetch_one(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(CoachingReportDto {
        report_id: row.0,
        segment,
        report_type,
        period_start: from,
        period_end: to,
        markdown_body,
        action_items,
        model_used: "erandil-deterministic-coach-v1".to_string(),
        created_at: row.1,
    }))
}

#[derive(Deserialize)]
pub struct CopilotChatRequest {
    pub message: String,
    pub segment: Option<String>,
    pub days: Option<i64>,
}

#[derive(Serialize)]
pub struct CopilotChatResponse {
    pub reply_markdown: String,
    pub tools_called: Vec<String>,
    pub snapshot: CoachSnapshot,
}

/// Strict Rust tool-calling Copilot endpoint (never lets an LLM compute math or forge `user_id`).
pub async fn copilot_chat(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CopilotChatRequest>,
) -> Result<Json<CopilotChatResponse>, (StatusCode, String)> {
    let user_id = optional_bearer_user_id(&headers, &state)?
        .ok_or((StatusCode::UNAUTHORIZED, "authentication required".to_string()))?;
    let segment = body.segment.unwrap_or_else(|| "EQUITY_IN".to_string());
    let days = body.days.unwrap_or(30).clamp(1, 365);
    let to = Utc::now();
    let from = to - Duration::days(days);

    // Deterministic tool dispatch capped at <= 4 tool calls, strictly scoped to JWT `user_id`
    let snap = load_coach_snapshot_for_user(&state, user_id, &segment, from, to).await?;
    let q = body.message.to_lowercase();
    let mut tools_called = vec!["get_coach_snapshot".to_string()];

    let reply_markdown = if q.contains("mistake") || q.contains("emotion") || q.contains("fomo") || q.contains("revenge") {
        tools_called.push("get_attribution_breakdown".to_string());
        let neg_buckets: Vec<String> = snap
            .attribution_matrix
            .iter()
            .filter(|b| b.dimension == "emotion")
            .take(5)
            .map(|b| format!("- **{}**: `{}` trades · `{:.1}%` WR · Net `{}`", b.key, b.trade_count, b.win_rate * 100.0, b.net_pnl))
            .collect();
        format!(
            "**Cost of Mistakes (`{}` · {}d):**\n\
             - Negative Emotion PnL: `{}`\n\
             - Low Discipline (≤2★) PnL: `{}`\n\
             - Counterfactual Net PnL (without negative-emotion trades): `{}`\n\
             - Counterfactual Sharpe: `{:.2}` (vs actual `{:.2}`)\n\n{}",
            segment,
            days,
            snap.cost_of_mistakes.negative_emotion_pnl,
            snap.cost_of_mistakes.low_discipline_pnl,
            snap.cost_of_mistakes.counterfactual_net_pnl,
            snap.cost_of_mistakes.counterfactual_sharpe,
            snap.cost_of_mistakes.actual_sharpe,
            if neg_buckets.is_empty() {
                "_No emotion tags recorded yet in `/journal`._".to_string()
            } else {
                neg_buckets.join("\n")
            }
        )
    } else if q.contains("hour") || q.contains("time") || q.contains("session") {
        tools_called.push("get_attribution_breakdown".to_string());
        let hour_rows: Vec<String> = snap
            .attribution_matrix
            .iter()
            .filter(|b| b.dimension == "hour_ist")
            .take(6)
            .map(|b| format!("- **{} IST**: `{}` trades · `{:.1}%` WR · Net `{}`", b.key, b.trade_count, b.win_rate * 100.0, b.net_pnl))
            .collect();
        format!(
            "**Win Rate & Net PnL by Hour of Day (`{}` · {}d):**\n{}",
            segment,
            days,
            if hour_rows.is_empty() {
                "_No closed trades found in this window._".to_string()
            } else {
                hour_rows.join("\n")
            }
        )
    } else if q.contains("kelly") || q.contains("size") || q.contains("risk") {
        tools_called.push("get_var_and_kelly_audit".to_string());
        format!(
            "**Kelly & Sizing Efficiency Audit (`{}` · {}d):**\n\
             - Full Kelly: `{:.2}%` | Recommended Quarter-Kelly: `{:.2}%`\n\
             - Actual Avg Risk Fraction: `{:.2}%`\n\
             - Oversized Trades (>0.5× Kelly): `{}` (Sizing Drag: `{}`)",
            segment,
            days,
            snap.kelly_efficiency.full_kelly_fraction * 100.0,
            snap.kelly_efficiency.recommended_quarter_kelly * 100.0,
            snap.kelly_efficiency.actual_avg_risk_fraction * 100.0,
            snap.kelly_efficiency.oversized_trade_count,
            snap.kelly_efficiency.sizing_drag_pnl
        )
    } else {
        tools_called.push("query_trades_filtered".to_string());
        let (report_md, _) = synthesize_report_from_snapshot(&snap);
        report_md
    };

    Ok(Json(CopilotChatResponse {
        reply_markdown,
        tools_called,
        snapshot: snap,
    }))
}
