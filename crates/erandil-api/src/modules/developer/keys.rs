use axum::{extract::{Path, State}, http::{HeaderMap, StatusCode}, Json};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use uuid::Uuid;

use super::shared::{require_user, sha256_hex};
use crate::state::AppState;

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

