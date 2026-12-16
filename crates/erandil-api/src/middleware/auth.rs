use crate::state::AppState;
use axum::http::{HeaderMap, StatusCode};
use erandil_domain::TradingAccount;
use erandil_storage::{get_account, list_accounts_for_user, verify_jwt};
use uuid::Uuid;

pub fn extract_bearer_user_id(
    headers: &HeaderMap,
    jwt_secret: &str,
) -> Result<Uuid, (StatusCode, String)> {
    let token = headers
        .get("Authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .ok_or((StatusCode::UNAUTHORIZED, "missing Bearer token".to_string()))?;
    let claims =
        verify_jwt(token, jwt_secret).map_err(|e| (StatusCode::UNAUTHORIZED, e.to_string()))?;
    Ok(claims.sub)
}

pub fn optional_bearer_user_id(
    headers: &HeaderMap,
    state: &AppState,
) -> Result<Option<Uuid>, (StatusCode, String)> {
    let Some(auth) = headers.get("Authorization").and_then(|v| v.to_str().ok()) else {
        if state.config.require_auth {
            return Err((StatusCode::UNAUTHORIZED, "missing Bearer token".to_string()));
        }
        return Ok(None);
    };
    let token = auth.strip_prefix("Bearer ").ok_or((
        StatusCode::UNAUTHORIZED,
        "invalid Authorization header".to_string(),
    ))?;
    let claims = verify_jwt(token, &state.config.jwt_secret)
        .map_err(|e| (StatusCode::UNAUTHORIZED, e.to_string()))?;
    Ok(Some(claims.sub))
}

pub async fn authorize_account_access(
    state: &AppState,
    headers: &HeaderMap,
    account_id: Uuid,
) -> Result<TradingAccount, (StatusCode, String)> {
    let caller_user = optional_bearer_user_id(headers, state)?;
    let account = get_account(&state.pool, account_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "account not found".to_string()))?;
    if let Some(uid) = caller_user
        && account.user_id != uid
    {
        return Err((
            StatusCode::FORBIDDEN,
            "account does not belong to authenticated user".to_string(),
        ));
    }
    Ok(account)
}

pub async fn resolve_scoped_account_id(
    state: &AppState,
    headers: &HeaderMap,
    requested_account_id: Option<Uuid>,
) -> Result<Option<Uuid>, (StatusCode, String)> {
    let caller_user = optional_bearer_user_id(headers, state)?;
    match (requested_account_id, caller_user) {
        (Some(aid), Some(uid)) => {
            let account = get_account(&state.pool, aid)
                .await
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
                .ok_or((StatusCode::NOT_FOUND, "account not found".to_string()))?;
            if account.user_id != uid {
                return Err((
                    StatusCode::FORBIDDEN,
                    "account does not belong to authenticated user".to_string(),
                ));
            }
            Ok(Some(aid))
        }
        (Some(aid), None) => Ok(Some(aid)),
        (None, Some(uid)) => {
            let accounts = list_accounts_for_user(&state.pool, uid)
                .await
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            Ok(accounts.first().map(|a| a.id))
        }
        (None, None) => Ok(None),
    }
}
