use chrono::Utc;
use erandil_domain::{Order, OrderStatus, OrderType, Side};
use erandil_engine::{ExecutionOutcome, MatchingEngine};
use erandil_storage::{cancel_order_db, reserve_order_margin, settle_fill};
use rust_decimal::Decimal;
use sqlx::PgPool;
use uuid::Uuid;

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
            leverage: None,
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
            leverage: None,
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
