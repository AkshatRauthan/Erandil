use super::dto::{AccountFilter, CreateGttBody};
use crate::middleware::auth::{
    authorize_account_access, optional_bearer_user_id, resolve_scoped_account_id,
};
use crate::state::AppState;
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use chrono::Utc;
use erandil_domain::{GttRule, OrderType, SymbolId};
use erandil_storage::{cancel_gtt_rule, create_gtt_rule, get_gtt_rule, list_gtt_rules};
use uuid::Uuid;

pub async fn create_gtt_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreateGttBody>,
) -> Result<(StatusCode, Json<GttRule>), (StatusCode, String)> {
    authorize_account_access(&state, &headers, body.account_id).await?;
    let dir = body.trigger_direction.to_uppercase();
    if dir != "ABOVE" && dir != "BELOW" {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            "trigger_direction must be ABOVE or BELOW".to_string(),
        ));
    }
    if !matches!(body.order_type, OrderType::Market | OrderType::Limit) {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            "GTT order_type must be MARKET or LIMIT".to_string(),
        ));
    }
    if body.order_type == OrderType::Limit && body.limit_price.is_none() {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            "GTT LIMIT order requires limit_price".to_string(),
        ));
    }
    let expires_at = Utc::now() + chrono::TimeDelta::days(body.expires_in_days.clamp(1, 365));
    let rule = create_gtt_rule(
        &state.pool,
        body.account_id,
        SymbolId(body.symbol_id),
        body.side,
        body.order_type,
        body.product_type,
        body.qty,
        body.trigger_price,
        body.limit_price,
        &dir,
        expires_at,
    )
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok((StatusCode::CREATED, Json(rule)))
}

pub async fn list_gtt_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<AccountFilter>,
) -> Result<Json<Vec<GttRule>>, (StatusCode, String)> {
    let scoped = resolve_scoped_account_id(&state, &headers, q.account_id).await?;
    if q.account_id.is_none()
        && scoped.is_none()
        && optional_bearer_user_id(&headers, &state)?.is_some()
    {
        return Ok(Json(vec![]));
    }
    list_gtt_rules(&state.pool, scoped)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

pub async fn cancel_gtt_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<GttRule>, (StatusCode, String)> {
    let existing = get_gtt_rule(&state.pool, id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "GTT rule not found".to_string()))?;
    authorize_account_access(&state, &headers, existing.account_id).await?;

    cancel_gtt_rule(&state.pool, id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map(Json)
        .ok_or((StatusCode::CONFLICT, "GTT rule is not active".to_string()))
}
