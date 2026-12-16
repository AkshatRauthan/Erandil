use crate::middleware::auth::{
    authorize_account_access, optional_bearer_user_id, resolve_scoped_account_id,
};
use crate::modules::orders::{AccountFilter, default_product};
use crate::state::AppState;
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use chrono::Utc;
use erandil_domain::{
    Fill, LedgerEntry, Order, OrderStatus, OrderType, PlaceOrderRequest, Position, ProductType,
    Side, SymbolId, TimeInForce, TradingAccount,
};
use erandil_engine::ExecutionOutcome;
use erandil_rms::pre_trade_check;
use erandil_storage::{
    cancel_order_db, get_instrument, get_position_qty, list_accounts, list_accounts_for_user,
    list_fills, list_ledger, list_positions, reserve_order_margin, reset_account, settle_fill,
};
use rust_decimal::Decimal;
use serde::Deserialize;
use uuid::Uuid;

#[derive(Deserialize)]
pub struct ExitPositionsBody {
    pub account_id: Uuid,
    pub symbol_id: Option<u32>,
}

#[derive(Deserialize)]
pub struct ReversePositionBody {
    pub account_id: Uuid,
    pub symbol_id: u32,
    #[serde(default = "default_product")]
    pub product_type: ProductType,
}

pub async fn get_accounts(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<TradingAccount>>, (StatusCode, String)> {
    match optional_bearer_user_id(&headers, &state)? {
        Some(uid) => list_accounts_for_user(&state.pool, uid).await,
        None => list_accounts(&state.pool).await,
    }
    .map(Json)
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

pub async fn reset_account_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(account_id): Path<Uuid>,
) -> Result<Json<TradingAccount>, (StatusCode, String)> {
    authorize_account_access(&state, &headers, account_id).await?;
    reset_account(&state.pool, account_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map(Json)
        .ok_or((StatusCode::NOT_FOUND, "account not found".to_string()))
}

pub async fn get_fills(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<AccountFilter>,
) -> Result<Json<Vec<Fill>>, (StatusCode, String)> {
    let scoped = resolve_scoped_account_id(&state, &headers, q.account_id).await?;
    if q.account_id.is_none()
        && scoped.is_none()
        && optional_bearer_user_id(&headers, &state)?.is_some()
    {
        return Ok(Json(vec![]));
    }
    list_fills(&state.pool, scoped)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

pub async fn get_positions(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<AccountFilter>,
) -> Result<Json<Vec<Position>>, (StatusCode, String)> {
    let scoped = resolve_scoped_account_id(&state, &headers, q.account_id).await?;
    if q.account_id.is_none()
        && scoped.is_none()
        && optional_bearer_user_id(&headers, &state)?.is_some()
    {
        return Ok(Json(vec![]));
    }
    list_positions(&state.pool, scoped)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

pub async fn get_ledger(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(account_id): Path<Uuid>,
) -> Result<Json<Vec<LedgerEntry>>, (StatusCode, String)> {
    authorize_account_access(&state, &headers, account_id).await?;
    list_ledger(&state.pool, account_id)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

pub async fn exit_positions(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ExitPositionsBody>,
) -> Result<Json<Vec<Order>>, (StatusCode, String)> {
    let account = authorize_account_access(&state, &headers, body.account_id).await?;
    let target_engine = if account.mode == "REPLAY_SANDBOX" {
        &state.replay_engine
    } else {
        &state.engine
    };

    let positions = list_positions(&state.pool, Some(body.account_id))
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut exit_orders = Vec::new();
    for pos in positions {
        if pos.net_qty == Decimal::ZERO {
            continue;
        }
        if let Some(filter_sid) = body.symbol_id
            && pos.symbol_id.0 != filter_sid {
                continue;
            }
        let side = if pos.net_qty > Decimal::ZERO {
            Side::Sell
        } else {
            Side::Buy
        };
        let qty = pos.net_qty.abs();
        let instrument = get_instrument(&state.pool, pos.symbol_id)
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            .ok_or((StatusCode::NOT_FOUND, "instrument not found".to_string()))?;

        let idempotency_key = Uuid::new_v4();
        let req = PlaceOrderRequest {
            account_id: body.account_id,
            symbol_id: pos.symbol_id,
            idempotency_key,
            side,
            order_type: OrderType::Market,
            product_type: pos.product_type,
            qty,
            limit_price: None,
            trigger_price: None,
            time_in_force: TimeInForce::Day,
            post_only: false,
            reduce_only: true,
            trail_offset: None,
            trail_is_percent: false,
            disclosed_qty: None,
            leverage: None,
        };

        let latest_tick = target_engine.latest_quote(pos.symbol_id);
        let reserved = pre_trade_check(
            &req,
            &instrument,
            latest_tick.as_ref(),
            account.available_cash,
            pos.net_qty,
            Utc::now(),
        )
        .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, e.to_string()))?;

        let now = Utc::now();
        let order = Order {
            id: Uuid::new_v4(),
            account_id: body.account_id,
            symbol_id: pos.symbol_id,
            idempotency_key,
            side,
            order_type: OrderType::Market,
            product_type: pos.product_type,
            qty,
            filled_qty: Decimal::ZERO,
            limit_price: None,
            trigger_price: None,
            avg_fill_price: None,
            time_in_force: TimeInForce::Day,
            post_only: false,
            reduce_only: true,
            trail_offset: None,
            trail_is_percent: false,
            high_water_mark: None,
            disclosed_qty: None,
            parent_order_id: None,
            oco_group_id: None,
            leg_role: Some("POSITION_EXIT".to_string()),
            leverage: None,
            status: OrderStatus::Open,
            reject_reason: None,
            created_at: now,
            updated_at: now,
        };

        reserve_order_margin(&state.pool, &order, reserved)
            .await
            .map_err(|e| (StatusCode::CONFLICT, e.to_string()))?;

        let outcome = target_engine
            .submit_order(order.clone())
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;

        match outcome {
            ExecutionOutcome::Filled { order: filled, fill }
            | ExecutionOutcome::PartiallyFilled { order: filled, fill } => {
                settle_fill(&state.pool, &filled, &fill)
                    .await
                    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
                metrics::counter!("erandil_fills_executed_total").increment(1);
                exit_orders.push(filled);
            }
            ExecutionOutcome::Opened { order: opened } => exit_orders.push(opened),
            ExecutionOutcome::Rejected { reason, .. } => {
                let _ = cancel_order_db(&state.pool, order.id).await;
                return Err((StatusCode::UNPROCESSABLE_ENTITY, reason));
            }
        }
    }

    Ok(Json(exit_orders))
}

pub async fn reverse_position(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ReversePositionBody>,
) -> Result<Json<Order>, (StatusCode, String)> {
    let account = authorize_account_access(&state, &headers, body.account_id).await?;
    let symbol_id = SymbolId(body.symbol_id);
    let pos_qty = get_position_qty(&state.pool, body.account_id, symbol_id, body.product_type)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    if pos_qty == Decimal::ZERO {
        return Err((
            StatusCode::CONFLICT,
            "no open position to reverse for symbol".to_string(),
        ));
    }

    let side = if pos_qty > Decimal::ZERO {
        Side::Sell
    } else {
        Side::Buy
    };
    let reverse_qty = pos_qty.abs() * Decimal::from(2);
    let instrument = get_instrument(&state.pool, symbol_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "instrument not found".to_string()))?;

    let target_engine = if account.mode == "REPLAY_SANDBOX" {
        &state.replay_engine
    } else {
        &state.engine
    };
    target_engine.register_instrument(symbol_id, instrument.exchange, instrument.asset_class);
    let latest_tick = target_engine.latest_quote(symbol_id);
    let idempotency_key = Uuid::new_v4();
    let req = PlaceOrderRequest {
        account_id: body.account_id,
        symbol_id,
        idempotency_key,
        side,
        order_type: OrderType::Market,
        product_type: body.product_type,
        qty: reverse_qty,
        limit_price: None,
        trigger_price: None,
        time_in_force: TimeInForce::Day,
        post_only: false,
        reduce_only: false,
        trail_offset: None,
        trail_is_percent: false,
        disclosed_qty: None,
        leverage: None,
    };

    let reserved = pre_trade_check(
        &req,
        &instrument,
        latest_tick.as_ref(),
        account.available_cash,
        pos_qty,
        Utc::now(),
    )
    .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, e.to_string()))?;

    let now = Utc::now();
    let order = Order {
        id: Uuid::new_v4(),
        account_id: body.account_id,
        symbol_id,
        idempotency_key,
        side,
        order_type: OrderType::Market,
        product_type: body.product_type,
        qty: reverse_qty,
        filled_qty: Decimal::ZERO,
        limit_price: None,
        trigger_price: None,
        avg_fill_price: None,
        time_in_force: TimeInForce::Day,
        post_only: false,
        reduce_only: false,
        trail_offset: None,
        trail_is_percent: false,
        high_water_mark: None,
        disclosed_qty: None,
        parent_order_id: None,
        oco_group_id: None,
        leg_role: Some("POSITION_REVERSE".to_string()),
        leverage: None,
        status: OrderStatus::Open,
        reject_reason: None,
        created_at: now,
        updated_at: now,
    };

    reserve_order_margin(&state.pool, &order, reserved)
        .await
        .map_err(|e| (StatusCode::CONFLICT, e.to_string()))?;

    match target_engine
        .submit_order(order.clone())
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?
    {
        ExecutionOutcome::Filled { order: filled, fill }
        | ExecutionOutcome::PartiallyFilled { order: filled, fill } => {
            settle_fill(&state.pool, &filled, &fill)
                .await
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            metrics::counter!("erandil_fills_executed_total").increment(1);
            Ok(Json(filled))
        }
        ExecutionOutcome::Opened { order: opened } => Ok(Json(opened)),
        ExecutionOutcome::Rejected { reason, .. } => {
            let _ = cancel_order_db(&state.pool, order.id).await;
            Err((StatusCode::UNPROCESSABLE_ENTITY, reason))
        }
    }
}
