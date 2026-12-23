use super::bracket::spawn_bracket_or_cover_legs;
use super::dto::{AccountFilter, CreateOrderBody};
use crate::middleware::auth::{
    authorize_account_access, optional_bearer_user_id, resolve_scoped_account_id,
};
use crate::middleware::idempotency::{
    CachedIdempotentResponse, IdempotencyLookup, begin_idempotency_redis,
    finish_idempotency_redis, validate_idempotency_key,
};
use crate::middleware::rate_limit::check_redis_token_bucket;
use crate::middleware::rbac::authenticate_api_key;
use crate::state::{AppState, check_order_rate_limit};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use chrono::Utc;
use erandil_domain::{
    ModifyOrderRequest, Order, OrderStatus, PlaceOrderRequest, SymbolId,
};
use erandil_engine::ExecutionOutcome;
use erandil_rms::{RmsError, pre_trade_check, pre_trade_check_with_hedges};
use erandil_storage::{
    cancel_all_orders_db, cancel_order_db, find_order_by_idempotency, get_account,
    get_instrument, get_order, get_position_qty, list_orders, list_positions_with_instruments,
    modify_order_db, reserve_order_margin, settle_fill,
};
use rust_decimal::Decimal;
use uuid::Uuid;

pub async fn place_order(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreateOrderBody>,
) -> Result<(StatusCode, Json<Order>), (StatusCode, String)> {
    let api_key_ctx = authenticate_api_key(&state.pool, &headers).await?;
    let caller_user = if let Some(ref ak) = api_key_ctx {
        let mut redis_conn = state.redis.clone();
        let dec = check_redis_token_bucket(&mut redis_conn, ak.key_id, "order", ak.order_limit_rps).await;
        if !dec.allowed {
            return Err((
                StatusCode::TOO_MANY_REQUESTS,
                format!("API key order rate limit exceeded; retry after {}s", dec.retry_after_secs),
            ));
        }
        Some(ak.user_id)
    } else {
        optional_bearer_user_id(&headers, &state)?
    };
    if !check_order_rate_limit(&state.order_rate_limits, body.account_id) {
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            "order rate limit exceeded (max 20/s)".to_string(),
        ));
    }

    let header_idem_key = headers
        .get("X-Idempotency-Key")
        .and_then(|v| v.to_str().ok())
        .filter(|s| validate_idempotency_key(s))
        .map(|s| s.to_string());

    if let (Some(uid), Some(ikey)) = (caller_user, header_idem_key.as_deref()) {
        let mut redis_conn = state.redis.clone();
        match begin_idempotency_redis(&mut redis_conn, uid, ikey).await {
            IdempotencyLookup::Proceed => {}
            IdempotencyLookup::InFlight => {
                return Err((StatusCode::CONFLICT, "IDEMPOTENCY_IN_FLIGHT".to_string()));
            }
            IdempotencyLookup::Replay(cached) => {
                if let Ok(ord) = serde_json::from_str::<Order>(&cached.body) {
                    return Ok((StatusCode::OK, Json(ord)));
                }
            }
        }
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
        && account.user_id != uid
    {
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
        leverage: body.leverage,
    };

    let target_engine = if account.mode == "REPLAY_SANDBOX" {
        &state.replay_engine
    } else {
        &state.engine
    };
    target_engine.register_instrument(symbol_id, instrument.exchange, instrument.asset_class);
    let latest_tick = target_engine.latest_quote(symbol_id);

    let seg_key = match (instrument.exchange, instrument.asset_class) {
        (erandil_domain::Exchange::Binance, _) | (_, erandil_domain::AssetClass::Crypto) => "CRYPTO",
        (erandil_domain::Exchange::Nfo, _)
        | (_, erandil_domain::AssetClass::Future | erandil_domain::AssetClass::Option) => "FNO_IN",
        (erandil_domain::Exchange::Nasdaq | erandil_domain::Exchange::Nyse, _) => "EQUITY_US",
        _ => "EQUITY_IN",
    };

    if let Some(ref ak) = api_key_ctx {
        ak.require_trade_scope_for_segment(seg_key)?;
    }

    // Hard Pre-Trade RMS Gatekeeper (Kill-Switch, Fat-Finger, Price-Band)
    let lock_row = sqlx::query_as::<_, (bool, Option<String>, Option<chrono::DateTime<Utc>>, i32)>(
        "SELECT is_locked, reason, unlocks_at, consecutive_losses FROM rms_kill_switch_state WHERE user_id = $1 AND segment = $2",
    )
    .bind(account.user_id)
    .bind(seg_key)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten();
    let lock_state = lock_row
        .map(|r| erandil_rms::gatekeeper::KillSwitchState {
            is_locked: r.0,
            reason: r.1,
            triggered_at: None,
            unlocks_at: r.2,
            consecutive_losses: r.3,
        })
        .unwrap_or_default();
    let rules = erandil_rms::gatekeeper::RmsSegmentRules {
        segment: seg_key.to_string(),
        ..Default::default()
    };
    let mark_px = latest_tick
        .as_ref()
        .map(|t| t.ltp)
        .unwrap_or(body.limit_price.unwrap_or(Decimal::ONE));
    let feed_age_ms = latest_tick
        .as_ref()
        .map(|t| (Utc::now() - t.timestamp).num_milliseconds().max(0))
        .unwrap_or(0);
    erandil_rms::gatekeeper::validate_pre_trade(&erandil_rms::gatekeeper::PreTradeContext {
        order: &req,
        mark_price: mark_px,
        feed_age_ms,
        is_replay: account.mode == "REPLAY_SANDBOX",
        segment_equity: account.available_cash + account.blocked_margin,
        realized_pnl_today: Decimal::ZERO,
        unrealized_pnl: Decimal::ZERO,
        current_position_qty: pos_qty,
        rules: &rules,
        lock_state: &lock_state,
        projected_portfolio_delta: None,
        projected_portfolio_vega: None,
        now: Utc::now(),
    })
    .map_err(|e| match e {
        RmsError::KillSwitchLocked { .. } => (StatusCode::FORBIDDEN, e.to_string()),
        RmsError::StaleFeed { .. } => (StatusCode::SERVICE_UNAVAILABLE, e.to_string()),
        _ => (StatusCode::UNPROCESSABLE_ENTITY, e.to_string()),
    })?;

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
                leverage: body.leverage,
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
        leverage: body.leverage,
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

    let final_res = match outcome {
        ExecutionOutcome::Filled { order: filled, fill } => {
            settle_fill(&state.pool, &filled, &fill)
                .await
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            if let Ok(Some(updated_acc)) = get_account(&state.pool, body.account_id).await {
                crate::modules::prop::sync_prop_challenge_on_fill(
                    &state.pool,
                    updated_acc.user_id,
                    seg_key,
                    updated_acc.available_cash + updated_acc.blocked_margin,
                )
                .await;
            }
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
    };

    if let (Ok((status, Json(ord))), Some(uid), Some(ikey)) =
        (&final_res, caller_user, header_idem_key.as_deref())
        && let Ok(body_json) = serde_json::to_string(ord)
    {
        let mut redis_conn = state.redis.clone();
        finish_idempotency_redis(
            &mut redis_conn,
            uid,
            ikey,
            &CachedIdempotentResponse {
                status: status.as_u16(),
                body: body_json,
            },
        )
        .await;
    }

    final_res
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
        leverage: existing.leverage,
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
        && optional_bearer_user_id(&headers, &state)?.is_some()
    {
        return Ok(Json(vec![]));
    }
    list_orders(&state.pool, scoped)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

#[derive(serde::Deserialize)]
pub struct OrderPreviewRequest {
    pub symbol_id: SymbolId,
    pub side: erandil_domain::Side,
    pub qty: Decimal,
    pub product_type: erandil_domain::ProductType,
    pub limit_price: Option<Decimal>,
}

#[derive(serde::Serialize)]
pub struct ExecutionPreviewTelemetry {
    pub fill_mode: &'static str,
    pub reference_l1_price: Decimal,
    pub est_vwap_price: Decimal,
    pub est_slippage_bps: f64,
    pub levels_swept: i16,
    pub will_partial_fill: bool,
    pub source: &'static str,
}

#[derive(serde::Serialize)]
pub struct OrderPreviewResponse {
    pub vwap_fill_price: Decimal,
    pub total_slippage_bps: f64,
    pub spread_cost_bps: f64,
    pub market_impact_bps: f64,
    pub brokerage: Decimal,
    pub exchange_fee: Decimal,
    pub taxes: Decimal,
    pub total_fees: Decimal,
    pub execution_preview: ExecutionPreviewTelemetry,
}

pub async fn preview_order(
    State(state): State<AppState>,
    Json(body): Json<OrderPreviewRequest>,
) -> Result<Json<OrderPreviewResponse>, (StatusCode, String)> {
    let inst = get_instrument(&state.pool, body.symbol_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "instrument not found".to_string()))?;

    let tick = state
        .engine
        .latest_quote(body.symbol_id)
        .ok_or((StatusCode::BAD_REQUEST, "no live quote available".to_string()))?;

    let (vwap_fill_price, total_slippage_bps, spread_cost_bps, market_impact_bps) =
        if let Some(lp) = body.limit_price {
            (lp, 0.0, 0.0, 0.0)
        } else {
            use erandil_engine::execution::{ExecutionConfig, ExecutionModel, RealisticExecutionModel};
            let cfg = ExecutionConfig::for_segment(inst.exchange, inst.asset_class);
            let sim = RealisticExecutionModel.simulate_market_fill(
                body.side,
                body.qty,
                &tick,
                None,
                10.0,
                1000.0,
                &cfg,
            );
            (
                sim.vwap_fill_price,
                sim.total_slippage_bps,
                sim.spread_cost_bps,
                sim.market_impact_bps,
            )
        };

    let notional = (vwap_fill_price * body.qty).abs();
    let fees = erandil_rms::compute_segment_fees(
        inst.exchange,
        inst.asset_class,
        body.product_type,
        body.side,
        notional,
    );

    let walk = erandil_engine::book_walk::walk_order_book(
        matches!(body.side, erandil_domain::Side::Buy),
        body.qty,
        body.limit_price,
        erandil_engine::book_walk::OrderTif::Day,
        &[],
        tick.ltp,
    );
    let src_label = match walk.source {
        erandil_engine::book_walk::FillSource::IdealLtp => "IDEAL_LTP",
        erandil_engine::book_walk::FillSource::L2BookWalk => "L2_BOOK_WALK",
        erandil_engine::book_walk::FillSource::SyntheticFallback => "SYNTHETIC_FALLBACK",
    };

    Ok(Json(OrderPreviewResponse {
        vwap_fill_price,
        total_slippage_bps,
        spread_cost_bps,
        market_impact_bps,
        brokerage: fees.brokerage,
        exchange_fee: fees.exchange_fee,
        taxes: fees.taxes,
        total_fees: fees.total(),
        execution_preview: ExecutionPreviewTelemetry {
            fill_mode: "STRICT_L2",
            reference_l1_price: walk.reference_l1_price,
            est_vwap_price: vwap_fill_price,
            est_slippage_bps: total_slippage_bps,
            levels_swept: walk.levels_swept,
            will_partial_fill: walk.remaining_qty > Decimal::ZERO,
            source: src_label,
        },
    }))
}

#[derive(serde::Deserialize)]
pub struct RmsStatusQuery {
    pub segment: Option<String>,
}

#[derive(serde::Serialize)]
pub struct RmsStatusResponse {
    pub segment: String,
    pub is_locked: bool,
    pub reason: Option<String>,
    pub unlocks_at: Option<String>,
    pub consecutive_losses: i32,
}

pub async fn get_rms_status(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<RmsStatusQuery>,
) -> Result<Json<RmsStatusResponse>, (StatusCode, String)> {
    let segment = q.segment.unwrap_or_else(|| "EQUITY_IN".to_string());
    let Some(user_id) = optional_bearer_user_id(&headers, &state)? else {
        return Ok(Json(RmsStatusResponse {
            segment,
            is_locked: false,
            reason: None,
            unlocks_at: None,
            consecutive_losses: 0,
        }));
    };

    let row = sqlx::query_as::<_, (bool, Option<String>, Option<chrono::DateTime<Utc>>, i32)>(
        r#"
        SELECT is_locked, reason, unlocks_at, consecutive_losses
        FROM rms_kill_switch_state
        WHERE user_id = $1 AND segment = $2
        "#,
    )
    .bind(user_id)
    .bind(&segment)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let (is_locked, reason, unlocks_at, consecutive_losses) = row.unwrap_or((false, None, None, 0));
    let active_lock = is_locked && unlocks_at.map(|u| Utc::now() < u).unwrap_or(true);

    Ok(Json(RmsStatusResponse {
        segment,
        is_locked: active_lock,
        reason,
        unlocks_at: unlocks_at.map(|t| t.to_rfc3339()),
        consecutive_losses,
    }))
}
