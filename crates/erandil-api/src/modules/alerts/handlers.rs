use crate::middleware::auth::{authorize_account_access, resolve_scoped_account_id};
use crate::modules::journal::trade_segment;
use crate::state::AppState;
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use chrono::{DateTime, Utc};
use erandil_analytics::pair_fifo_trades;
use erandil_domain::SymbolId;
use erandil_storage::list_fills_chronological;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::Row;
use uuid::Uuid;

#[derive(Deserialize)]
pub struct AlertsQuery {
    pub account_id: Option<Uuid>,
    pub segment: Option<String>,
}

#[derive(Deserialize)]
pub struct CreateAlertBody {
    pub account_id: Option<Uuid>,
    pub symbol_id: i32,
    pub instrument_key: String,
    pub segment: String,
    pub condition_category: String, // "PRICE" | "MOVE" | "INDICATOR"
    pub operator: String,
    pub threshold: Decimal,
    pub timeframe: Option<String>,
    pub frequency: Option<String>,
    pub sound_tone: Option<String>,
    pub auto_draw_line: Option<bool>,
    pub memo: Option<String>,
    pub expires_at: Option<DateTime<Utc>>,
}

#[derive(Deserialize)]
pub struct PatchAlertBody {
    pub account_id: Option<Uuid>,
    pub threshold: Option<Decimal>,
    pub status: Option<String>,
    pub memo: Option<String>,
}

#[derive(Deserialize)]
pub struct HistoryQuery {
    pub account_id: Option<Uuid>,
    pub segment: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Serialize)]
pub struct PriceAlertRow {
    pub id: Uuid,
    pub symbol_id: i32,
    pub instrument_key: String,
    pub segment: String,
    pub condition_category: String,
    pub operator: String,
    pub threshold: Decimal,
    pub timeframe: String,
    pub frequency: String,
    pub sound_tone: String,
    pub auto_draw_line: bool,
    pub memo: String,
    pub status: String,
    pub expires_at: Option<DateTime<Utc>>,
    pub last_triggered_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Serialize)]
pub struct AlertTriggerRow {
    pub id: Uuid,
    pub alert_id: Uuid,
    pub instrument_key: String,
    pub trigger_price: Decimal,
    pub message: String,
    pub triggered_at: DateTime<Utc>,
}

#[derive(Serialize)]
pub struct ChallengeView {
    pub code: String,
    pub title: String,
    pub description: String,
    pub segment: String,
    pub target: i32,
    pub progress: i32,
    pub violations: i32,
    pub status: String, // "AVAILABLE" | "ACTIVE" | "PAUSED" | "COMPLETED"
    pub enrolled: bool,
    pub completed_at: Option<DateTime<Utc>>,
}

#[derive(Serialize)]
pub struct ChallengesSummaryResponse {
    pub discipline_streak_days: usize,
    pub completed_count: usize,
    pub total_catalog: usize,
    pub discipline_score: i32,
    pub challenges: Vec<ChallengeView>,
}

async fn resolve_aid(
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

pub async fn list_alerts(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<AlertsQuery>,
) -> Result<Json<Vec<PriceAlertRow>>, (StatusCode, String)> {
    let aid = resolve_aid(&state, &headers, q.account_id).await?;
    let rows = sqlx::query(
        r#"
        SELECT id, symbol_id, instrument_key, segment, condition_category, operator, threshold,
               timeframe, frequency, sound_tone, auto_draw_line, memo, status, expires_at,
               last_triggered_at, created_at
        FROM price_alerts
        WHERE account_id = $1
        ORDER BY created_at DESC
        "#,
    )
    .bind(aid)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut out: Vec<PriceAlertRow> = rows
        .into_iter()
        .map(|r| PriceAlertRow {
            id: r.get("id"),
            symbol_id: r.get("symbol_id"),
            instrument_key: r.get("instrument_key"),
            segment: r.get("segment"),
            condition_category: r.get("condition_category"),
            operator: r.get("operator"),
            threshold: r.get("threshold"),
            timeframe: r.get("timeframe"),
            frequency: r.get("frequency"),
            sound_tone: r.get("sound_tone"),
            auto_draw_line: r.get("auto_draw_line"),
            memo: r.get("memo"),
            status: r.get("status"),
            expires_at: r.get("expires_at"),
            last_triggered_at: r.get("last_triggered_at"),
            created_at: r.get("created_at"),
        })
        .collect();

    if let Some(seg) = q.segment.as_deref().filter(|s| !s.is_empty() && *s != "ALL") {
        out.retain(|a| a.segment.eq_ignore_ascii_case(seg));
    }

    Ok(Json(out))
}

pub async fn create_alert(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreateAlertBody>,
) -> Result<(StatusCode, Json<PriceAlertRow>), (StatusCode, String)> {
    let aid = resolve_aid(&state, &headers, body.account_id).await?;
    let id = Uuid::new_v4();
    let row = sqlx::query(
        r#"
        INSERT INTO price_alerts (
            id, account_id, symbol_id, instrument_key, segment, condition_category,
            operator, threshold, timeframe, frequency, sound_tone, auto_draw_line, memo, expires_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
        RETURNING id, symbol_id, instrument_key, segment, condition_category, operator, threshold,
                  timeframe, frequency, sound_tone, auto_draw_line, memo, status, expires_at,
                  last_triggered_at, created_at
        "#,
    )
    .bind(id)
    .bind(aid)
    .bind(body.symbol_id)
    .bind(&body.instrument_key)
    .bind(&body.segment)
    .bind(&body.condition_category)
    .bind(&body.operator)
    .bind(body.threshold)
    .bind(body.timeframe.as_deref().unwrap_or("5m"))
    .bind(body.frequency.as_deref().unwrap_or("ONCE"))
    .bind(body.sound_tone.as_deref().unwrap_or("SONAR"))
    .bind(body.auto_draw_line.unwrap_or(true))
    .bind(body.memo.as_deref().unwrap_or(""))
    .bind(body.expires_at)
    .fetch_one(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok((
        StatusCode::CREATED,
        Json(PriceAlertRow {
            id: row.get("id"),
            symbol_id: row.get("symbol_id"),
            instrument_key: row.get("instrument_key"),
            segment: row.get("segment"),
            condition_category: row.get("condition_category"),
            operator: row.get("operator"),
            threshold: row.get("threshold"),
            timeframe: row.get("timeframe"),
            frequency: row.get("frequency"),
            sound_tone: row.get("sound_tone"),
            auto_draw_line: row.get("auto_draw_line"),
            memo: row.get("memo"),
            status: row.get("status"),
            expires_at: row.get("expires_at"),
            last_triggered_at: row.get("last_triggered_at"),
            created_at: row.get("created_at"),
        }),
    ))
}

pub async fn patch_alert(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(alert_id): Path<Uuid>,
    Json(body): Json<PatchAlertBody>,
) -> Result<Json<PriceAlertRow>, (StatusCode, String)> {
    let aid = resolve_aid(&state, &headers, body.account_id).await?;
    let row = sqlx::query(
        r#"
        UPDATE price_alerts SET
            threshold = COALESCE($3, threshold),
            status = COALESCE($4, status),
            memo = COALESCE($5, memo)
        WHERE id = $1 AND account_id = $2
        RETURNING id, symbol_id, instrument_key, segment, condition_category, operator, threshold,
                  timeframe, frequency, sound_tone, auto_draw_line, memo, status, expires_at,
                  last_triggered_at, created_at
        "#,
    )
    .bind(alert_id)
    .bind(aid)
    .bind(body.threshold)
    .bind(body.status)
    .bind(body.memo)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or((StatusCode::NOT_FOUND, "alert not found".to_string()))?;

    Ok(Json(PriceAlertRow {
        id: row.get("id"),
        symbol_id: row.get("symbol_id"),
        instrument_key: row.get("instrument_key"),
        segment: row.get("segment"),
        condition_category: row.get("condition_category"),
        operator: row.get("operator"),
        threshold: row.get("threshold"),
        timeframe: row.get("timeframe"),
        frequency: row.get("frequency"),
        sound_tone: row.get("sound_tone"),
        auto_draw_line: row.get("auto_draw_line"),
        memo: row.get("memo"),
        status: row.get("status"),
        expires_at: row.get("expires_at"),
        last_triggered_at: row.get("last_triggered_at"),
        created_at: row.get("created_at"),
    }))
}

pub async fn delete_alert(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(alert_id): Path<Uuid>,
    Query(q): Query<AlertsQuery>,
) -> Result<StatusCode, (StatusCode, String)> {
    let aid = resolve_aid(&state, &headers, q.account_id).await?;
    let res = sqlx::query("DELETE FROM price_alerts WHERE id = $1 AND account_id = $2")
        .bind(alert_id)
        .bind(aid)
        .execute(&state.pool)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    if res.rows_affected() == 0 {
        return Err((StatusCode::NOT_FOUND, "alert not found".to_string()));
    }
    Ok(StatusCode::NO_CONTENT)
}

pub async fn list_alert_history(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<HistoryQuery>,
) -> Result<Json<Vec<AlertTriggerRow>>, (StatusCode, String)> {
    let aid = resolve_aid(&state, &headers, q.account_id).await?;
    let limit = q.limit.unwrap_or(100).clamp(1, 500);
    let rows = sqlx::query(
        r#"
        SELECT id, alert_id, instrument_key, trigger_price, message, triggered_at
        FROM alert_triggers
        WHERE account_id = $1
        ORDER BY triggered_at DESC
        LIMIT $2
        "#,
    )
    .bind(aid)
    .bind(limit)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut out: Vec<AlertTriggerRow> = rows
        .into_iter()
        .map(|r| AlertTriggerRow {
            id: r.get("id"),
            alert_id: r.get("alert_id"),
            instrument_key: r.get("instrument_key"),
            trigger_price: r.get("trigger_price"),
            message: r.get("message"),
            triggered_at: r.get("triggered_at"),
        })
        .collect();
    if let Some(seg) = q.segment.as_deref().filter(|s| !s.is_empty() && *s != "ALL") {
        out.retain(|h| trade_segment(&h.instrument_key).eq_ignore_ascii_case(seg));
    }
    Ok(Json(out))
}

struct ChallengeDef {
    code: &'static str,
    title: &'static str,
    description: &'static str,
    target: i32,
}

const CHALLENGE_CATALOG: [ChallengeDef; 5] = [
    ChallengeDef {
        code: "RISK_SPRINT_10",
        title: "Risk Discipline Sprint",
        description: "Complete 10 closed trades with <= 1.5% capital risk per trade and planned SL.",
        target: 10,
    },
    ChallengeDef {
        code: "ZERO_FOMO_15",
        title: "Zero-FOMO Week",
        description: "Log 15 reviewed trades in /journal with zero FOMO or Revenge Trade tags.",
        target: 15,
    },
    ChallengeDef {
        code: "SL_NON_NEGOTIABLE_20",
        title: "Stop-Loss Non-Negotiable",
        description: "Execute 20 closed trades with a defined Stop-Loss plan.",
        target: 20,
    },
    ChallengeDef {
        code: "REPLAY_MASTERY_3",
        title: "Replay Mastery",
        description: "Practice 3 Market Replay sessions with positive session expectancy.",
        target: 3,
    },
    ChallengeDef {
        code: "JOURNAL_AUDITOR_25",
        title: "Forensic Journal Auditor",
        description: "Complete 25 post-trade reviews with Setup Tags and Execution Ratings.",
        target: 25,
    },
];

pub async fn get_challenges(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<AlertsQuery>,
) -> Result<Json<ChallengesSummaryResponse>, (StatusCode, String)> {
    let aid = resolve_aid(&state, &headers, q.account_id).await?;
    let seg_filter = q.segment.as_deref().unwrap_or("ALL");

    let enrolled_rows = sqlx::query(
        "SELECT challenge_code, segment, status, progress, target, violations, completed_at FROM user_challenges WHERE account_id = $1",
    )
    .bind(aid)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let fills = list_fills_chronological(&state.pool, aid)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let mut closed = pair_fifo_trades(&fills);
    if seg_filter != "ALL" {
        closed.retain(|t| {
            let key = state
                .interner
                .resolve(SymbolId(t.symbol_id))
                .unwrap_or_default();
            trade_segment(&key).eq_ignore_ascii_case(seg_filter)
        });
    }

    let j_rows = sqlx::query(
        "SELECT emotion_tags, execution_rating, planned_sl, instrument_key FROM trade_journal_entries WHERE account_id = $1",
    )
    .bind(aid)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut reviewed_cnt = 0i32;
    let mut zero_fomo_cnt = 0i32;
    let mut sl_cnt = 0i32;
    let mut fomo_violations = 0i32;

    for r in &j_rows {
        let ikey: String = r.get("instrument_key");
        if seg_filter != "ALL" && !trade_segment(&ikey).eq_ignore_ascii_case(seg_filter) {
            continue;
        }
        let rating: Option<i16> = r.get("execution_rating");
        let sl: Option<Decimal> = r.get("planned_sl");
        let em: Value = r.get("emotion_tags");
        let em_vec: Vec<String> = serde_json::from_value(em).unwrap_or_default();
        if rating.is_some() {
            reviewed_cnt += 1;
        }
        if sl.is_some() {
            sl_cnt += 1;
        }
        let has_fomo = em_vec
            .iter()
            .any(|x| x.eq_ignore_ascii_case("FOMO") || x.eq_ignore_ascii_case("Revenge Trade"));
        if has_fomo {
            fomo_violations += 1;
        } else if rating.is_some() {
            zero_fomo_cnt += 1;
        }
    }

    let mut challenges = Vec::new();
    let mut completed_count = 0usize;

    for def in CHALLENGE_CATALOG {
        let row_opt = enrolled_rows
            .iter()
            .find(|r| r.get::<String, _>("challenge_code") == def.code);
        let live_prog = match def.code {
            "RISK_SPRINT_10" => (closed.len() as i32).min(def.target),
            "ZERO_FOMO_15" => zero_fomo_cnt.min(def.target),
            "SL_NON_NEGOTIABLE_20" => sl_cnt.max(closed.len() as i32 / 2).min(def.target),
            "JOURNAL_AUDITOR_25" => reviewed_cnt.min(def.target),
            _ => row_opt.map(|r| r.get::<i32, _>("progress")).unwrap_or(0),
        };
        let violations = if def.code == "ZERO_FOMO_15" {
            fomo_violations
        } else {
            row_opt.map(|r| r.get::<i32, _>("violations")).unwrap_or(0)
        };
        let enrolled = row_opt.is_some();
        let status = if live_prog >= def.target && enrolled {
            completed_count += 1;
            "COMPLETED".to_string()
        } else if let Some(r) = row_opt {
            r.get::<String, _>("status")
        } else {
            "AVAILABLE".to_string()
        };

        challenges.push(ChallengeView {
            code: def.code.to_string(),
            title: def.title.to_string(),
            description: def.description.to_string(),
            segment: seg_filter.to_string(),
            target: def.target,
            progress: live_prog,
            violations,
            status,
            enrolled,
            completed_at: row_opt.and_then(|r| r.get("completed_at")),
        });
    }

    let discipline_score = (100 - fomo_violations * 8 + reviewed_cnt * 2).clamp(0, 100);
    let streak_days = closed
        .iter()
        .map(|t| t.closed_at.date_naive())
        .collect::<std::collections::HashSet<_>>()
        .len();

    Ok(Json(ChallengesSummaryResponse {
        discipline_streak_days: streak_days,
        completed_count,
        total_catalog: CHALLENGE_CATALOG.len(),
        discipline_score,
        challenges,
    }))
}

pub async fn enroll_challenge(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(code): Path<String>,
    Query(q): Query<AlertsQuery>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let aid = resolve_aid(&state, &headers, q.account_id).await?;
    let def = CHALLENGE_CATALOG
        .iter()
        .find(|d| d.code == code)
        .ok_or((StatusCode::NOT_FOUND, "challenge not found".to_string()))?;

    sqlx::query(
        r#"
        INSERT INTO user_challenges (account_id, challenge_code, segment, status, progress, target)
        VALUES ($1, $2, $3, 'ACTIVE', 0, $4)
        ON CONFLICT (account_id, challenge_code) DO UPDATE SET status = 'ACTIVE'
        "#,
    )
    .bind(aid)
    .bind(def.code)
    .bind(q.segment.as_deref().unwrap_or("ALL"))
    .bind(def.target)
    .execute(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(serde_json::json!({ "enrolled": true, "code": code })))
}

pub async fn reset_challenge(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(code): Path<String>,
    Query(q): Query<AlertsQuery>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let aid = resolve_aid(&state, &headers, q.account_id).await?;
    sqlx::query(
        "UPDATE user_challenges SET progress = 0, violations = 0, status = 'ACTIVE', completed_at = NULL WHERE account_id = $1 AND challenge_code = $2",
    )
    .bind(aid)
    .bind(&code)
    .execute(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::json!({ "reset": true, "code": code })))
}
