use crate::modules::orders::spawn_bracket_or_cover_legs;
use crate::state::PendingBracketMap;
use chrono::Utc;
use erandil_domain::{
    MarketTick, Order, OrderStatus, PlaceOrderRequest, TimeInForce,
};
use erandil_engine::{EngineEvent, ExecutionOutcome, MatchingEngine};
use erandil_rms::pre_trade_check;
use erandil_storage::{
    CandleAggregator, audit_account_invariant, cancel_oco_siblings_db, cancel_order_db,
    fetch_unpublished_outbox, get_account, get_instrument, get_position_qty, list_accounts,
    list_active_gtt_rules, mark_gtt_triggered, mark_outbox_published, reserve_order_margin,
    settle_fill, upsert_candles_1m,
};
use rust_decimal::Decimal;
use sqlx::PgPool;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::broadcast;
use tracing::{error, warn};
use uuid::Uuid;

pub fn spawn_settlement_and_audit(
    pool: PgPool,
    engine: Arc<MatchingEngine>,
    replay_engine: Arc<MatchingEngine>,
    replay_tick_tx: broadcast::Sender<MarketTick>,
    pending_brackets: PendingBracketMap,
    candle_agg: Arc<CandleAggregator>,
    mut redis_outbox: redis::aio::ConnectionManager,
) {
    // Replay tick dispatcher + settlement
    {
        let mut r_rx = replay_tick_tx.subscribe();
        let r_eng = replay_engine.clone();
        tokio::spawn(async move {
            while let Ok(tick) = r_rx.recv().await {
                r_eng.on_tick(tick);
            }
        });

        let mut r_ev_rx = replay_engine.subscribe_events();
        let pool_r = pool.clone();
        tokio::spawn(async move {
            while let Ok(ev) = r_ev_rx.recv().await {
                if let EngineEvent::OrderFilled { order, fill }
                | EngineEvent::OrderPartiallyFilled { order, fill } = ev
                    && let Err(e) = settle_fill(&pool_r, &order, &fill).await
                {
                    error!(order_id = %order.id, error = %e, "failed to settle replay fill");
                }
            }
        });
    }

    // Resting order settlement + OCO cancellation + Bracket leg spawn
    {
        let mut ev_rx = engine.subscribe_events();
        let pool_settle = pool.clone();
        let engine_settle = engine.clone();
        tokio::spawn(async move {
            while let Ok(ev) = ev_rx.recv().await {
                if let EngineEvent::OrderFilled { order, fill }
                | EngineEvent::OrderPartiallyFilled { order, fill } = ev
                {
                    if let Err(e) = settle_fill(&pool_settle, &order, &fill).await {
                        error!(order_id = %order.id, error = %e, "failed to settle resting fill");
                    } else {
                        metrics::counter!("erandil_fills_executed_total").increment(1);
                        if order.status == OrderStatus::Filled {
                            if let Some((_, (tgt, sl))) = pending_brackets.remove(&order.id) {
                                let _ = spawn_bracket_or_cover_legs(
                                    &pool_settle,
                                    &engine_settle,
                                    &order,
                                    tgt,
                                    sl,
                                )
                                .await;
                            }
                            if let Some(oco_id) = order.oco_group_id
                                && let Ok(cancelled) =
                                    cancel_oco_siblings_db(&pool_settle, oco_id, order.id).await
                            {
                                for sib in cancelled {
                                    let _ = engine_settle.cancel_order(sib.symbol_id, sib.id).await;
                                }
                            }
                        }
                    }
                }
            }
        });
    }

    // GTT Rule Evaluator (1s)
    {
        let pool_gtt = pool.clone();
        let engine_gtt = engine;
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(1));
            loop {
                ticker.tick().await;
                let Ok(rules) = list_active_gtt_rules(&pool_gtt).await else {
                    continue;
                };
                for rule in rules {
                    let Some(tick) = engine_gtt.latest_quote(rule.symbol_id) else {
                        continue;
                    };
                    let hit = match rule.trigger_direction.as_str() {
                        "ABOVE" => tick.ltp >= rule.trigger_price,
                        "BELOW" => tick.ltp <= rule.trigger_price,
                        _ => false,
                    };
                    if !hit {
                        continue;
                    }
                    let Ok(Some(acc)) = get_account(&pool_gtt, rule.account_id).await else {
                        continue;
                    };
                    let Ok(Some(inst)) = get_instrument(&pool_gtt, rule.symbol_id).await else {
                        continue;
                    };
                    let pos_qty = get_position_qty(
                        &pool_gtt,
                        rule.account_id,
                        rule.symbol_id,
                        rule.product_type,
                    )
                    .await
                    .unwrap_or(Decimal::ZERO);
                    let idemp = Uuid::new_v4();
                    let req = PlaceOrderRequest {
                        account_id: rule.account_id,
                        symbol_id: rule.symbol_id,
                        idempotency_key: idemp,
                        side: rule.side,
                        order_type: rule.order_type,
                        product_type: rule.product_type,
                        qty: rule.qty,
                        limit_price: rule.limit_price,
                        trigger_price: None,
                        time_in_force: TimeInForce::Day,
                        post_only: false,
                        reduce_only: false,
                        trail_offset: None,
                        trail_is_percent: false,
                        disclosed_qty: None,
                        leverage: None,
                    };
                    let Ok(reserved) = pre_trade_check(
                        &req,
                        &inst,
                        Some(&tick),
                        acc.available_cash,
                        pos_qty,
                        Utc::now(),
                    ) else {
                        continue;
                    };
                    let now = Utc::now();
                    let ord = Order {
                        id: Uuid::new_v4(),
                        account_id: rule.account_id,
                        symbol_id: rule.symbol_id,
                        idempotency_key: idemp,
                        side: rule.side,
                        order_type: rule.order_type,
                        product_type: rule.product_type,
                        qty: rule.qty,
                        filled_qty: Decimal::ZERO,
                        limit_price: rule.limit_price,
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
                        leg_role: Some("GTT_TRIGGERED".to_string()),
                        leverage: None,
                        status: OrderStatus::Open,
                        reject_reason: None,
                        created_at: now,
                        updated_at: now,
                    };
                    if reserve_order_margin(&pool_gtt, &ord, reserved).await.is_ok() {
                        match engine_gtt.submit_order(ord.clone()).await {
                            Ok(ExecutionOutcome::Filled { order: filled, fill })
                            | Ok(ExecutionOutcome::PartiallyFilled { order: filled, fill }) => {
                                let _ = settle_fill(&pool_gtt, &filled, &fill).await;
                                let _ = mark_gtt_triggered(&pool_gtt, rule.id, Some(filled.id)).await;
                            }
                            Ok(ExecutionOutcome::Opened { order: opened }) => {
                                let _ = mark_gtt_triggered(&pool_gtt, rule.id, Some(opened.id)).await;
                            }
                            _ => {
                                let _ = cancel_order_db(&pool_gtt, ord.id).await;
                            }
                        }
                    }
                }
            }
        });
    }

    // Ledger Invariant Auditor (15s)
    {
        let pool_audit = pool.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(15));
            loop {
                ticker.tick().await;
                if let Ok(accounts) = list_accounts(&pool_audit).await {
                    for acc in accounts {
                        if let Ok(diff) = audit_account_invariant(&pool_audit, acc.id).await {
                            metrics::gauge!(
                                "erandil_ledger_invariant_discrepancy",
                                "account_id" => acc.id.to_string()
                            )
                            .set(diff.to_string().parse::<f64>().unwrap_or(0.0));
                            if diff > Decimal::ZERO {
                                error!(account_id = %acc.id, %diff, "P0 LEDGER INVARIANT VIOLATION");
                            }
                        }
                    }
                }
            }
        });
    }

    // Outbox Relay Worker (drains outbox_events to Redis PubSub every 2s)
    {
        let pool_outbox = pool.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(2));
            loop {
                ticker.tick().await;
                let Ok(rows) = fetch_unpublished_outbox(&pool_outbox, 100).await else {
                    continue;
                };
                if rows.is_empty() {
                    continue;
                }
                let mut published_ids = Vec::with_capacity(rows.len());
                for (id, payload) in rows {
                    let msg = payload.to_string();
                    if redis::cmd("PUBLISH")
                        .arg("erandil:outbox")
                        .arg(&msg)
                        .query_async::<i64>(&mut redis_outbox)
                        .await
                        .is_ok()
                    {
                        published_ids.push(id);
                    } else {
                        break;
                    }
                }
                let _ = mark_outbox_published(&pool_outbox, &published_ids).await;
            }
        });
    }

    // Cold-path 1m candle batch writer (3s)
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(3));
        loop {
            ticker.tick().await;
            let batch = candle_agg.snapshot_all();
            if let Err(e) = upsert_candles_1m(&pool, &batch).await {
                warn!(error = %e, "failed to flush 1m candle batch");
            }
        }
    });
}
