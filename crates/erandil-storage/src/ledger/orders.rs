use super::{
    order_type_str, parse_order_type, parse_product_type, parse_side, parse_status, parse_tif,
    product_type_str, side_str, status_str, tif_str,
};
use erandil_domain::{Order, OrderStatus, SymbolId};
use rust_decimal::Decimal;
use sqlx::{PgPool, Row};
use uuid::Uuid;

pub(crate) fn row_to_order(r: &sqlx::postgres::PgRow) -> Order {
    Order {
        id: r.get("id"),
        account_id: r.get("account_id"),
        symbol_id: SymbolId(r.get::<i32, _>("symbol_id") as u32),
        idempotency_key: r.get("idempotency_key"),
        side: parse_side(r.get("side")),
        order_type: parse_order_type(r.get("order_type")),
        product_type: parse_product_type(r.get("product_type")),
        qty: r.get("qty"),
        filled_qty: r.get("filled_qty"),
        limit_price: r.get("limit_price"),
        trigger_price: r.get("trigger_price"),
        avg_fill_price: r.get("avg_fill_price"),
        time_in_force: parse_tif(r.try_get::<String, _>("time_in_force").as_deref().unwrap_or("DAY")),
        post_only: r.try_get::<bool, _>("post_only").unwrap_or(false),
        reduce_only: r.try_get::<bool, _>("reduce_only").unwrap_or(false),
        trail_offset: r.try_get("trail_offset").ok().flatten(),
        trail_is_percent: r.try_get::<bool, _>("trail_is_percent").unwrap_or(false),
        high_water_mark: r.try_get("high_water_mark").ok().flatten(),
        disclosed_qty: r.try_get("disclosed_qty").ok().flatten(),
        parent_order_id: r.try_get("parent_order_id").ok().flatten(),
        oco_group_id: r.try_get("oco_group_id").ok().flatten(),
        leg_role: r.try_get("leg_role").ok().flatten(),
        leverage: r.try_get("leverage").ok().flatten(),
        status: parse_status(r.get("status")),
        reject_reason: r.get("reject_reason"),
        created_at: r.get("created_at"),
        updated_at: r.get("updated_at"),
    }
}

pub async fn find_order_by_idempotency(
    pool: &PgPool,
    idempotency_key: Uuid,
) -> anyhow::Result<Option<Order>> {
    let row = sqlx::query("SELECT * FROM orders WHERE idempotency_key = $1")
        .bind(idempotency_key)
        .fetch_optional(pool)
        .await?;
    Ok(row.as_ref().map(row_to_order))
}

/// Atomically lock account row (`FOR UPDATE`), verify buying power, block margin, and persist OPEN order.
pub async fn reserve_order_margin(
    pool: &PgPool,
    order: &Order,
    reserved_margin: Decimal,
) -> anyhow::Result<()> {
    let mut tx = pool.begin().await?;

    let row = sqlx::query(
        "SELECT available_cash, blocked_margin FROM trading_accounts WHERE id = $1 FOR UPDATE",
    )
    .bind(order.account_id)
    .fetch_one(&mut *tx)
    .await?;

    let available_cash: Decimal = row.get("available_cash");
    let blocked_margin: Decimal = row.get("blocked_margin");

    if available_cash < reserved_margin {
        anyhow::bail!(
            "insufficient available cash in DB lock: required {reserved_margin}, available {available_cash}"
        );
    }

    let new_cash = available_cash - reserved_margin;
    let new_blocked = blocked_margin + reserved_margin;

    sqlx::query(
        "UPDATE trading_accounts SET available_cash = $1, blocked_margin = $2, updated_at = NOW() WHERE id = $3",
    )
    .bind(new_cash)
    .bind(new_blocked)
    .bind(order.account_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO orders (id, account_id, symbol_id, idempotency_key, side, order_type, product_type, qty, filled_qty, limit_price, trigger_price, time_in_force, post_only, reduce_only, trail_offset, trail_is_percent, high_water_mark, disclosed_qty, parent_order_id, oco_group_id, leg_role, leverage, status, reserved_margin, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25)
        "#,
    )
    .bind(order.id)
    .bind(order.account_id)
    .bind(order.symbol_id.0 as i32)
    .bind(order.idempotency_key)
    .bind(side_str(order.side))
    .bind(order_type_str(order.order_type))
    .bind(product_type_str(order.product_type))
    .bind(order.qty)
    .bind(order.limit_price)
    .bind(order.trigger_price)
    .bind(tif_str(order.time_in_force))
    .bind(order.post_only)
    .bind(order.reduce_only)
    .bind(order.trail_offset)
    .bind(order.trail_is_percent)
    .bind(order.high_water_mark)
    .bind(order.disclosed_qty)
    .bind(order.parent_order_id)
    .bind(order.oco_group_id)
    .bind(&order.leg_role)
    .bind(order.leverage)
    .bind(status_str(OrderStatus::Open))
    .bind(reserved_margin)
    .bind(order.created_at)
    .bind(order.updated_at)
    .execute(&mut *tx)
    .await?;

    if reserved_margin > Decimal::ZERO {
        sqlx::query(
            "INSERT INTO ledger_entries (account_id, ref_order_id, entry_type, amount, balance_after) VALUES ($1, $2, 'MARGIN_BLOCK', $3, $4)",
        )
        .bind(order.account_id)
        .bind(order.id)
        .bind(-reserved_margin)
        .bind(new_cash)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;
    Ok(())
}

/// Cancel an OPEN order in Postgres and release any reserved margin.
pub async fn cancel_order_db(pool: &PgPool, order_id: Uuid) -> anyhow::Result<Option<Order>> {
    let mut tx = pool.begin().await?;

    let Some(ord_row) = sqlx::query("SELECT * FROM orders WHERE id = $1 FOR UPDATE")
        .bind(order_id)
        .fetch_optional(&mut *tx)
        .await?
    else {
        return Ok(None);
    };

    let status: String = ord_row.get("status");
    if status != "OPEN" && status != "PARTIALLY_FILLED" {
        return Ok(None);
    }

    let account_id: Uuid = ord_row.get("account_id");
    let reserved_margin: Decimal = ord_row.get("reserved_margin");

    let acc_row = sqlx::query(
        "SELECT available_cash, blocked_margin FROM trading_accounts WHERE id = $1 FOR UPDATE",
    )
    .bind(account_id)
    .fetch_one(&mut *tx)
    .await?;

    let cash: Decimal = acc_row.get("available_cash");
    let blocked: Decimal = acc_row.get("blocked_margin");
    let new_cash = cash + reserved_margin;
    let new_blocked = (blocked - reserved_margin).max(Decimal::ZERO);

    sqlx::query(
        "UPDATE trading_accounts SET available_cash = $1, blocked_margin = $2, updated_at = NOW() WHERE id = $3",
    )
    .bind(new_cash)
    .bind(new_blocked)
    .bind(account_id)
    .execute(&mut *tx)
    .await?;

    let updated = sqlx::query(
        "UPDATE orders SET status = 'CANCELLED', reserved_margin = 0, updated_at = NOW() WHERE id = $1 RETURNING *",
    )
    .bind(order_id)
    .fetch_one(&mut *tx)
    .await?;

    if reserved_margin > Decimal::ZERO {
        sqlx::query(
            "INSERT INTO ledger_entries (account_id, ref_order_id, entry_type, amount, balance_after) VALUES ($1, $2, 'MARGIN_RELEASE', $3, $4)",
        )
        .bind(account_id)
        .bind(order_id)
        .bind(reserved_margin)
        .bind(new_cash)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;
    Ok(Some(row_to_order(&updated)))
}

/// Modify an open/partially-filled order in Postgres, adjusting reserved margin by delta.
/// Returns `(updated_order, previous_reserved_margin)` so callers can revert on engine failure.
pub async fn modify_order_db(
    pool: &PgPool,
    order_id: Uuid,
    new_qty: Decimal,
    new_limit_price: Option<Decimal>,
    new_trigger_price: Option<Decimal>,
    new_reserved_margin: Decimal,
) -> anyhow::Result<(Order, Decimal)> {
    let mut tx = pool.begin().await?;

    let ord_row = sqlx::query("SELECT * FROM orders WHERE id = $1 FOR UPDATE")
        .bind(order_id)
        .fetch_one(&mut *tx)
        .await?;

    let status: String = ord_row.get("status");
    if status != "OPEN" && status != "PARTIALLY_FILLED" {
        anyhow::bail!("cannot modify order in status {status}");
    }

    let account_id: Uuid = ord_row.get("account_id");
    let old_reserved: Decimal = ord_row.get("reserved_margin");
    let delta = new_reserved_margin - old_reserved;

    if delta != Decimal::ZERO {
        let acc_row = sqlx::query(
            "SELECT available_cash, blocked_margin FROM trading_accounts WHERE id = $1 FOR UPDATE",
        )
        .bind(account_id)
        .fetch_one(&mut *tx)
        .await?;
        let cash: Decimal = acc_row.get("available_cash");
        let blocked: Decimal = acc_row.get("blocked_margin");

        if delta > Decimal::ZERO && cash < delta {
            anyhow::bail!("insufficient available cash for order modification: need extra {delta}");
        }

        let new_cash = cash - delta;
        let new_blocked = (blocked + delta).max(Decimal::ZERO);

        sqlx::query(
            "UPDATE trading_accounts SET available_cash = $1, blocked_margin = $2, updated_at = NOW() WHERE id = $3",
        )
        .bind(new_cash)
        .bind(new_blocked)
        .bind(account_id)
        .execute(&mut *tx)
        .await?;

        let entry_type = if delta > Decimal::ZERO {
            "MARGIN_BLOCK"
        } else {
            "MARGIN_RELEASE"
        };
        sqlx::query(
            "INSERT INTO ledger_entries (account_id, ref_order_id, entry_type, amount, balance_after) VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(account_id)
        .bind(order_id)
        .bind(entry_type)
        .bind(-delta)
        .bind(new_cash)
        .execute(&mut *tx)
        .await?;
    }

    let updated = sqlx::query(
        r#"
        UPDATE orders
        SET qty = $1, limit_price = $2, trigger_price = $3, reserved_margin = $4, updated_at = NOW()
        WHERE id = $5
        RETURNING *
        "#,
    )
    .bind(new_qty)
    .bind(new_limit_price)
    .bind(new_trigger_price)
    .bind(new_reserved_margin)
    .bind(order_id)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok((row_to_order(&updated), old_reserved))
}

pub async fn cancel_all_orders_db(
    pool: &PgPool,
    account_id: Uuid,
    symbol_id: Option<i32>,
) -> anyhow::Result<Vec<Order>> {
    let rows = match symbol_id {
        Some(sid) => {
            sqlx::query(
                "SELECT id FROM orders WHERE account_id = $1 AND symbol_id = $2 AND status IN ('OPEN', 'PARTIALLY_FILLED')",
            )
            .bind(account_id)
            .bind(sid)
            .fetch_all(pool)
            .await?
        }
        None => {
            sqlx::query(
                "SELECT id FROM orders WHERE account_id = $1 AND status IN ('OPEN', 'PARTIALLY_FILLED')",
            )
            .bind(account_id)
            .fetch_all(pool)
            .await?
        }
    };

    let mut cancelled = Vec::with_capacity(rows.len());
    for r in rows {
        let oid: Uuid = r.get("id");
        if let Some(ord) = cancel_order_db(pool, oid).await? {
            cancelled.push(ord);
        }
    }
    Ok(cancelled)
}

pub async fn cancel_oco_siblings_db(
    pool: &PgPool,
    oco_group_id: Uuid,
    filled_order_id: Uuid,
) -> anyhow::Result<Vec<Order>> {
    let rows = sqlx::query(
        "SELECT id FROM orders WHERE oco_group_id = $1 AND id <> $2 AND status IN ('OPEN', 'PARTIALLY_FILLED')",
    )
    .bind(oco_group_id)
    .bind(filled_order_id)
    .fetch_all(pool)
    .await?;

    let mut cancelled = Vec::with_capacity(rows.len());
    for r in rows {
        let oid: Uuid = r.get("id");
        if let Some(ord) = cancel_order_db(pool, oid).await? {
            cancelled.push(ord);
        }
    }
    Ok(cancelled)
}

pub async fn cancel_day_orders_for_exchanges(
    pool: &PgPool,
    exchanges: &[&str],
) -> anyhow::Result<Vec<Order>> {
    let ex_list: Vec<String> = exchanges.iter().map(|s| (*s).to_string()).collect();
    let rows = sqlx::query(
        r#"
        SELECT o.id FROM orders o
        JOIN instruments i ON i.symbol_id = o.symbol_id
        WHERE o.time_in_force = 'DAY'
          AND o.status IN ('OPEN', 'PARTIALLY_FILLED')
          AND i.exchange = ANY($1)
        "#,
    )
    .bind(&ex_list)
    .fetch_all(pool)
    .await?;

    let mut cancelled = Vec::with_capacity(rows.len());
    for r in rows {
        let oid: Uuid = r.get("id");
        if let Some(ord) = cancel_order_db(pool, oid).await? {
            cancelled.push(ord);
        }
    }
    Ok(cancelled)
}

pub async fn get_order(pool: &PgPool, order_id: Uuid) -> anyhow::Result<Option<Order>> {
    let row = sqlx::query("SELECT * FROM orders WHERE id = $1")
        .bind(order_id)
        .fetch_optional(pool)
        .await?;
    Ok(row.as_ref().map(row_to_order))
}

pub async fn list_all_open_orders(pool: &PgPool) -> anyhow::Result<Vec<Order>> {
    let rows = sqlx::query(
        "SELECT * FROM orders WHERE status IN ('OPEN', 'PARTIALLY_FILLED') ORDER BY created_at ASC",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.iter().map(row_to_order).collect())
}

pub async fn list_orders(pool: &PgPool, account_id: Option<Uuid>) -> anyhow::Result<Vec<Order>> {
    let rows = match account_id {
        Some(aid) => {
            sqlx::query("SELECT * FROM orders WHERE account_id = $1 ORDER BY created_at DESC LIMIT 100")
                .bind(aid)
                .fetch_all(pool)
                .await?
        }
        None => {
            sqlx::query("SELECT * FROM orders ORDER BY created_at DESC LIMIT 100")
                .fetch_all(pool)
                .await?
        }
    };
    Ok(rows.iter().map(row_to_order).collect())
}
