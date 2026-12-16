use super::dto::{BasketOrderBody, BasketOrderResponse};
use crate::daemons::lifecycle::square_off_single_position;
use crate::middleware::auth::authorize_account_access;
use crate::state::AppState;
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
};
use chrono::Utc;
use erandil_domain::{
    Order, OrderStatus, PlaceOrderRequest, Position, Side, SymbolId, TimeInForce,
};
use erandil_engine::ExecutionOutcome;
use erandil_rms::pre_trade_check_with_hedges;
use erandil_storage::{
    cancel_order_db, get_account, get_instrument, get_position_qty,
    list_positions_with_instruments, reserve_order_margin, settle_fill,
};
use rust_decimal::Decimal;
use uuid::Uuid;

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
            leverage: None,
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
            leverage: None,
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
                        && let Ok(Some(inst)) = get_instrument(&state.pool, prev.symbol_id).await
                    {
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
