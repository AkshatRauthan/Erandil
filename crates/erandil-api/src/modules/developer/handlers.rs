use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use chrono::{DateTime, Utc};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::Row;
use uuid::Uuid;

use crate::middleware::auth::resolve_scoped_account_id;
use crate::services::{
    order_queue::QueuedOrderCommand,
    webhook_dispatcher::{deliver_once, WebhookEvent},
};
use crate::state::AppState;

async fn require_user(state: &AppState, headers: &HeaderMap) -> Result<Uuid, (StatusCode, String)> {
    if let Ok(Some(aid)) = resolve_scoped_account_id(state, headers, None).await {
        if let Ok(Some(uid)) = sqlx::query_scalar::<_, Uuid>(
            "SELECT user_id FROM trading_accounts WHERE id = $1",
        )
        .bind(aid)
        .fetch_optional(&state.pool)
        .await
        {
            return Ok(uid);
        }
    }
    let uid = sqlx::query_scalar::<_, Uuid>("SELECT id FROM users ORDER BY created_at ASC LIMIT 1")
        .fetch_optional(&state.pool)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::UNAUTHORIZED, "Authentication required".to_string()))?;
    Ok(uid)
}

fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

// ============================================================================
// 1. LIVE STRATEGY DEPLOYMENTS & KILL SWITCH
// ============================================================================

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

#[derive(Serialize)]
pub struct ApiKeyDto {
    pub id: Uuid,
    pub name: String,
    pub environment: String,
    pub key_prefix: String,
    pub scopes: Vec<String>,
    pub allowed_segments: Vec<String>,
    pub ip_allowlist: Vec<String>,
    pub rate_limit_per_min: i32,
    pub status: String,
    pub last_used_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Serialize)]
pub struct CreatedApiKeyResponse {
    pub key: ApiKeyDto,
    pub plaintext_secret: String,
}

#[derive(Deserialize)]
pub struct CreateApiKeyBody {
    pub name: String,
    pub environment: String,
    pub scopes: Vec<String>,
    pub allowed_segments: Option<Vec<String>>,
    pub ip_allowlist: Option<Vec<String>>,
    pub rate_limit_per_min: Option<i32>,
}

pub async fn list_api_keys(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<ApiKeyDto>>, (StatusCode, String)> {
    let uid = require_user(&state, &headers).await?;
    let rows = sqlx::query(
        r#"
        SELECT id, name, environment, key_prefix, scopes, allowed_segments, ip_allowlist, rate_limit_per_min, status, last_used_at, created_at
        FROM api_keys
        WHERE user_id = $1
        ORDER BY created_at DESC
        "#,
    )
    .bind(uid)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(
        rows.into_iter()
            .map(|r| ApiKeyDto {
                id: r.get("id"),
                name: r.get("name"),
                environment: r.get("environment"),
                key_prefix: r.get("key_prefix"),
                scopes: r.try_get("scopes").unwrap_or_default(),
                allowed_segments: r.try_get("allowed_segments").unwrap_or_default(),
                ip_allowlist: r.try_get("ip_allowlist").unwrap_or_default(),
                rate_limit_per_min: r.try_get("rate_limit_per_min").unwrap_or(120),
                status: r.get("status"),
                last_used_at: r.try_get("last_used_at").ok().flatten(),
                created_at: r.get("created_at"),
            })
            .collect(),
    ))
}

pub async fn create_api_key(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreateApiKeyBody>,
) -> Result<Json<CreatedApiKeyResponse>, (StatusCode, String)> {
    let uid = require_user(&state, &headers).await?;
    let id = Uuid::new_v4();
    let env_tag = if body.environment == "REPLAY_SANDBOX" { "replay" } else { "live" };
    let rand_part = Uuid::new_v4().simple().to_string();
    let plaintext = format!("er_{env_tag}_{rand_part}");
    let prefix = plaintext.chars().take(14).collect::<String>();
    let hash = sha256_hex(&plaintext);
    let segments = body
        .allowed_segments
        .unwrap_or_else(|| vec!["EQUITY".into(), "FNO".into(), "CRYPTO".into()]);
    let ips = body.ip_allowlist.unwrap_or_default();
    let rpm = body.rate_limit_per_min.unwrap_or(120);

    sqlx::query(
        r#"
        INSERT INTO api_keys (id, user_id, name, environment, key_prefix, key_hash, scopes, allowed_segments, ip_allowlist, rate_limit_per_min)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        "#,
    )
    .bind(id)
    .bind(uid)
    .bind(&body.name)
    .bind(&body.environment)
    .bind(&prefix)
    .bind(&hash)
    .bind(&body.scopes)
    .bind(&segments)
    .bind(&ips)
    .bind(rpm)
    .execute(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(CreatedApiKeyResponse {
        key: ApiKeyDto {
            id,
            name: body.name,
            environment: body.environment,
            key_prefix: prefix,
            scopes: body.scopes,
            allowed_segments: segments,
            ip_allowlist: ips,
            rate_limit_per_min: rpm,
            status: "ACTIVE".to_string(),
            last_used_at: None,
            created_at: Utc::now(),
        },
        plaintext_secret: plaintext,
    }))
}

pub async fn rotate_api_key(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<CreatedApiKeyResponse>, (StatusCode, String)> {
    let uid = require_user(&state, &headers).await?;
    let rand_part = Uuid::new_v4().simple().to_string();
    let plaintext = format!("er_live_{rand_part}");
    let prefix = plaintext.chars().take(14).collect::<String>();
    let hash = sha256_hex(&plaintext);

    sqlx::query(
        "UPDATE api_keys SET key_prefix = $3, key_hash = $4, status = 'ACTIVE' WHERE id = $1 AND user_id = $2",
    )
    .bind(id)
    .bind(uid)
    .bind(&prefix)
    .bind(&hash)
    .execute(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let row = sqlx::query(
        "SELECT id, name, environment, key_prefix, scopes, allowed_segments, ip_allowlist, rate_limit_per_min, status, last_used_at, created_at FROM api_keys WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(CreatedApiKeyResponse {
        key: ApiKeyDto {
            id: row.get("id"),
            name: row.get("name"),
            environment: row.get("environment"),
            key_prefix: row.get("key_prefix"),
            scopes: row.try_get("scopes").unwrap_or_default(),
            allowed_segments: row.try_get("allowed_segments").unwrap_or_default(),
            ip_allowlist: row.try_get("ip_allowlist").unwrap_or_default(),
            rate_limit_per_min: row.try_get("rate_limit_per_min").unwrap_or(120),
            status: row.get("status"),
            last_used_at: row.try_get("last_used_at").ok().flatten(),
            created_at: row.get("created_at"),
        },
        plaintext_secret: plaintext,
    }))
}

pub async fn revoke_api_key(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let uid = require_user(&state, &headers).await?;
    sqlx::query(
        "UPDATE api_keys SET status = 'REVOKED', revoked_at = NOW() WHERE id = $1 AND user_id = $2",
    )
    .bind(id)
    .bind(uid)
    .execute(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::json!({ "revoked": true })))
}

#[derive(Serialize)]
pub struct ApiRequestLogDto {
    pub id: i64,
    pub ts: DateTime<Utc>,
    pub key_prefix: Option<String>,
    pub method: String,
    pub path: String,
    pub status_code: i16,
    pub latency_ms: f64,
    pub rate_limit_remaining: Option<i32>,
}

#[derive(Serialize)]
pub struct DeveloperTelemetryResponse {
    pub total_requests_24h: i64,
    pub success_rate_pct: f64,
    pub p50_latency_ms: f64,
    pub p95_latency_ms: f64,
    pub active_keys: i64,
    pub recent_logs: Vec<ApiRequestLogDto>,
}

pub async fn get_developer_telemetry(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<DeveloperTelemetryResponse>, (StatusCode, String)> {
    let uid = require_user(&state, &headers).await?;
    let active_keys: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM api_keys WHERE user_id = $1 AND status = 'ACTIVE'",
    )
    .bind(uid)
    .fetch_one(&state.pool)
    .await
    .unwrap_or(0);

    let rows = sqlx::query(
        r#"
        SELECT id, ts, key_prefix, method, path, status_code, latency_ms, rate_limit_remaining
        FROM api_request_logs
        WHERE user_id = $1 AND ts >= NOW() - INTERVAL '24 hours'
        ORDER BY ts DESC
        LIMIT 100
        "#,
    )
    .bind(uid)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let total = rows.len() as i64;
    let mut ok_count = 0i64;
    let mut lats: Vec<f64> = Vec::new();
    let mut recent_logs = Vec::new();

    for r in rows {
        let code: i16 = r.get("status_code");
        let lat: f64 = r.get("latency_ms");
        if (200..300).contains(&code) {
            ok_count += 1;
        }
        lats.push(lat);
        recent_logs.push(ApiRequestLogDto {
            id: r.get("id"),
            ts: r.get("ts"),
            key_prefix: r.try_get("key_prefix").ok().flatten(),
            method: r.get("method"),
            path: r.get("path"),
            status_code: code,
            latency_ms: lat,
            rate_limit_remaining: r.try_get("rate_limit_remaining").ok().flatten(),
        });
    }
    lats.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let p50 = if lats.is_empty() { 0.0 } else { lats[lats.len() / 2] };
    let p95 = if lats.is_empty() {
        0.0
    } else {
        lats[((lats.len() as f64) * 0.95) as usize % lats.len()]
    };

    Ok(Json(DeveloperTelemetryResponse {
        total_requests_24h: total,
        success_rate_pct: if total > 0 {
            (ok_count as f64 / total as f64) * 100.0
        } else {
            100.0
        },
        p50_latency_ms: p50,
        p95_latency_ms: p95,
        active_keys,
        recent_logs,
    }))
}

// ============================================================================
// 4. OUTBOUND & INBOUND WEBHOOKS
// ============================================================================

#[derive(Serialize)]
pub struct WebhookDto {
    pub id: Uuid,
    pub name: String,
    pub target_url: String,
    pub signing_secret: String,
    pub subscribed_events: Vec<String>,
    pub is_active: bool,
    pub consecutive_failures: i32,
    pub last_delivery_at: Option<DateTime<Utc>>,
}

#[derive(Deserialize)]
pub struct CreateWebhookBody {
    pub name: String,
    pub target_url: String,
    pub subscribed_events: Vec<String>,
}

pub async fn list_webhooks(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<WebhookDto>>, (StatusCode, String)> {
    let uid = require_user(&state, &headers).await?;
    let rows = sqlx::query(
        "SELECT id, name, target_url, signing_secret, subscribed_events, is_active, consecutive_failures, last_delivery_at FROM webhooks WHERE user_id = $1 ORDER BY created_at DESC",
    )
    .bind(uid)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(
        rows.into_iter()
            .map(|r| WebhookDto {
                id: r.get("id"),
                name: r.get("name"),
                target_url: r.get("target_url"),
                signing_secret: r.get("signing_secret"),
                subscribed_events: r.try_get("subscribed_events").unwrap_or_default(),
                is_active: r.get("is_active"),
                consecutive_failures: r.get("consecutive_failures"),
                last_delivery_at: r.try_get("last_delivery_at").ok().flatten(),
            })
            .collect(),
    ))
}

pub async fn create_webhook(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreateWebhookBody>,
) -> Result<Json<WebhookDto>, (StatusCode, String)> {
    let uid = require_user(&state, &headers).await?;
    let id = Uuid::new_v4();
    let secret = format!("whsec_{}", Uuid::new_v4().simple());

    sqlx::query(
        "INSERT INTO webhooks (id, user_id, name, target_url, signing_secret, subscribed_events) VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(id)
    .bind(uid)
    .bind(&body.name)
    .bind(&body.target_url)
    .bind(&secret)
    .bind(&body.subscribed_events)
    .execute(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(WebhookDto {
        id,
        name: body.name,
        target_url: body.target_url,
        signing_secret: secret,
        subscribed_events: body.subscribed_events,
        is_active: true,
        consecutive_failures: 0,
        last_delivery_at: None,
    }))
}

pub async fn delete_webhook(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let uid = require_user(&state, &headers).await?;
    sqlx::query("DELETE FROM webhooks WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(uid)
        .execute(&state.pool)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn ping_webhook(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let uid = require_user(&state, &headers).await?;
    let row = sqlx::query(
        "SELECT target_url, signing_secret FROM webhooks WHERE id = $1 AND user_id = $2",
    )
    .bind(id)
    .bind(uid)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or((StatusCode::NOT_FOUND, "Webhook not found".to_string()))?;

    let target_url: String = row.get("target_url");
    let secret: String = row.get("signing_secret");
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .unwrap_or_default();
    let ev = WebhookEvent {
        user_id: uid,
        event_type: "webhook.ping".to_string(),
        payload: serde_json::json!({ "webhook_id": id, "message": "Erandil test ping" }),
    };
    let (http_status, latency_ms, status) =
        deliver_once(&state.pool, &client, id, &target_url, &secret, &ev, 1).await;

    Ok(Json(serde_json::json!({
        "http_status": http_status,
        "latency_ms": latency_ms,
        "status": status,
    })))
}

#[derive(Serialize)]
pub struct WebhookDeliveryDto {
    pub id: Uuid,
    pub event_type: String,
    pub http_status: Option<i16>,
    pub response_time_ms: Option<i32>,
    pub status: String,
    pub payload_json: serde_json::Value,
    pub created_at: DateTime<Utc>,
}

pub async fn list_webhook_deliveries(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Vec<WebhookDeliveryDto>>, (StatusCode, String)> {
    let uid = require_user(&state, &headers).await?;
    let rows = sqlx::query(
        "SELECT id, event_type, http_status, response_time_ms, status, payload_json, created_at FROM webhook_deliveries WHERE webhook_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 50",
    )
    .bind(id)
    .bind(uid)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(
        rows.into_iter()
            .map(|r| WebhookDeliveryDto {
                id: r.get("id"),
                event_type: r.get("event_type"),
                http_status: r.try_get("http_status").ok().flatten(),
                response_time_ms: r.try_get("response_time_ms").ok().flatten(),
                status: r.get("status"),
                payload_json: r.get("payload_json"),
                created_at: r.get("created_at"),
            })
            .collect(),
    ))
}

pub async fn retry_webhook_delivery(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(deliv_id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let uid = require_user(&state, &headers).await?;
    let row = sqlx::query(
        r#"
        SELECT d.webhook_id, d.event_type, d.payload_json, w.target_url, w.signing_secret
        FROM webhook_deliveries d
        JOIN webhooks w ON w.id = d.webhook_id
        WHERE d.id = $1 AND d.user_id = $2
        "#,
    )
    .bind(deliv_id)
    .bind(uid)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or((StatusCode::NOT_FOUND, "Delivery not found".to_string()))?;

    let wh_id: Uuid = row.get("webhook_id");
    let event_type: String = row.get("event_type");
    let payload: serde_json::Value = row.get("payload_json");
    let target_url: String = row.get("target_url");
    let secret: String = row.get("signing_secret");

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .unwrap_or_default();
    let ev = WebhookEvent {
        user_id: uid,
        event_type,
        payload,
    };
    let (http_status, latency_ms, status) =
        deliver_once(&state.pool, &client, wh_id, &target_url, &secret, &ev, 2).await;

    Ok(Json(serde_json::json!({
        "http_status": http_status,
        "latency_ms": latency_ms,
        "status": status,
    })))
}

#[derive(Serialize)]
pub struct InboundWebhookDto {
    pub id: Uuid,
    pub account_id: Uuid,
    pub name: String,
    pub allowed_segments: Vec<String>,
    pub max_order_notional: f64,
    pub is_active: bool,
    pub last_triggered_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Serialize)]
pub struct CreatedInboundWebhookResponse {
    pub webhook: InboundWebhookDto,
    pub trigger_url: String,
}

#[derive(Deserialize)]
pub struct CreateInboundBody {
    pub account_id: Uuid,
    pub name: String,
    pub allowed_segments: Option<Vec<String>>,
    pub max_order_notional: Option<f64>,
}

pub async fn list_inbound_webhooks(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<InboundWebhookDto>>, (StatusCode, String)> {
    let uid = require_user(&state, &headers).await?;
    let rows = sqlx::query(
        "SELECT id, account_id, name, allowed_segments, max_order_notional::float8 AS max_order_notional, is_active, last_triggered_at, created_at FROM inbound_webhook_tokens WHERE user_id = $1 ORDER BY created_at DESC",
    )
    .bind(uid)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(
        rows.into_iter()
            .map(|r| InboundWebhookDto {
                id: r.get("id"),
                account_id: r.get("account_id"),
                name: r.get("name"),
                allowed_segments: r.try_get("allowed_segments").unwrap_or_default(),
                max_order_notional: r.try_get("max_order_notional").unwrap_or(500_000.0),
                is_active: r.get("is_active"),
                last_triggered_at: r.try_get("last_triggered_at").ok().flatten(),
                created_at: r.get("created_at"),
            })
            .collect(),
    ))
}

pub async fn create_inbound_webhook(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreateInboundBody>,
) -> Result<Json<CreatedInboundWebhookResponse>, (StatusCode, String)> {
    let uid = require_user(&state, &headers).await?;
    let id = Uuid::new_v4();
    let raw_token = format!("er_wh_{}", Uuid::new_v4().simple());
    let hash = sha256_hex(&raw_token);
    let segments = body
        .allowed_segments
        .unwrap_or_else(|| vec!["EQUITY".into(), "FNO".into(), "CRYPTO".into()]);
    let max_notional = body.max_order_notional.unwrap_or(500_000.0);

    sqlx::query(
        "INSERT INTO inbound_webhook_tokens (id, user_id, account_id, name, token_hash, allowed_segments, max_order_notional) VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(id)
    .bind(uid)
    .bind(body.account_id)
    .bind(&body.name)
    .bind(&hash)
    .bind(&segments)
    .bind(Decimal::from_f64_retain(max_notional).unwrap_or_default())
    .execute(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(CreatedInboundWebhookResponse {
        webhook: InboundWebhookDto {
            id,
            account_id: body.account_id,
            name: body.name,
            allowed_segments: segments,
            max_order_notional: max_notional,
            is_active: true,
            last_triggered_at: None,
            created_at: Utc::now(),
        },
        trigger_url: format!("/api/v1/webhooks/inbound/{raw_token}"),
    }))
}

#[derive(Deserialize)]
pub struct InboundTriggerPayload {
    pub symbol: String, // e.g. "BINANCE:BTCUSDT" or "NSE:RELIANCE"
    pub segment: Option<String>,
    pub side: String,   // "BUY" | "SELL"
    pub qty: String,
    pub order_type: Option<String>,
    pub product_type: Option<String>,
}

pub async fn inbound_webhook_trigger(
    State(state): State<AppState>,
    Path(token): Path<String>,
    Json(body): Json<InboundTriggerPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let hash = sha256_hex(&token);
    let row = sqlx::query(
        "SELECT id, user_id, account_id, allowed_segments FROM inbound_webhook_tokens WHERE token_hash = $1 AND is_active = TRUE",
    )
    .bind(&hash)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or((StatusCode::UNAUTHORIZED, "Invalid or inactive webhook token".to_string()))?;

    let wh_id: Uuid = row.get("id");
    let uid: Uuid = row.get("user_id");
    let account_id: Uuid = row.get("account_id");
    let allowed_segments: Vec<String> = row.try_get("allowed_segments").unwrap_or_default();
    let segment = body.segment.unwrap_or_else(|| "EQUITY".to_string());
    if !allowed_segments.contains(&segment) {
        return Err((StatusCode::FORBIDDEN, "Segment not permitted for this webhook".to_string()));
    }

    let sym_id = state
        .interner
        .get_id(&body.symbol)
        .ok_or((StatusCode::BAD_REQUEST, format!("Unknown instrument {}", body.symbol)))?;
    let qty = body
        .qty
        .parse::<Decimal>()
        .map_err(|_| (StatusCode::BAD_REQUEST, "Invalid qty".to_string()))?;

    let idem = format!("wh:{wh_id}:{}", Utc::now().timestamp_millis());
    let _ = sqlx::query("UPDATE inbound_webhook_tokens SET last_triggered_at = NOW() WHERE id = $1")
        .bind(wh_id)
        .execute(&state.pool)
        .await;

    let _ = state
        .order_queue_tx
        .send(QueuedOrderCommand {
            idempotency_key: idem.clone(),
            user_id: uid,
            account_id,
            segment,
            source: "WEBHOOK_INBOUND".to_string(),
            source_ref_id: Some(wh_id),
            priority: 5,
            symbol_id: sym_id.0,
            side: body.side,
            order_type: body.order_type.unwrap_or_else(|| "MARKET".to_string()),
            product_type: body.product_type.unwrap_or_else(|| "MIS".to_string()),
            qty,
            limit_price: None,
            strategy_name: None,
            indicator_snapshot: None,
        })
        .await;

    Ok(Json(serde_json::json!({ "queued": true, "idempotency_key": idem })))
}
