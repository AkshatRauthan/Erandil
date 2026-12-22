use axum::{extract::{Path, State}, http::{HeaderMap, StatusCode}, Json};
use chrono::{DateTime, Utc};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use uuid::Uuid;

use super::shared::{require_user, sha256_hex};
use crate::services::{order_queue::QueuedOrderCommand, webhook_dispatcher::{deliver_once, WebhookEvent}};
use crate::state::AppState;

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
