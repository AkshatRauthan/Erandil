use super::{order_type_str, parse_order_type, parse_product_type, parse_side, product_type_str, side_str};
use chrono::{DateTime, Utc};
use erandil_domain::{GttRule, OrderType, ProductType, Side, SymbolId};
use rust_decimal::Decimal;
use sqlx::{PgPool, Row};
use uuid::Uuid;

fn row_to_gtt(r: &sqlx::postgres::PgRow) -> GttRule {
    GttRule {
        id: r.get("id"),
        account_id: r.get("account_id"),
        symbol_id: SymbolId(r.get::<i32, _>("symbol_id") as u32),
        side: parse_side(r.get("side")),
        order_type: parse_order_type(r.get("order_type")),
        product_type: parse_product_type(r.get("product_type")),
        qty: r.get("qty"),
        trigger_price: r.get("trigger_price"),
        limit_price: r.get("limit_price"),
        trigger_direction: r.get("trigger_direction"),
        status: r.get("status"),
        triggered_order_id: r.get("triggered_order_id"),
        expires_at: r.get("expires_at"),
        created_at: r.get("created_at"),
        updated_at: r.get("updated_at"),
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn create_gtt_rule(
    pool: &PgPool,
    account_id: Uuid,
    symbol_id: SymbolId,
    side: Side,
    order_type: OrderType,
    product_type: ProductType,
    qty: Decimal,
    trigger_price: Decimal,
    limit_price: Option<Decimal>,
    trigger_direction: &str,
    expires_at: DateTime<Utc>,
) -> anyhow::Result<GttRule> {
    let row = sqlx::query(
        r#"
        INSERT INTO gtt_rules (account_id, symbol_id, side, order_type, product_type, qty, trigger_price, limit_price, trigger_direction, expires_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        RETURNING *
        "#,
    )
    .bind(account_id)
    .bind(symbol_id.0 as i32)
    .bind(side_str(side))
    .bind(order_type_str(order_type))
    .bind(product_type_str(product_type))
    .bind(qty)
    .bind(trigger_price)
    .bind(limit_price)
    .bind(trigger_direction)
    .bind(expires_at)
    .fetch_one(pool)
    .await?;

    Ok(row_to_gtt(&row))
}

pub async fn list_gtt_rules(pool: &PgPool, account_id: Option<Uuid>) -> anyhow::Result<Vec<GttRule>> {
    let rows = match account_id {
        Some(aid) => {
            sqlx::query("SELECT * FROM gtt_rules WHERE account_id = $1 ORDER BY created_at DESC LIMIT 100")
                .bind(aid)
                .fetch_all(pool)
                .await?
        }
        None => {
            sqlx::query("SELECT * FROM gtt_rules ORDER BY created_at DESC LIMIT 100")
                .fetch_all(pool)
                .await?
        }
    };
    Ok(rows.iter().map(row_to_gtt).collect())
}

pub async fn list_active_gtt_rules(pool: &PgPool) -> anyhow::Result<Vec<GttRule>> {
    let rows = sqlx::query("SELECT * FROM gtt_rules WHERE status = 'ACTIVE' AND expires_at > NOW()")
        .fetch_all(pool)
        .await?;
    Ok(rows.iter().map(row_to_gtt).collect())
}

pub async fn get_gtt_rule(pool: &PgPool, id: Uuid) -> anyhow::Result<Option<GttRule>> {
    let row = sqlx::query("SELECT * FROM gtt_rules WHERE id = $1")
        .bind(id)
        .fetch_optional(pool)
        .await?;
    Ok(row.as_ref().map(row_to_gtt))
}

pub async fn cancel_gtt_rule(pool: &PgPool, id: Uuid) -> anyhow::Result<Option<GttRule>> {
    let row = sqlx::query(
        "UPDATE gtt_rules SET status = 'CANCELLED', updated_at = NOW() WHERE id = $1 AND status = 'ACTIVE' RETURNING *",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?;
    Ok(row.as_ref().map(row_to_gtt))
}

pub async fn mark_gtt_triggered(
    pool: &PgPool,
    id: Uuid,
    triggered_order_id: Option<Uuid>,
) -> anyhow::Result<()> {
    sqlx::query(
        "UPDATE gtt_rules SET status = 'TRIGGERED', triggered_order_id = $1, updated_at = NOW() WHERE id = $2",
    )
    .bind(triggered_order_id)
    .bind(id)
    .execute(pool)
    .await?;
    Ok(())
}
