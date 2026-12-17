use chrono::Utc;
use erandil_domain::{
    Order, OrderStatus, OrderType, ProductType, Side, SymbolId, TimeInForce,
};
use erandil_engine::{ExecutionOutcome, MatchingEngine};
use erandil_storage::{cancel_order_db, reserve_order_margin, settle_fill};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::{broadcast, mpsc};
use uuid::Uuid;

use super::webhook_dispatcher::WebhookEvent;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct QueuedOrderCommand {
    pub idempotency_key: String,
    pub user_id: Uuid,
    pub account_id: Uuid,
    pub segment: String,
    pub source: String, // "STRATEGY" | "GTT" | "BRACKET" | "MANUAL" | "WEBHOOK_INBOUND" | "API"
    pub source_ref_id: Option<Uuid>,
    pub priority: i16,
    pub symbol_id: u32,
    pub side: String,       // "BUY" | "SELL"
    pub order_type: String, // "MARKET" | "LIMIT"
    pub product_type: String,
    pub qty: Decimal,
    pub limit_price: Option<Decimal>,
    pub strategy_name: Option<String>,
    pub indicator_snapshot: Option<serde_json::Value>,
}

#[derive(Clone, Debug, Serialize)]
pub struct DevStreamEvent {
    pub channel: String,
    pub event_type: String,
    pub data: serde_json::Value,
}

pub fn spawn_order_queue_worker(
    pool: PgPool,
    engine: Arc<MatchingEngine>,
    replay_engine: Arc<MatchingEngine>,
    webhook_tx: broadcast::Sender<WebhookEvent>,
    dev_ws_tx: broadcast::Sender<DevStreamEvent>,
) -> mpsc::Sender<QueuedOrderCommand> {
    let (tx, mut rx) = mpsc::channel::<QueuedOrderCommand>(4096);

    tokio::spawn(async move {
        while let Some(cmd) = rx.recv().await {
            let t0 = Instant::now();
            let payload_json = serde_json::to_value(&cmd).unwrap_or_default();

            // Persist queued event with idempotency check
            let insert_res = sqlx::query(
                r#"
                INSERT INTO order_queue_events
                    (idempotency_key, user_id, account_id, segment, source, source_ref_id, priority, payload_json, status)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PROCESSING')
                ON CONFLICT (idempotency_key) DO NOTHING
                "#,
            )
            .bind(&cmd.idempotency_key)
            .bind(cmd.user_id)
            .bind(cmd.account_id)
            .bind(&cmd.segment)
            .bind(&cmd.source)
            .bind(cmd.source_ref_id)
            .bind(cmd.priority)
            .bind(&payload_json)
            .execute(&pool)
            .await;

            match insert_res {
                Ok(r) if r.rows_affected() == 0 => {
                    // Duplicate idempotency key — skip
                    continue;
                }
                Err(_) => continue,
                Ok(_) => {}
            }

            metrics::gauge!("erandil_order_queue_depth").increment(1.0);

            let side = if cmd.side.eq_ignore_ascii_case("SELL") {
                Side::Sell
            } else {
                Side::Buy
            };
            let order_type = if cmd.order_type.eq_ignore_ascii_case("LIMIT") {
                OrderType::Limit
            } else {
                OrderType::Market
            };
            let product_type = match cmd.product_type.to_uppercase().as_str() {
                "MIS" => ProductType::Mis,
                "NRML" => ProductType::Nrml,
                "SPOT" => ProductType::Spot,
                "PERP" => ProductType::Perp,
                _ => ProductType::Cnc,
            };

            let now = Utc::now();
            let order = Order {
                id: Uuid::new_v4(),
                account_id: cmd.account_id,
                symbol_id: SymbolId(cmd.symbol_id),
                idempotency_key: Uuid::new_v4(),
                side,
                order_type,
                product_type,
                qty: cmd.qty,
                filled_qty: Decimal::ZERO,
                avg_fill_price: None,
                limit_price: cmd.limit_price,
                trigger_price: None,
                time_in_force: TimeInForce::Ioc,
                post_only: false,
                reduce_only: false,
                trail_offset: None,
                trail_is_percent: false,
                high_water_mark: None,
                disclosed_qty: None,
                parent_order_id: None,
                oco_group_id: None,
                leg_role: Some(cmd.source.clone()),
                leverage: None,
                status: OrderStatus::Open,
                reject_reason: None,
                created_at: now,
                updated_at: now,
            };

            let is_replay: bool = sqlx::query_scalar::<_, String>(
                "SELECT mode FROM trading_accounts WHERE id = $1",
            )
            .bind(cmd.account_id)
            .fetch_optional(&pool)
            .await
            .ok()
            .flatten()
            .map(|m| m == "REPLAY_SANDBOX")
            .unwrap_or(false);

            let eng = if is_replay { &replay_engine } else { &engine };

            let mut final_status = "REJECTED";
            let mut reject_reason: Option<String> = None;
            let mut resulting_oid: Option<Uuid> = None;

            if let Err(e) = reserve_order_margin(&pool, &order, Decimal::ZERO).await {
                reject_reason = Some(format!("Pre-trade margin check failed: {e}"));
            } else {
                match eng.submit_order(order.clone()).await {
                    Ok(ExecutionOutcome::Filled { order: filled, fill })
                    | Ok(ExecutionOutcome::PartiallyFilled { order: filled, fill }) => {
                        if let Err(e) = settle_fill(&pool, &filled, &fill).await {
                            reject_reason = Some(format!("Settlement failed: {e}"));
                        } else {
                            final_status = "FILLED";
                            resulting_oid = Some(filled.id);
                            metrics::counter!("erandil_fills_executed_total").increment(1);

                            // Auto-journal hook for Strategy trades
                            if let Some(strat_name) = &cmd.strategy_name {
                                let trade_id = format!(
                                    "{}:{}",
                                    cmd.symbol_id,
                                    fill.executed_at.timestamp_millis()
                                );
                                let _ = sqlx::query(
                                    r#"
                                    INSERT INTO trade_journal_entries
                                        (account_id, trade_id, symbol_id, direction, entry_price, exit_price, qty, setup_tags, study_snapshot_json)
                                    VALUES ($1, $2, $3, $4, $5, $5, $6, ARRAY[$7], $8)
                                    ON CONFLICT (account_id, trade_id) DO UPDATE
                                    SET setup_tags = EXCLUDED.setup_tags, study_snapshot_json = EXCLUDED.study_snapshot_json
                                    "#,
                                )
                                .bind(cmd.account_id)
                                .bind(&trade_id)
                                .bind(cmd.symbol_id as i32)
                                .bind(if side == Side::Buy { "LONG" } else { "SHORT" })
                                .bind(fill.price)
                                .bind(fill.qty)
                                .bind(strat_name)
                                .bind(&cmd.indicator_snapshot)
                                .execute(&pool)
                                .await;
                            }

                            let ev_payload = serde_json::json!({
                                "order_id": filled.id,
                                "account_id": cmd.account_id,
                                "symbol_id": cmd.symbol_id,
                                "side": cmd.side,
                                "qty": fill.qty.to_string(),
                                "price": fill.price.to_string(),
                                "source": cmd.source,
                            });
                            let _ = webhook_tx.send(WebhookEvent {
                                user_id: cmd.user_id,
                                event_type: "order.filled".to_string(),
                                payload: ev_payload.clone(),
                            });
                            let _ = dev_ws_tx.send(DevStreamEvent {
                                channel: format!("orders.{}", cmd.account_id),
                                event_type: "order.filled".to_string(),
                                data: ev_payload,
                            });
                        }
                    }
                    Ok(ExecutionOutcome::Rejected { reason, .. }) => {
                        let _ = cancel_order_db(&pool, order.id).await;
                        reject_reason = Some(reason);
                    }
                    _ => {
                        let _ = cancel_order_db(&pool, order.id).await;
                        reject_reason = Some("No liquidity / rested".to_string());
                    }
                }
            }

            if final_status == "REJECTED" {
                metrics::counter!("erandil_order_queue_rejections_total").increment(1);
                let _ = webhook_tx.send(WebhookEvent {
                    user_id: cmd.user_id,
                    event_type: "order.rejected".to_string(),
                    payload: serde_json::json!({
                        "idempotency_key": cmd.idempotency_key,
                        "account_id": cmd.account_id,
                        "symbol_id": cmd.symbol_id,
                        "reason": reject_reason,
                    }),
                });
            }

            let lat_us = t0.elapsed().as_micros() as i64;
            metrics::histogram!("erandil_order_queue_latency_us").record(lat_us as f64);
            metrics::counter!("erandil_order_queue_throughput_total").increment(1);
            metrics::gauge!("erandil_order_queue_depth").decrement(1.0);

            let _ = sqlx::query(
                r#"
                UPDATE order_queue_events
                SET status = $2,
                    attempts = attempts + 1,
                    reject_reason = $3,
                    resulting_order_id = $4,
                    processed_at = NOW(),
                    latency_us = $5
                WHERE idempotency_key = $1
                "#,
            )
            .bind(&cmd.idempotency_key)
            .bind(final_status)
            .bind(&reject_reason)
            .bind(resulting_oid)
            .bind(lat_us)
            .execute(&pool)
            .await;
        }
    });

    tx
}
