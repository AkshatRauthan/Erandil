use chrono::Utc;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use sqlx::{PgPool, Row};
use std::time::Instant;
use tokio::sync::broadcast;
use uuid::Uuid;

type HmacSha256 = Hmac<Sha256>;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct WebhookEvent {
    pub user_id: Uuid,
    pub event_type: String,
    pub payload: serde_json::Value,
}

pub fn sign_webhook_payload(secret: &str, ts: i64, body: &str) -> String {
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes())
        .unwrap_or_else(|_| HmacSha256::new_from_slice(b"erandil_fallback").unwrap());
    mac.update(format!("{ts}.{body}").as_bytes());
    format!("sha256={}", hex::encode(mac.finalize().into_bytes()))
}

pub fn spawn_webhook_dispatcher(pool: PgPool, mut rx: broadcast::Receiver<WebhookEvent>) {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    tokio::spawn(async move {
        while let Ok(ev) = rx.recv().await {
            let rows = sqlx::query(
                r#"
                SELECT id, target_url, signing_secret, subscribed_events
                FROM webhooks
                WHERE user_id = $1 AND is_active = TRUE
                "#,
            )
            .bind(ev.user_id)
            .fetch_all(&pool)
            .await
            .unwrap_or_default();

            for row in rows {
                let subscribed: Vec<String> = row.try_get("subscribed_events").unwrap_or_default();
                if !subscribed.is_empty()
                    && !subscribed.iter().any(|e| e == "*" || e == &ev.event_type)
                {
                    continue;
                }
                let wh_id: Uuid = row.get("id");
                let target_url: String = row.get("target_url");
                let secret: String = row.get("signing_secret");
                let pool_c = pool.clone();
                let client_c = client.clone();
                let ev_c = ev.clone();

                tokio::spawn(async move {
                    deliver_once(&pool_c, &client_c, wh_id, &target_url, &secret, &ev_c, 1).await;
                });
            }
        }
    });
}

pub async fn deliver_once(
    pool: &PgPool,
    client: &reqwest::Client,
    wh_id: Uuid,
    target_url: &str,
    secret: &str,
    ev: &WebhookEvent,
    attempt: i16,
) -> (Option<i16>, i32, String) {
    let ts = Utc::now().timestamp();
    let envelope = serde_json::json!({
        "event": ev.event_type,
        "timestamp": ts,
        "data": ev.payload,
    });
    let body = serde_json::to_string(&envelope).unwrap_or_default();
    let sig = sign_webhook_payload(secret, ts, &body);

    let t0 = Instant::now();
    let resp = client
        .post(target_url)
        .header("Content-Type", "application/json")
        .header("X-Erandil-Signature", sig)
        .header("X-Erandil-Timestamp", ts.to_string())
        .body(body)
        .send()
        .await;
    let elapsed_ms = t0.elapsed().as_millis() as i32;

    let (http_status, preview, status) = match resp {
        Ok(r) => {
            let code = r.status().as_u16() as i16;
            let text = r.text().await.unwrap_or_default();
            let preview: String = text.chars().take(1000).collect();
            let st = if (200..300).contains(&code) {
                "SUCCESS"
            } else if attempt < 3 {
                "RETRYING"
            } else {
                "FAILED"
            };
            (Some(code), preview, st.to_string())
        }
        Err(e) => {
            let st = if attempt < 3 { "RETRYING" } else { "FAILED" };
            (None, e.to_string().chars().take(1000).collect(), st.to_string())
        }
    };

    let _ = sqlx::query(
        r#"
        INSERT INTO webhook_deliveries
            (webhook_id, user_id, event_type, payload_json, attempt, http_status, response_time_ms, response_body_preview, status)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        "#,
    )
    .bind(wh_id)
    .bind(ev.user_id)
    .bind(&ev.event_type)
    .bind(&envelope)
    .bind(attempt)
    .bind(http_status)
    .bind(elapsed_ms)
    .bind(&preview)
    .bind(&status)
    .execute(pool)
    .await;

    if status == "SUCCESS" {
        let _ = sqlx::query(
            "UPDATE webhooks SET consecutive_failures = 0, last_delivery_at = NOW() WHERE id = $1",
        )
        .bind(wh_id)
        .execute(pool)
        .await;
    } else {
        let _ = sqlx::query(
            "UPDATE webhooks SET consecutive_failures = consecutive_failures + 1, is_active = CASE WHEN consecutive_failures + 1 >= 20 THEN FALSE ELSE is_active END WHERE id = $1",
        )
        .bind(wh_id)
        .execute(pool)
        .await;
    }

    (http_status, elapsed_ms, status)
}
