use axum::http::{HeaderMap, StatusCode};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::middleware::auth::resolve_scoped_account_id;
use crate::state::AppState;

pub(crate) async fn require_user(state: &AppState, headers: &HeaderMap) -> Result<Uuid, (StatusCode, String)> {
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

pub(crate) fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

// ============================================================================
// 1. LIVE STRATEGY DEPLOYMENTS & KILL SWITCH
// ============================================================================

