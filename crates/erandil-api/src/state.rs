use axum::http::{HeaderMap, StatusCode};
use dashmap::DashMap;
use erandil_domain::{SymbolId, SymbolInterner, TradingAccount};
use erandil_engine::MatchingEngine;
use erandil_feed::{DynamicFeedCmd, replay::ReplayController};
use erandil_storage::{get_account, list_accounts_for_user, verify_jwt};
use metrics_exporter_prometheus::PrometheusHandle;
use rust_decimal::Decimal;
use sqlx::PgPool;
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::{RwLock, broadcast};
use uuid::Uuid;

pub struct RateBucket {
    pub tokens: f64,
    pub last_refill: Instant,
}

#[derive(Clone)]
pub struct AppState {
    pub metrics_handle: Arc<PrometheusHandle>,
    pub pool: PgPool,
    pub interner: Arc<SymbolInterner>,
    pub engine: Arc<MatchingEngine>,
    pub replay_engine: Arc<MatchingEngine>,
    pub tick_tx: broadcast::Sender<erandil_domain::MarketTick>,
    pub replay_tick_tx: broadcast::Sender<erandil_domain::MarketTick>,
    pub replay_sessions: Arc<DashMap<Uuid, Arc<ReplayController>>>,
    pub order_rate_limits: Arc<DashMap<Uuid, RateBucket>>,
    pub pending_brackets: Arc<DashMap<Uuid, (Option<Decimal>, Option<Decimal>)>>,
    pub feed_cmd_tx: broadcast::Sender<DynamicFeedCmd>,
    pub yahoo_watched: Arc<RwLock<Vec<(SymbolId, String)>>>,
    pub jwt_secret: String,
}

pub fn check_order_rate_limit(map: &DashMap<Uuid, RateBucket>, account_id: Uuid) -> bool {
    const CAPACITY: f64 = 30.0;
    const REFILL_PER_SEC: f64 = 20.0;
    let now = Instant::now();
    let mut entry = map.entry(account_id).or_insert(RateBucket {
        tokens: CAPACITY,
        last_refill: now,
    });
    let elapsed = now.duration_since(entry.last_refill).as_secs_f64();
    entry.tokens = (entry.tokens + elapsed * REFILL_PER_SEC).min(CAPACITY);
    entry.last_refill = now;
    if entry.tokens >= 1.0 {
        entry.tokens -= 1.0;
        true
    } else {
        false
    }
}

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
    jwt_secret: &str,
) -> Result<Option<Uuid>, (StatusCode, String)> {
    let Some(auth) = headers.get("Authorization").and_then(|v| v.to_str().ok()) else {
        if std::env::var("ERANDIL_REQUIRE_AUTH").as_deref() == Ok("true") {
            return Err((StatusCode::UNAUTHORIZED, "missing Bearer token".to_string()));
        }
        return Ok(None);
    };
    let token = auth.strip_prefix("Bearer ").ok_or((
        StatusCode::UNAUTHORIZED,
        "invalid Authorization header".to_string(),
    ))?;
    let claims =
        verify_jwt(token, jwt_secret).map_err(|e| (StatusCode::UNAUTHORIZED, e.to_string()))?;
    Ok(Some(claims.sub))
}

pub async fn authorize_account_access(
    state: &AppState,
    headers: &HeaderMap,
    account_id: Uuid,
) -> Result<TradingAccount, (StatusCode, String)> {
    let caller_user = optional_bearer_user_id(headers, &state.jwt_secret)?;
    let account = get_account(&state.pool, account_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "account not found".to_string()))?;
    if let Some(uid) = caller_user
        && account.user_id != uid {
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
    let caller_user = optional_bearer_user_id(headers, &state.jwt_secret)?;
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
