use crate::daemons::lifecycle::square_off_single_position;
use crate::state::{
    AppState, authorize_account_access, check_order_rate_limit, optional_bearer_user_id,
    resolve_scoped_account_id,
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use chrono::Utc;
use erandil_domain::{
    GttRule, ModifyOrderRequest, Order, OrderStatus, OrderType, PlaceOrderRequest, Position,
    ProductType, Side, SymbolId, TimeInForce,
};
use erandil_engine::{ExecutionOutcome, MatchingEngine};
use erandil_rms::{RmsError, pre_trade_check, pre_trade_check_with_hedges};
use erandil_storage::{
    cancel_all_orders_db, cancel_gtt_rule, cancel_order_db, create_gtt_rule,
    find_order_by_idempotency, get_account, get_gtt_rule, get_instrument, get_order,
    get_position_qty, list_gtt_rules, list_orders, list_positions_with_instruments,
    modify_order_db, reserve_order_margin, settle_fill,
};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use uuid::Uuid;

#[derive(Deserialize)]
pub struct AccountFilter {
    pub account_id: Option<Uuid>,
    pub symbol_id: Option<u32>,
}

#[derive(Deserialize)]
pub struct CreateOrderBody {
    pub account_id: Uuid,
    pub symbol_id: u32,
    pub idempotency_key: Option<Uuid>,
    pub side: Side,
    pub order_type: OrderType,
    #[serde(default = "default_product")]
    pub product_type: ProductType,
    pub qty: Decimal,
    pub limit_price: Option<Decimal>,
    pub trigger_price: Option<Decimal>,
    #[serde(default)]
    pub time_in_force: TimeInForce,
    #[serde(default)]
    pub post_only: bool,
    #[serde(default)]
    pub reduce_only: bool,
    #[serde(default)]
    pub trail_offset: Option<Decimal>,
    #[serde(default)]
    pub trail_is_percent: bool,
    #[serde(default)]
    pub disclosed_qty: Option<Decimal>,
    #[serde(default)]
    pub bracket_target_price: Option<Decimal>,
    #[serde(default)]
    pub bracket_sl_price: Option<Decimal>,
}

#[derive(Deserialize)]
pub struct CreateGttBody {
    pub account_id: Uuid,
    pub symbol_id: u32,
    pub side: Side,
    pub order_type: OrderType,
    #[serde(default = "default_product")]
    pub product_type: ProductType,
    pub qty: Decimal,
    pub trigger_price: Decimal,
    pub limit_price: Option<Decimal>,
    pub trigger_direction: String,
    #[serde(default = "default_gtt_days")]
    pub expires_in_days: i64,
}

#[derive(Deserialize, Clone)]
pub struct BasketLegBody {
    pub symbol_id: u32,
    pub side: Side,
    pub order_type: OrderType,
    #[serde(default = "default_product")]
    pub product_type: ProductType,
    pub qty: Decimal,
    pub limit_price: Option<Decimal>,
    pub trigger_price: Option<Decimal>,
}

#[derive(Deserialize)]
pub struct BasketOrderBody {
    pub account_id: Uuid,
    pub legs: Vec<BasketLegBody>,
}

#[derive(Serialize)]
pub struct BasketOrderResponse {
    pub account_id: Uuid,
    pub executed_legs: Vec<Order>,
    pub hedge_margin_relief_applied: bool,
}

fn default_gtt_days() -> i64 {
    365
}

pub fn default_product() -> ProductType {
    ProductType::Spot
}

pub async fn place_order(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreateOrderBody>,
) -> Result<(StatusCode, Json<Order>), (StatusCode, String)> {
    let caller_user = optional_bearer_user_id(&headers, &state.jwt_secret)?;
    if !check_order_rate_limit(&state.order_rate_limits, body.account_id) {
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            "order rate limit exceeded (max 20/s)".to_string(),
        ));
    }
    let idempotency_key = body
        .idempotency_key
        .or_else(|| {
            headers
                .get("Idempotency-Key")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| Uuid::parse_str(s).ok())
        })
        .unwrap_or_else(Uuid::new_v4);

    if let Some(existing) = find_order_by_idempotency(&state.pool, idempotency_key)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    {
        return Ok((StatusCode::OK, Json(existing)));
    }

    let symbol_id = SymbolId(body.symbol_id);
    let instrument = get_instrument(&state.pool, symbol_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "instrument not found".to_string()))?;

    let account = get_account(&state.pool, body.account_id)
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

    let pos_qty = get_position_qty(&state.pool, body.account_id, symbol_id, body.product_type)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let req = PlaceOrderRequest {
        account_id: body.account_id,
        symbol_id,
        idempotency_key,
        side: body.side,
        order_type: body.order_type,
        product_type: body.product_type,
        qty: body.qty,
        limit_price: body.limit_price,
        trigger_price: body.trigger_price,
        time_in_force: body.time_in_force,
        post_only: body.post_only,
        reduce_only: body.reduce_only,
        trail_offset: body.trail_offset,
        trail_is_percent: body.trail_is_percent,
        disclosed_qty: body.disclosed_qty,
    };

    let target_engine = if account.mode == "REPLAY_SANDBOX" {
        &state.replay_engine
    } else {
        &state.engine
    };
    target_engine.register_instrument(symbol_id, instrument.exchange, instrument.asset_class);
    let latest_tick = target_engine.latest_quote(symbol_id);
    let open_positions = list_positions_with_instruments(&state.pool, body.account_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let (reserved_margin, _) = pre_trade_check_with_hedges(
        &req,
        &instrument,
        latest_tick.as_ref(),
        account.available_cash,
        pos_qty,
        &open_positions,
        Utc::now(),
    )
    .map_err(|e| match e {
        RmsError::StaleFeed { .. } => (StatusCode::SERVICE_UNAVAILABLE, e.to_string()),
        _ => (StatusCode::UNPROCESSABLE_ENTITY, e.to_string()),
    })?;

    if let Some(slice_size) = body.disclosed_qty
        && slice_size < body.qty
            && body.bracket_target_price.is_none()
            && body.bracket_sl_price.is_none()
        {
            let mut remaining = body.qty;
            let mut last_order: Option<Order> = None;
            let mut slice_idx = 0usize;
            while remaining > Decimal::ZERO {
                let this_qty = remaining.min(slice_size);
                remaining -= this_qty;
                slice_idx += 1;
                let now = Utc::now();
                let slice_idemp = if slice_idx == 1 {
                    idempotency_key
                } else {
                    Uuid::new_v4()
                };
                let slice_req = PlaceOrderRequest {
                    qty: this_qty,
                    idempotency_key: slice_idemp,
                    disclosed_qty: None,
                    ..req.clone()
                };
                let slice_account = get_account(&state.pool, body.account_id)
                    .await
                    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
                    .ok_or((StatusCode::NOT_FOUND, "account not found".to_string()))?;
                let slice_pos =
                    get_position_qty(&state.pool, body.account_id, symbol_id, body.product_type)
                        .await
                        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
                let slice_margin = pre_trade_check(
                    &slice_req,
                    &instrument,
                    target_engine.latest_quote(symbol_id).as_ref(),
                    slice_account.available_cash,
                    slice_pos,
                    now,
                )
                .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, e.to_string()))?;

                let slice_order = Order {
                    id: Uuid::new_v4(),
                    account_id: body.account_id,
                    symbol_id,
                    idempotency_key: slice_idemp,
                    side: body.side,
                    order_type: body.order_type,
                    product_type: body.product_type,
                    qty: this_qty,
                    filled_qty: Decimal::ZERO,
                    limit_price: body.limit_price,
                    trigger_price: body.trigger_price,
                    avg_fill_price: None,
                    time_in_force: body.time_in_force,
                    post_only: body.post_only,
                    reduce_only: body.reduce_only,
                    trail_offset: body.trail_offset,
                    trail_is_percent: body.trail_is_percent,
                    high_water_mark: None,
                    disclosed_qty: Some(slice_size),
                    parent_order_id: last_order.as_ref().map(|o| o.id),
                    oco_group_id: None,
                    leg_role: Some(format!("ICEBERG_SLICE_{slice_idx}")),
                    status: OrderStatus::Open,
                    reject_reason: None,
                    created_at: now,
                    updated_at: now,
                };
                reserve_order_margin(&state.pool, &slice_order, slice_margin)
                    .await
                    .map_err(|e| (StatusCode::CONFLICT, e.to_string()))?;
                metrics::counter!("erandil_orders_placed_total").increment(1);
                match target_engine
                    .submit_order(slice_order.clone())
                    .await
                    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?
                {
                    ExecutionOutcome::Filled { order: filled, fill }
                    | ExecutionOutcome::PartiallyFilled { order: filled, fill } => {
                        settle_fill(&state.pool, &filled, &fill)
                            .await
                            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
                        metrics::counter!("erandil_fills_executed_total").increment(1);
                        last_order = Some(filled);
                    }
                    ExecutionOutcome::Opened { order: opened } => {
                        last_order = Some(opened);
                    }
                    ExecutionOutcome::Rejected { reason, .. } => {
                        let _ = cancel_order_db(&state.pool, slice_order.id).await;
                        return Err((StatusCode::UNPROCESSABLE_ENTITY, reason));
                    }
                }
            }
            if let Some(ord) = last_order {
                return Ok((StatusCode::CREATED, Json(ord)));
            }
        }

    let now = Utc::now();
    let order = Order {
        id: Uuid::new_v4(),
        account_id: body.account_id,
        symbol_id,
        idempotency_key,
        side: body.side,
        order_type: body.order_type,
        product_type: body.product_type,
        qty: body.qty,
        filled_qty: Decimal::ZERO,
        limit_price: body.limit_price,
        trigger_price: body.trigger_price,
        avg_fill_price: None,
        time_in_force: body.time_in_force,
        post_only: body.post_only,
        reduce_only: body.reduce_only,
        trail_offset: body.trail_offset,
        trail_is_percent: body.trail_is_percent,
        high_water_mark: None,
        disclosed_qty: body.disclosed_qty,
        parent_order_id: None,
        oco_group_id: None,
        leg_role: if body.bracket_target_price.is_some() && body.bracket_sl_price.is_some() {
            Some("BRACKET_ENTRY".to_string())
        } else if body.bracket_sl_price.is_some() {
            Some("COVER_ENTRY".to_string())
        } else {
            None
        },
        status: OrderStatus::Open,
        reject_reason: None,
        created_at: now,
        updated_at: now,
    };

    if body.bracket_target_price.is_some() || body.bracket_sl_price.is_some() {
        state
            .pending_brackets
            .insert(order.id, (body.bracket_target_price, body.bracket_sl_price));
    }

    reserve_order_margin(&state.pool, &order, reserved_margin)
        .await
        .map_err(|e| (StatusCode::CONFLICT, e.to_string()))?;

    metrics::counter!("erandil_orders_placed_total").increment(1);

    let outcome = target_engine
        .submit_order(order.clone())
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;

    match outcome {
        ExecutionOutcome::Filled { order: filled, fill } => {
            settle_fill(&state.pool, &filled, &fill)
                .await
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            metrics::counter!("erandil_fills_executed_total").increment(1);
            if let Some((_, (tgt, sl))) = state.pending_brackets.remove(&filled.id) {
                let _ =
                    spawn_bracket_or_cover_legs(&state.pool, target_engine, &filled, tgt, sl).await;
            }
            Ok((StatusCode::CREATED, Json(filled)))
        }
        ExecutionOutcome::PartiallyFilled {
            order: partial,
            fill,
        } => {
            settle_fill(&state.pool, &partial, &fill)
                .await
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            metrics::counter!("erandil_fills_executed_total").increment(1);
            Ok((StatusCode::CREATED, Json(partial)))
        }
        ExecutionOutcome::Opened { order: opened } => Ok((StatusCode::CREATED, Json(opened))),
        ExecutionOutcome::Rejected { reason, .. } => {
            state.pending_brackets.remove(&order.id);
            let _ = cancel_order_db(&state.pool, order.id).await;
            Err((StatusCode::UNPROCESSABLE_ENTITY, reason))
        }
    }
}

pub async fn cancel_order(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(order_id): Path<Uuid>,
) -> Result<Json<Order>, (StatusCode, String)> {
    let existing = get_order(&state.pool, order_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((
            StatusCode::NOT_FOUND,
            "open order not found or already filled".to_string(),
        ))?;
    authorize_account_access(&state, &headers, existing.account_id).await?;

    let cancelled_db = cancel_order_db(&state.pool, order_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((
            StatusCode::NOT_FOUND,
            "open order not found or already filled".to_string(),
        ))?;

    let _ = state
        .engine
        .cancel_order(cancelled_db.symbol_id, order_id)
        .await;
    Ok(Json(cancelled_db))
}

pub async fn modify_order(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(order_id): Path<Uuid>,
    Json(body): Json<ModifyOrderRequest>,
) -> Result<Json<Order>, (StatusCode, String)> {
    let existing = get_order(&state.pool, order_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "order not found".to_string()))?;

    let account = authorize_account_access(&state, &headers, existing.account_id).await?;
    if !matches!(existing.status, OrderStatus::Open | OrderStatus::PartiallyFilled) {
        return Err((
            StatusCode::CONFLICT,
            format!("cannot modify order in status {:?}", existing.status),
        ));
    }

    let new_qty = body.qty.unwrap_or(existing.qty);
    if new_qty <= existing.filled_qty {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            "modified qty must exceed filled_qty".to_string(),
        ));
    }
    let new_limit = body.limit_price.or(existing.limit_price);
    let new_trigger = body.trigger_price.or(existing.trigger_price);

    let instrument = get_instrument(&state.pool, existing.symbol_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "instrument not found".to_string()))?;

    let pos_qty = get_position_qty(
        &state.pool,
        existing.account_id,
        existing.symbol_id,
        existing.product_type,
    )
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let target_engine = if account.mode == "REPLAY_SANDBOX" {
        &state.replay_engine
    } else {
        &state.engine
    };
    let latest_tick = target_engine.latest_quote(existing.symbol_id);

    let remaining_qty = new_qty - existing.filled_qty;
    let check_req = PlaceOrderRequest {
        account_id: existing.account_id,
        symbol_id: existing.symbol_id,
        idempotency_key: existing.idempotency_key,
        side: existing.side,
        order_type: existing.order_type,
        product_type: existing.product_type,
        qty: remaining_qty,
        limit_price: new_limit,
        trigger_price: new_trigger,
        time_in_force: existing.time_in_force,
        post_only: existing.post_only,
        reduce_only: existing.reduce_only,
        trail_offset: existing.trail_offset,
        trail_is_percent: existing.trail_is_percent,
        disclosed_qty: existing.disclosed_qty,
    };

    let new_reserved = pre_trade_check(
        &check_req,
        &instrument,
        latest_tick.as_ref(),
        account.available_cash + account.blocked_margin,
        pos_qty,
        Utc::now(),
    )
    .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, e.to_string()))?;

    let (updated_db, old_reserved) = modify_order_db(
        &state.pool,
        order_id,
        new_qty,
        new_limit,
        new_trigger,
        new_reserved,
    )
    .await
    .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, e.to_string()))?;

    let outcome = target_engine
        .modify_order(
            existing.symbol_id,
            order_id,
            Some(new_qty),
            new_limit,
            new_trigger,
        )
        .await;

    match outcome {
        Some(ExecutionOutcome::Filled { order: filled, fill })
        | Some(ExecutionOutcome::PartiallyFilled { order: filled, fill }) => {
            settle_fill(&state.pool, &filled, &fill)
                .await
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            metrics::counter!("erandil_fills_executed_total").increment(1);
            Ok(Json(filled))
        }
        Some(ExecutionOutcome::Rejected { reason, .. }) => {
            let _ = modify_order_db(
                &state.pool,
                order_id,
                existing.qty,
                existing.limit_price,
                existing.trigger_price,
                old_reserved,
            )
            .await;
            Err((StatusCode::UNPROCESSABLE_ENTITY, reason))
        }
        _ => Ok(Json(updated_db)),
    }
}

pub async fn cancel_all_orders(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<AccountFilter>,
) -> Result<Json<Vec<Order>>, (StatusCode, String)> {
    let scoped = resolve_scoped_account_id(&state, &headers, q.account_id).await?;
    let account_id = scoped.ok_or((
        StatusCode::BAD_REQUEST,
        "account_id query parameter or Bearer token required".to_string(),
    ))?;

    let account = authorize_account_access(&state, &headers, account_id).await?;
    let target_engine = if account.mode == "REPLAY_SANDBOX" {
        &state.replay_engine
    } else {
        &state.engine
    };

    let cancelled = cancel_all_orders_db(&state.pool, account_id, q.symbol_id.map(|s| s as i32))
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    for ord in &cancelled {
        let _ = target_engine.cancel_order(ord.symbol_id, ord.id).await;
    }

    Ok(Json(cancelled))
}

pub async fn get_orders(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<AccountFilter>,
) -> Result<Json<Vec<Order>>, (StatusCode, String)> {
    let scoped = resolve_scoped_account_id(&state, &headers, q.account_id).await?;
    if q.account_id.is_none()
        && scoped.is_none()
        && optional_bearer_user_id(&headers, &state.jwt_secret)?.is_some()
    {
        return Ok(Json(vec![]));
    }
    list_orders(&state.pool, scoped)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

pub async fn execute_basket_order(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<BasketOrderBody>,
) -> Result<(StatusCode, Json<BasketOrderResponse>), (StatusCode, String)> {
    let account = authorize_account_access(&state, &headers, body.account_id).await?;
    if body.legs.is_empty() || body.legs.len() > 20 {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            "basket must contain between 1 and 20 legs".to_string(),
        ));
    }

    let mut legs = body.legs.clone();
    legs.sort_by_key(|l| match l.side {
        Side::Buy => 0u8,
        Side::Sell => 1u8,
    });

    let target_engine = if account.mode == "REPLAY_SANDBOX" {
        &state.replay_engine
    } else {
        &state.engine
    };

    // Pre-flight validation pass across ALL legs before submitting any leg
    let mut sim_cash = account.available_cash;
    let mut sim_positions = list_positions_with_instruments(&state.pool, body.account_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    for leg in &legs {
        let symbol_id = SymbolId(leg.symbol_id);
        let instrument = get_instrument(&state.pool, symbol_id)
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            .ok_or((
                StatusCode::NOT_FOUND,
                format!("instrument {} not found", leg.symbol_id),
            ))?;
        target_engine.register_instrument(symbol_id, instrument.exchange, instrument.asset_class);
        let tick = target_engine.latest_quote(symbol_id);
        let pos_qty = sim_positions
            .iter()
            .find(|(p, _)| p.symbol_id == symbol_id && p.product_type == leg.product_type)
            .map(|(p, _)| p.net_qty)
            .unwrap_or(Decimal::ZERO);
        let pre_req = PlaceOrderRequest {
            account_id: body.account_id,
            symbol_id,
            idempotency_key: Uuid::new_v4(),
            side: leg.side,
            order_type: leg.order_type,
            product_type: leg.product_type,
            qty: leg.qty,
            limit_price: leg.limit_price,
            trigger_price: leg.trigger_price,
            time_in_force: TimeInForce::Day,
            post_only: false,
            reduce_only: false,
            trail_offset: None,
            trail_is_percent: false,
            disclosed_qty: None,
        };
        let (est_margin, _) = pre_trade_check_with_hedges(
            &pre_req,
            &instrument,
            tick.as_ref(),
            sim_cash,
            pos_qty,
            &sim_positions,
            Utc::now(),
        )
        .map_err(|e| {
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                format!("basket pre-flight failed: {e}"),
            )
        })?;
        sim_cash -= est_margin;
        let signed_qty = match leg.side {
            Side::Buy => leg.qty,
            Side::Sell => -leg.qty,
        };
        if let Some((existing_pos, _)) = sim_positions
            .iter_mut()
            .find(|(p, _)| p.symbol_id == symbol_id && p.product_type == leg.product_type)
        {
            existing_pos.net_qty += signed_qty;
        } else {
            sim_positions.push((
                Position {
                    account_id: body.account_id,
                    symbol_id,
                    product_type: leg.product_type,
                    net_qty: signed_qty,
                    avg_entry_price: tick.as_ref().map(|t| t.ltp).unwrap_or(Decimal::ZERO),
                    realized_pnl: Decimal::ZERO,
                    blocked_margin: Decimal::ZERO,
                    updated_at: Utc::now(),
                },
                instrument,
            ));
        }
    }

    let mut executed_legs = Vec::with_capacity(legs.len());
    let mut hedge_margin_relief_applied = false;

    for (idx, leg) in legs.into_iter().enumerate() {
        let symbol_id = SymbolId(leg.symbol_id);
        let instrument = get_instrument(&state.pool, symbol_id)
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            .ok_or((
                StatusCode::NOT_FOUND,
                format!("instrument {} not found", leg.symbol_id),
            ))?;
        target_engine.register_instrument(symbol_id, instrument.exchange, instrument.asset_class);

        let cur_account = get_account(&state.pool, body.account_id)
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            .ok_or((StatusCode::NOT_FOUND, "account not found".to_string()))?;
        let pos_qty = get_position_qty(&state.pool, body.account_id, symbol_id, leg.product_type)
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        let open_positions = list_positions_with_instruments(&state.pool, body.account_id)
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

        let idempotency_key = Uuid::new_v4();
        let req = PlaceOrderRequest {
            account_id: body.account_id,
            symbol_id,
            idempotency_key,
            side: leg.side,
            order_type: leg.order_type,
            product_type: leg.product_type,
            qty: leg.qty,
            limit_price: leg.limit_price,
            trigger_price: leg.trigger_price,
            time_in_force: TimeInForce::Day,
            post_only: false,
            reduce_only: false,
            trail_offset: None,
            trail_is_percent: false,
            disclosed_qty: None,
        };

        let latest_tick = target_engine.latest_quote(symbol_id);
        let (reserved, hedged) = pre_trade_check_with_hedges(
            &req,
            &instrument,
            latest_tick.as_ref(),
            cur_account.available_cash,
            pos_qty,
            &open_positions,
            Utc::now(),
        )
        .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, e.to_string()))?;
        hedge_margin_relief_applied |= hedged;

        let now = Utc::now();
        let order = Order {
            id: Uuid::new_v4(),
            account_id: body.account_id,
            symbol_id,
            idempotency_key,
            side: leg.side,
            order_type: leg.order_type,
            product_type: leg.product_type,
            qty: leg.qty,
            filled_qty: Decimal::ZERO,
            limit_price: leg.limit_price,
            trigger_price: leg.trigger_price,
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
            leg_role: Some(format!("BASKET_LEG_{}", idx + 1)),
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
                executed_legs.push(filled);
            }
            ExecutionOutcome::Opened { order: opened } => executed_legs.push(opened),
            ExecutionOutcome::Rejected { reason, .. } => {
                let _ = cancel_order_db(&state.pool, order.id).await;
                for prev in executed_legs.iter().rev() {
                    if prev.status == OrderStatus::Open {
                        let _ = cancel_order_db(&state.pool, prev.id).await;
                        let _ = target_engine.cancel_order(prev.symbol_id, prev.id).await;
                    } else if prev.filled_qty > Decimal::ZERO
                        && let Ok(Some(inst)) = get_instrument(&state.pool, prev.symbol_id).await {
                            let unwind_side = match prev.side {
                                Side::Buy => Side::Sell,
                                Side::Sell => Side::Buy,
                            };
                            let unwind_pos = Position {
                                account_id: body.account_id,
                                symbol_id: prev.symbol_id,
                                product_type: prev.product_type,
                                net_qty: match unwind_side {
                                    Side::Sell => prev.filled_qty,
                                    Side::Buy => -prev.filled_qty,
                                },
                                avg_entry_price: Decimal::ZERO,
                                realized_pnl: Decimal::ZERO,
                                blocked_margin: Decimal::ZERO,
                                updated_at: Utc::now(),
                            };
                            let _ = square_off_single_position(
                                &state.pool,
                                target_engine,
                                &unwind_pos,
                                &inst,
                                "BASKET_UNWIND",
                            )
                            .await;
                        }
                }
                return Err((StatusCode::UNPROCESSABLE_ENTITY, reason));
            }
        }
    }

    Ok((
        StatusCode::CREATED,
        Json(BasketOrderResponse {
            account_id: body.account_id,
            executed_legs,
            hedge_margin_relief_applied,
        }),
    ))
}

pub async fn spawn_bracket_or_cover_legs(
    pool: &PgPool,
    engine: &MatchingEngine,
    entry: &Order,
    target_price: Option<Decimal>,
    sl_price: Option<Decimal>,
) -> anyhow::Result<Vec<Order>> {
    let exit_side = match entry.side {
        Side::Buy => Side::Sell,
        Side::Sell => Side::Buy,
    };
    let oco_group_id = Some(Uuid::new_v4());
    let mut spawned = Vec::new();
    let now = Utc::now();

    if let Some(tp) = target_price {
        let leg = Order {
            id: Uuid::new_v4(),
            account_id: entry.account_id,
            symbol_id: entry.symbol_id,
            idempotency_key: Uuid::new_v4(),
            side: exit_side,
            order_type: OrderType::Limit,
            product_type: entry.product_type,
            qty: entry.qty,
            filled_qty: Decimal::ZERO,
            limit_price: Some(tp),
            trigger_price: None,
            avg_fill_price: None,
            time_in_force: entry.time_in_force,
            post_only: false,
            reduce_only: true,
            trail_offset: None,
            trail_is_percent: false,
            high_water_mark: None,
            disclosed_qty: None,
            parent_order_id: Some(entry.id),
            oco_group_id,
            leg_role: Some("BRACKET_TARGET".to_string()),
            status: OrderStatus::Open,
            reject_reason: None,
            created_at: now,
            updated_at: now,
        };
        reserve_order_margin(pool, &leg, Decimal::ZERO).await?;
        match engine.submit_order(leg.clone()).await {
            Ok(ExecutionOutcome::Filled { order: f, fill }) => {
                settle_fill(pool, &f, &fill).await?;
                spawned.push(f);
            }
            Ok(ExecutionOutcome::Opened { order: o }) => spawned.push(o),
            _ => {
                let _ = cancel_order_db(pool, leg.id).await;
            }
        }
    }

    if let Some(sl) = sl_price {
        let leg = Order {
            id: Uuid::new_v4(),
            account_id: entry.account_id,
            symbol_id: entry.symbol_id,
            idempotency_key: Uuid::new_v4(),
            side: exit_side,
            order_type: OrderType::SlM,
            product_type: entry.product_type,
            qty: entry.qty,
            filled_qty: Decimal::ZERO,
            limit_price: None,
            trigger_price: Some(sl),
            avg_fill_price: None,
            time_in_force: entry.time_in_force,
            post_only: false,
            reduce_only: true,
            trail_offset: None,
            trail_is_percent: false,
            high_water_mark: None,
            disclosed_qty: None,
            parent_order_id: Some(entry.id),
            oco_group_id,
            leg_role: Some(if target_price.is_some() {
                "BRACKET_SL".to_string()
            } else {
                "COVER_SL".to_string()
            }),
            status: OrderStatus::Open,
            reject_reason: None,
            created_at: now,
            updated_at: now,
        };
        reserve_order_margin(pool, &leg, Decimal::ZERO).await?;
        match engine.submit_order(leg.clone()).await {
            Ok(ExecutionOutcome::Filled { order: f, fill }) => {
                settle_fill(pool, &f, &fill).await?;
                spawned.push(f);
            }
            Ok(ExecutionOutcome::Opened { order: o }) => spawned.push(o),
            _ => {
                let _ = cancel_order_db(pool, leg.id).await;
            }
        }
    }

    Ok(spawned)
}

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
        && optional_bearer_user_id(&headers, &state.jwt_secret)?.is_some()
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
