use axum::http::{HeaderMap, StatusCode};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ApiScope {
    #[serde(rename = "read:market")]
    ReadMarket,
    #[serde(rename = "read:portfolio")]
    ReadPortfolio,
    #[serde(rename = "trade:equity")]
    TradeEquity,
    #[serde(rename = "trade:fno")]
    TradeFno,
    #[serde(rename = "trade:crypto")]
    TradeCrypto,
    #[serde(rename = "admin:webhooks")]
    AdminWebhooks,
}

impl ApiScope {
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "read:market" => Some(Self::ReadMarket),
            "read:portfolio" => Some(Self::ReadPortfolio),
            "trade:equity" => Some(Self::TradeEquity),
            "trade:fno" => Some(Self::TradeFno),
            "trade:crypto" => Some(Self::TradeCrypto),
            "admin:webhooks" => Some(Self::AdminWebhooks),
            _ => None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct AuthenticatedApiKey {
    pub key_id: Uuid,
    pub user_id: Uuid,
    pub scopes: Vec<ApiScope>,
    #[allow(dead_code)]
    pub rate_limit_rps: u32,
    pub order_limit_rps: u32,
}

impl AuthenticatedApiKey {
    pub fn require_scope(&self, required: ApiScope) -> Result<(), (StatusCode, String)> {
        if self.scopes.contains(&required) {
            Ok(())
        } else {
            Err((
                StatusCode::FORBIDDEN,
                format!("INSUFFICIENT_SCOPE: missing {:?}", required),
            ))
        }
    }

    pub fn require_trade_scope_for_segment(&self, segment: &str) -> Result<(), (StatusCode, String)> {
        let required = match segment.trim().to_ascii_uppercase().as_str() {
            "EQUITY_IN" | "EQUITY_US" | "EQUITY" => ApiScope::TradeEquity,
            "FNO_IN" | "FNO" => ApiScope::TradeFno,
            "CRYPTO" => ApiScope::TradeCrypto,
            _ => {
                return Err((
                    StatusCode::BAD_REQUEST,
                    format!("unknown segment for scope check: {segment}"),
                ));
            }
        };
        self.require_scope(required)
    }
}

/// Authenticates an `X-Api-Key` header against `api_keys` (if present).
pub async fn authenticate_api_key(
    pool: &PgPool,
    headers: &HeaderMap,
) -> Result<Option<AuthenticatedApiKey>, (StatusCode, String)> {
    let Some(raw_key) = headers.get("X-Api-Key").and_then(|v| v.to_str().ok()) else {
        return Ok(None);
    };
    let mut hasher = Sha256::new();
    hasher.update(raw_key.trim().as_bytes());
    let key_hash = hex::encode(hasher.finalize());

    let row = sqlx::query_as::<_, (Uuid, Uuid, Vec<String>, i32, i32)>(
        r#"
        SELECT id, user_id, scopes, rate_limit_rps, order_limit_rps
        FROM api_keys
        WHERE key_hash = $1
          AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > NOW())
        "#,
    )
    .bind(&key_hash)
    .fetch_optional(pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or((StatusCode::UNAUTHORIZED, "invalid or expired X-Api-Key".to_string()))?;

    let scopes = row.2.iter().filter_map(|s| ApiScope::parse(s)).collect();
    let _ = sqlx::query("UPDATE api_keys SET last_used_at = NOW() WHERE id = $1")
        .bind(row.0)
        .execute(pool)
        .await;

    Ok(Some(AuthenticatedApiKey {
        key_id: row.0,
        user_id: row.1,
        scopes,
        rate_limit_rps: row.3.max(1) as u32,
        order_limit_rps: row.4.max(1) as u32,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_rbac_segment_isolation() {
        let key = AuthenticatedApiKey {
            key_id: Uuid::new_v4(),
            user_id: Uuid::new_v4(),
            scopes: vec![ApiScope::ReadMarket, ApiScope::TradeCrypto],
            rate_limit_rps: 10,
            order_limit_rps: 5,
        };

        assert!(key.require_trade_scope_for_segment("CRYPTO").is_ok());
        let fno_err = key.require_trade_scope_for_segment("FNO_IN").unwrap_err();
        assert_eq!(fno_err.0, StatusCode::FORBIDDEN);
        assert!(fno_err.1.contains("INSUFFICIENT_SCOPE"));
    }
}
