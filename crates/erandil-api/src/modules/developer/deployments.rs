use axum::{extract::{Path, State}, http::{HeaderMap, StatusCode}, Json};
use chrono::{DateTime, Utc};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use uuid::Uuid;

use super::shared::require_user;
use crate::services::{
    order_queue::QueuedOrderCommand,
    webhook_dispatcher::WebhookEvent,
};
use crate::state::AppState;

#[derive(Deserialize)]
pub struct DeployStrategyBody {
    pub account_id: Uuid,
    pub strategy_id: Option<Uuid>,
    pub strategy_name: String,
    pub mode: String,
    pub segment: String,
    pub instrument_key: String,
    pub timeframe: String,
    pub ast_snapshot_json: serde_json::Value,
    pub max_daily_loss: Option<f64>,
    pub max_open_positions: Option<i32>,
    pub max_orders_per_minute: Option<i32>,
    pub auto_journal_enabled: Option<bool>,
}

#[derive(Serialize)]
pub struct StrategyDeploymentDto {
    pub id: Uuid,
    pub account_id: Uuid,
    pub strategy_name: String,
    pub mode: String,
    pub segment: String,
    pub instrument_key: String,
    pub timeframe: String,
    pub status: String,
    pub max_daily_loss: f64,
    pub max_open_positions: i32,
    pub indicator_state_json: serde_json::Value,
    pub last_bar_ts: Option<DateTime<Utc>>,
    pub last_signal_ts: Option<DateTime<Utc>>,
    pub last_signal_side: Option<String>,
    pub daily_realized_pnl: f64,
    pub total_realized_pnl: f64,
    pub total_trades: i32,
    pub winning_trades: i32,
    pub last_error: Option<String>,
    pub created_at: DateTime<Utc>,
}

pub async fn deploy_strategy(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<DeployStrategyBody>,
) -> Result<Json<StrategyDeploymentDto>, (StatusCode, String)> {
    let uid = require_user(&state, &headers).await?;
    let id = Uuid::new_v4();
    let max_dl = Decimal::from_f64_retain(body.max_daily_loss.unwrap_or(10_000.0)).unwrap_or_default();

    sqlx::query(
        r#"
        INSERT INTO strategy_deployments
            (id, user_id, account_id, strategy_id, strategy_name, mode, segment, instrument_key, timeframe, ast_snapshot_json, max_daily_loss, max_open_positions, max_orders_per_minute, auto_journal_enabled)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
        "#,
    )
    .bind(id)
    .bind(uid)
    .bind(body.account_id)
    .bind(body.strategy_id)
    .bind(&body.strategy_name)
    .bind(&body.mode)
    .bind(&body.segment)
    .bind(&body.instrument_key)
    .bind(&body.timeframe)
    .bind(&body.ast_snapshot_json)
    .bind(max_dl)
    .bind(body.max_open_positions.unwrap_or(1))
    .bind(body.max_orders_per_minute.unwrap_or(6))
    .bind(body.auto_journal_enabled.unwrap_or(true))
    .execute(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let _ = sqlx::query(
        "INSERT INTO strategy_execution_logs (deployment_id, level, message) VALUES ($1, 'INFO', $2)",
    )
    .bind(id)
    .bind(format!("Deployed {} on {} ({})", body.strategy_name, body.instrument_key, body.timeframe))
    .execute(&state.pool)
    .await;

    Ok(Json(StrategyDeploymentDto {
        id,
        account_id: body.account_id,
        strategy_name: body.strategy_name,
        mode: body.mode,
        segment: body.segment,
        instrument_key: body.instrument_key,
        timeframe: body.timeframe,
        status: "RUNNING".to_string(),
        max_daily_loss: body.max_daily_loss.unwrap_or(10_000.0),
        max_open_positions: body.max_open_positions.unwrap_or(1),
        indicator_state_json: serde_json::json!({}),
        last_bar_ts: None,
        last_signal_ts: None,
        last_signal_side: None,
        daily_realized_pnl: 0.0,
        total_realized_pnl: 0.0,
        total_trades: 0,
        winning_trades: 0,
        last_error: None,
        created_at: Utc::now(),
    }))
}

pub async fn list_deployments(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<StrategyDeploymentDto>>, (StatusCode, String)> {
    let uid = require_user(&state, &headers).await?;
    let rows = sqlx::query(
        r#"
        SELECT id, account_id, strategy_name, mode, segment, instrument_key, timeframe, status,
               max_daily_loss::float8 AS max_daily_loss, max_open_positions,
               indicator_state_json, last_bar_ts, last_signal_ts, last_signal_side,
               daily_realized_pnl::float8 AS daily_realized_pnl,
               total_realized_pnl::float8 AS total_realized_pnl,
               total_trades, winning_trades, last_error, created_at
        FROM strategy_deployments
        WHERE user_id = $1
        ORDER BY created_at DESC
        LIMIT 100
        "#,
    )
    .bind(uid)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let list = rows
        .into_iter()
        .map(|r| StrategyDeploymentDto {
            id: r.get("id"),
            account_id: r.get("account_id"),
            strategy_name: r.get("strategy_name"),
            mode: r.get("mode"),
            segment: r.get("segment"),
            instrument_key: r.get("instrument_key"),
            timeframe: r.get("timeframe"),
            status: r.get("status"),
            max_daily_loss: r.try_get("max_daily_loss").unwrap_or(10_000.0),
            max_open_positions: r.try_get("max_open_positions").unwrap_or(1),
            indicator_state_json: r.try_get("indicator_state_json").unwrap_or_default(),
            last_bar_ts: r.try_get("last_bar_ts").ok().flatten(),
            last_signal_ts: r.try_get("last_signal_ts").ok().flatten(),
            last_signal_side: r.try_get("last_signal_side").ok().flatten(),
            daily_realized_pnl: r.try_get("daily_realized_pnl").unwrap_or(0.0),
            total_realized_pnl: r.try_get("total_realized_pnl").unwrap_or(0.0),
            total_trades: r.try_get("total_trades").unwrap_or(0),
            winning_trades: r.try_get("winning_trades").unwrap_or(0),
            last_error: r.try_get("last_error").ok().flatten(),
            created_at: r.get("created_at"),
        })
        .collect();

    Ok(Json(list))
}

#[derive(Deserialize)]
pub struct PatchDeploymentStatusBody {
    pub status: String, // "RUNNING" | "PAUSED" | "KILLED"
}

pub async fn patch_deployment_status(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<PatchDeploymentStatusBody>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let uid = require_user(&state, &headers).await?;
    sqlx::query(
        "UPDATE strategy_deployments SET status = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2",
    )
    .bind(id)
    .bind(uid)
    .bind(&body.status)
    .execute(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let _ = sqlx::query(
        "INSERT INTO strategy_execution_logs (deployment_id, level, message) VALUES ($1, 'INFO', $2)",
    )
    .bind(id)
    .bind(format!("Status changed to {}", body.status))
    .execute(&state.pool)
    .await;

    Ok(Json(serde_json::json!({ "updated": true, "status": body.status })))
}

pub async fn kill_all_strategies(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let uid = require_user(&state, &headers).await?;
    let res = sqlx::query(
        "UPDATE strategy_deployments SET status = 'KILLED', last_error = 'Global Kill Switch', updated_at = NOW() WHERE user_id = $1 AND status = 'RUNNING'",
    )
    .bind(uid)
    .execute(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let _ = state.webhook_tx.send(WebhookEvent {
        user_id: uid,
        event_type: "strategy.killed".to_string(),
        payload: serde_json::json!({ "reason": "global_kill_switch", "killed_count": res.rows_affected() }),
    });

    Ok(Json(serde_json::json!({ "killed": res.rows_affected() })))
}

#[derive(Serialize)]
pub struct StrategyLogDto {
    pub id: i64,
    pub ts: DateTime<Utc>,
    pub level: String,
    pub message: String,
    pub indicator_snapshot: Option<serde_json::Value>,
}

pub async fn list_deployment_logs(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<Vec<StrategyLogDto>>, (StatusCode, String)> {
    let rows = sqlx::query(
        "SELECT id, ts, level, message, indicator_snapshot FROM strategy_execution_logs WHERE deployment_id = $1 ORDER BY ts DESC LIMIT 100",
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(
        rows.into_iter()
            .map(|r| StrategyLogDto {
                id: r.get("id"),
                ts: r.get("ts"),
                level: r.get("level"),
                message: r.get("message"),
                indicator_snapshot: r.try_get("indicator_snapshot").ok().flatten(),
            })
            .collect(),
    ))
}

// ============================================================================
// 2. ORDER QUEUE & SYSTEM TELEMETRY
// ============================================================================

#[derive(Serialize)]
pub struct OrderQueueEventDto {
    pub id: Uuid,
    pub idempotency_key: String,
    pub segment: String,
    pub source: String,
    pub status: String,
    pub reject_reason: Option<String>,
    pub latency_us: Option<i64>,
    pub enqueued_at: DateTime<Utc>,
}

#[derive(Serialize)]
pub struct OrderQueueTelemetryResponse {
    pub queued_count: i64,
    pub filled_count: i64,
    pub rejected_count: i64,
    pub p50_latency_us: f64,
    pub p95_latency_us: f64,
    pub p99_latency_us: f64,
    pub recent_events: Vec<OrderQueueEventDto>,
}

pub async fn get_order_queue_telemetry(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<OrderQueueTelemetryResponse>, (StatusCode, String)> {
    let uid = require_user(&state, &headers).await?;
    let rows = sqlx::query(
        r#"
        SELECT id, idempotency_key, segment, source, status, reject_reason, latency_us, enqueued_at
        FROM order_queue_events
        WHERE user_id = $1
        ORDER BY enqueued_at DESC
        LIMIT 80
        "#,
    )
    .bind(uid)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut queued = 0i64;
    let mut filled = 0i64;
    let mut rejected = 0i64;
    let mut lats: Vec<i64> = Vec::new();
    let mut recent = Vec::new();

    for r in rows {
        let st: String = r.get("status");
        if st == "QUEUED" || st == "PROCESSING" {
            queued += 1;
        } else if st == "FILLED" {
            filled += 1;
        } else {
            rejected += 1;
        }
        let lat: Option<i64> = r.try_get("latency_us").ok().flatten();
        if let Some(l) = lat {
            lats.push(l);
        }
        recent.push(OrderQueueEventDto {
            id: r.get("id"),
            idempotency_key: r.get("idempotency_key"),
            segment: r.get("segment"),
            source: r.get("source"),
            status: st,
            reject_reason: r.try_get("reject_reason").ok().flatten(),
            latency_us: lat,
            enqueued_at: r.get("enqueued_at"),
        });
    }
    lats.sort_unstable();
    let pct = |p: f64| -> f64 {
        if lats.is_empty() {
            0.0
        } else {
            let idx = ((lats.len() as f64) * p).floor() as usize;
            lats[idx.min(lats.len() - 1)] as f64
        }
    };

    Ok(Json(OrderQueueTelemetryResponse {
        queued_count: queued,
        filled_count: filled,
        rejected_count: rejected,
        p50_latency_us: pct(0.50),
        p95_latency_us: pct(0.95),
        p99_latency_us: pct(0.99),
        recent_events: recent,
    }))
}

pub async fn retry_dlq_order(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let uid = require_user(&state, &headers).await?;
    let payload: serde_json::Value = sqlx::query_scalar(
        "SELECT payload_json FROM order_queue_events WHERE id = $1 AND user_id = $2",
    )
    .bind(id)
    .bind(uid)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or((StatusCode::NOT_FOUND, "Queue event not found".to_string()))?;

    let mut cmd: QueuedOrderCommand =
        serde_json::from_value(payload).map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?;
    cmd.idempotency_key = format!("{}:retry:{}", cmd.idempotency_key, Utc::now().timestamp_millis());
    let _ = state.order_queue_tx.send(cmd).await;

    Ok(Json(serde_json::json!({ "requeued": true })))
}

#[derive(Serialize)]
pub struct SystemTelemetryResponse {
    pub active_strategies: i64,
    pub queued_orders: i64,
    pub quotes_active: usize,
    pub db_pool_size: u32,
    pub db_pool_idle: usize,
    pub ws_connected: bool,
}

pub async fn get_system_telemetry(
    State(state): State<AppState>,
) -> Json<SystemTelemetryResponse> {
    let active_strategies: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM strategy_deployments WHERE status = 'RUNNING'",
    )
    .fetch_one(&state.pool)
    .await
    .unwrap_or(0);
    let queued_orders: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM order_queue_events WHERE status IN ('QUEUED', 'PROCESSING')",
    )
    .fetch_one(&state.pool)
    .await
    .unwrap_or(0);

    Json(SystemTelemetryResponse {
        active_strategies,
        queued_orders,
        quotes_active: state.engine.all_quotes().len(),
        db_pool_size: state.pool.size(),
        db_pool_idle: state.pool.num_idle(),
        ws_connected: true,
    })
}

// ============================================================================
// 3. DEVELOPER API KEYS & TELEMETRY
// ============================================================================

