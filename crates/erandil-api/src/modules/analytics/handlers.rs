use crate::middleware::auth::{authorize_account_access, resolve_scoped_account_id};
use crate::modules::orders::AccountFilter;
use crate::state::AppState;
use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
};
use erandil_analytics::{
    ClosedTrade, EquityPoint, PerformanceSummary, PortfolioGreeksExposure, build_equity_curve,
    compute_performance_summary, compute_portfolio_exposure, pair_fifo_trades,
};
use erandil_domain::MarketTick;
use erandil_storage::{
    get_account, list_fills_chronological, list_ledger_chronological, list_positions,
    list_positions_with_instruments,
};
use rust_decimal::prelude::ToPrimitive;
use std::collections::HashMap;
use uuid::Uuid;

async fn resolve_required_account_id(
    state: &AppState,
    headers: &HeaderMap,
    requested: Option<Uuid>,
) -> Result<Uuid, (StatusCode, String)> {
    let scoped = resolve_scoped_account_id(state, headers, requested).await?;
    let aid = scoped.ok_or((
        StatusCode::BAD_REQUEST,
        "account_id query parameter or Bearer token required".to_string(),
    ))?;
    authorize_account_access(state, headers, aid).await?;
    Ok(aid)
}

fn live_quotes_map(state: &AppState, mode: &str) -> HashMap<u32, MarketTick> {
    let eng = if mode == "REPLAY_SANDBOX" {
        &state.replay_engine
    } else {
        &state.engine
    };
    eng.all_quotes()
        .into_iter()
        .map(|q| (q.symbol_id.0, q))
        .collect()
}

pub async fn get_analytics_summary(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<AccountFilter>,
) -> Result<Json<PerformanceSummary>, (StatusCode, String)> {
    let aid = resolve_required_account_id(&state, &headers, q.account_id).await?;
    let account = get_account(&state.pool, aid)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "account not found".to_string()))?;

    let positions = list_positions(&state.pool, Some(aid))
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let fills = list_fills_chronological(&state.pool, aid)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let ledger = list_ledger_chronological(&state.pool, aid)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let closed_trades = pair_fifo_trades(&fills);
    let curve = build_equity_curve(account.initial_capital, &ledger);
    let quotes = live_quotes_map(&state, &account.mode);
    Ok(Json(compute_performance_summary(
        &account,
        &positions,
        &quotes,
        &closed_trades,
        &curve,
    )))
}

pub async fn get_analytics_equity_curve(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<AccountFilter>,
) -> Result<Json<Vec<EquityPoint>>, (StatusCode, String)> {
    let aid = resolve_required_account_id(&state, &headers, q.account_id).await?;
    let account = get_account(&state.pool, aid)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "account not found".to_string()))?;
    let ledger = list_ledger_chronological(&state.pool, aid)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(build_equity_curve(account.initial_capital, &ledger)))
}

pub async fn get_analytics_trades(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<AccountFilter>,
) -> Result<Json<Vec<ClosedTrade>>, (StatusCode, String)> {
    let aid = resolve_required_account_id(&state, &headers, q.account_id).await?;
    let fills = list_fills_chronological(&state.pool, aid)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(pair_fifo_trades(&fills)))
}

pub async fn get_analytics_exposure(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<AccountFilter>,
) -> Result<Json<PortfolioGreeksExposure>, (StatusCode, String)> {
    let aid = resolve_required_account_id(&state, &headers, q.account_id).await?;
    let account = get_account(&state.pool, aid)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "account not found".to_string()))?;
    let pos_insts = list_positions_with_instruments(&state.pool, aid)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let quotes = live_quotes_map(&state, &account.mode);
    let nifty_spot = state
        .interner
        .get_id("NSE:NIFTY50")
        .and_then(|id| quotes.get(&id.0))
        .and_then(|t| t.ltp.to_f64());

    Ok(Json(compute_portfolio_exposure(
        &pos_insts,
        &quotes,
        nifty_spot,
    )))
}
