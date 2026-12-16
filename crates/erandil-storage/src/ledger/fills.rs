use super::{parse_side, product_type_str, side_str};
use erandil_domain::{Fill, Order, OrderStatus, Side, SymbolId, TimeInForce};
use rust_decimal::Decimal;
use sqlx::{PgPool, Row};
use uuid::Uuid;

/// Atomically settle a Fill inside PostgreSQL: release reserved margin, update order/position/account, append ledger + outbox.
pub async fn settle_fill(pool: &PgPool, order: &Order, fill: &Fill) -> anyhow::Result<()> {
    let mut tx = pool.begin().await?;

    let ord_row = sqlx::query("SELECT status, reserved_margin FROM orders WHERE id = $1 FOR UPDATE")
        .bind(order.id)
        .fetch_one(&mut *tx)
        .await?;

    let current_status: String = ord_row.get("status");
    if current_status == "FILLED" || current_status == "CANCELLED" {
        return Ok(());
    }
    let reserved_margin: Decimal = ord_row.get("reserved_margin");
    let remaining_before = (order.qty - (order.filled_qty - fill.qty)).max(Decimal::ZERO);
    let release_margin = if order.status == OrderStatus::PartiallyFilled
        && order.time_in_force != TimeInForce::Ioc
        && remaining_before > Decimal::ZERO
    {
        ((reserved_margin * fill.qty) / remaining_before)
            .round_dp(8)
            .min(reserved_margin)
    } else {
        reserved_margin
    };
    let remaining_reserved = (reserved_margin - release_margin).max(Decimal::ZERO);
    let next_status = if order.status == OrderStatus::PartiallyFilled {
        "PARTIALLY_FILLED"
    } else {
        "FILLED"
    };

    let acc_row = sqlx::query(
        "SELECT available_cash, blocked_margin FROM trading_accounts WHERE id = $1 FOR UPDATE",
    )
    .bind(order.account_id)
    .fetch_one(&mut *tx)
    .await?;

    let mut cash: Decimal = acc_row.get("available_cash");
    let blocked: Decimal = acc_row.get("blocked_margin");

    sqlx::query(
        "UPDATE orders SET status = $1, filled_qty = $2, avg_fill_price = $3, reserved_margin = $4, updated_at = NOW() WHERE id = $5",
    )
    .bind(next_status)
    .bind(order.filled_qty)
    .bind(order.avg_fill_price)
    .bind(remaining_reserved)
    .bind(order.id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO fills (id, order_id, account_id, symbol_id, side, qty, price, brokerage, exchange_fee, taxes, executed_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        "#,
    )
    .bind(fill.id)
    .bind(fill.order_id)
    .bind(fill.account_id)
    .bind(fill.symbol_id.0 as i32)
    .bind(side_str(fill.side))
    .bind(fill.qty)
    .bind(fill.price)
    .bind(fill.brokerage)
    .bind(fill.exchange_fee)
    .bind(fill.taxes)
    .bind(fill.executed_at)
    .execute(&mut *tx)
    .await?;

    let pos_row = sqlx::query(
        "SELECT net_qty, avg_entry_price, realized_pnl FROM positions WHERE account_id = $1 AND symbol_id = $2 AND product_type = $3 FOR UPDATE",
    )
    .bind(order.account_id)
    .bind(order.symbol_id.0 as i32)
    .bind(product_type_str(order.product_type))
    .fetch_optional(&mut *tx)
    .await?;

    let (old_qty, old_avg, old_pnl) = pos_row
        .map(|r| {
            (
                r.get::<Decimal, _>("net_qty"),
                r.get::<Decimal, _>("avg_entry_price"),
                r.get::<Decimal, _>("realized_pnl"),
            )
        })
        .unwrap_or((Decimal::ZERO, Decimal::ZERO, Decimal::ZERO));

    let (new_qty, new_avg, new_pnl) = match fill.side {
        Side::Buy => {
            if old_qty >= Decimal::ZERO {
                let nq = old_qty + fill.qty;
                let avg = if nq > Decimal::ZERO {
                    ((old_qty * old_avg) + (fill.qty * fill.price)) / nq
                } else {
                    Decimal::ZERO
                };
                (nq, avg.round_dp(8), old_pnl)
            } else {
                // Covering a short position (old_qty < 0)
                let cover_qty = fill.qty.min(-old_qty);
                let realized = ((old_avg - fill.price) * cover_qty).round_dp(8);
                let nq = old_qty + fill.qty;
                let avg = if nq < Decimal::ZERO {
                    old_avg
                } else if nq > Decimal::ZERO {
                    fill.price
                } else {
                    Decimal::ZERO
                };
                (nq, avg.round_dp(8), old_pnl + realized)
            }
        }
        Side::Sell => {
            if old_qty <= Decimal::ZERO {
                // Opening or adding to a short position
                let nq = old_qty - fill.qty;
                let abs_nq = -nq;
                let avg = if abs_nq > Decimal::ZERO {
                    (((-old_qty) * old_avg) + (fill.qty * fill.price)) / abs_nq
                } else {
                    Decimal::ZERO
                };
                (nq, avg.round_dp(8), old_pnl)
            } else {
                // Closing a long position (old_qty > 0)
                let close_qty = fill.qty.min(old_qty);
                let realized = ((fill.price - old_avg) * close_qty).round_dp(8);
                let nq = old_qty - fill.qty;
                let avg = if nq > Decimal::ZERO {
                    old_avg
                } else if nq < Decimal::ZERO {
                    fill.price
                } else {
                    Decimal::ZERO
                };
                (nq, avg.round_dp(8), old_pnl + realized)
            }
        }
    };

    sqlx::query(
        r#"
        INSERT INTO positions (account_id, symbol_id, product_type, net_qty, avg_entry_price, realized_pnl, blocked_margin, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, 0, NOW())
        ON CONFLICT (account_id, symbol_id, product_type) DO UPDATE SET
            net_qty = EXCLUDED.net_qty,
            avg_entry_price = EXCLUDED.avg_entry_price,
            realized_pnl = EXCLUDED.realized_pnl,
            updated_at = NOW()
        "#,
    )
    .bind(order.account_id)
    .bind(order.symbol_id.0 as i32)
    .bind(product_type_str(order.product_type))
    .bind(new_qty)
    .bind(new_avg)
    .bind(new_pnl)
    .execute(&mut *tx)
    .await?;

    let new_blocked = (blocked - release_margin).max(Decimal::ZERO);
    if release_margin > Decimal::ZERO {
        cash += release_margin;
        sqlx::query(
            "INSERT INTO ledger_entries (account_id, ref_order_id, ref_fill_id, entry_type, amount, balance_after) VALUES ($1, $2, $3, 'MARGIN_RELEASE', $4, $5)",
        )
        .bind(order.account_id)
        .bind(order.id)
        .bind(fill.id)
        .bind(release_margin)
        .bind(cash)
        .execute(&mut *tx)
        .await?;
    }

    let notional = (fill.qty * fill.price).round_dp(8);
    let (fill_signed, entry_type) = match fill.side {
        Side::Buy => (-notional, "FILL_DEBIT"),
        Side::Sell => (notional, "FILL_CREDIT"),
    };
    cash += fill_signed;
    sqlx::query(
        "INSERT INTO ledger_entries (account_id, ref_order_id, ref_fill_id, entry_type, amount, balance_after) VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(order.account_id)
    .bind(order.id)
    .bind(fill.id)
    .bind(entry_type)
    .bind(fill_signed)
    .bind(cash)
    .execute(&mut *tx)
    .await?;

    let total_fee = fill.brokerage + fill.exchange_fee + fill.taxes;
    if total_fee > Decimal::ZERO {
        cash -= total_fee;
        sqlx::query(
            "INSERT INTO ledger_entries (account_id, ref_order_id, ref_fill_id, entry_type, amount, balance_after) VALUES ($1, $2, $3, 'FEE', $4, $5)",
        )
        .bind(order.account_id)
        .bind(order.id)
        .bind(fill.id)
        .bind(-total_fee)
        .bind(cash)
        .execute(&mut *tx)
        .await?;
    }

    sqlx::query(
        "UPDATE trading_accounts SET available_cash = $1, blocked_margin = $2, updated_at = NOW() WHERE id = $3",
    )
    .bind(cash)
    .bind(new_blocked)
    .bind(order.account_id)
    .execute(&mut *tx)
    .await?;

    let outbox_payload = serde_json::json!({
        "order_id": order.id,
        "fill_id": fill.id,
        "account_id": order.account_id,
        "symbol_id": order.symbol_id.0,
        "price": fill.price,
        "qty": fill.qty
    });
    sqlx::query(
        "INSERT INTO outbox_events (aggregate_type, aggregate_id, payload) VALUES ('FILL', $1, $2)",
    )
    .bind(fill.id.to_string())
    .bind(outbox_payload)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(())
}

pub async fn list_fills(pool: &PgPool, account_id: Option<Uuid>) -> anyhow::Result<Vec<Fill>> {
    let rows = match account_id {
        Some(aid) => {
            sqlx::query("SELECT * FROM fills WHERE account_id = $1 ORDER BY executed_at DESC LIMIT 100")
                .bind(aid)
                .fetch_all(pool)
                .await?
        }
        None => {
            sqlx::query("SELECT * FROM fills ORDER BY executed_at DESC LIMIT 100")
                .fetch_all(pool)
                .await?
        }
    };

    Ok(rows
        .into_iter()
        .map(|r| Fill {
            id: r.get("id"),
            order_id: r.get("order_id"),
            account_id: r.get("account_id"),
            symbol_id: SymbolId(r.get::<i32, _>("symbol_id") as u32),
            side: parse_side(r.get("side")),
            qty: r.get("qty"),
            price: r.get("price"),
            brokerage: r.get("brokerage"),
            exchange_fee: r.get("exchange_fee"),
            taxes: r.get("taxes"),
            executed_at: r.get("executed_at"),
        })
        .collect())
}

pub async fn list_fills_chronological(pool: &PgPool, account_id: Uuid) -> anyhow::Result<Vec<Fill>> {
    let rows = sqlx::query(
        "SELECT * FROM fills WHERE account_id = $1 ORDER BY executed_at ASC LIMIT 5000",
    )
    .bind(account_id)
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| Fill {
            id: r.get("id"),
            order_id: r.get("order_id"),
            account_id: r.get("account_id"),
            symbol_id: SymbolId(r.get::<i32, _>("symbol_id") as u32),
            side: parse_side(r.get("side")),
            qty: r.get("qty"),
            price: r.get("price"),
            brokerage: r.get("brokerage"),
            exchange_fee: r.get("exchange_fee"),
            taxes: r.get("taxes"),
            executed_at: r.get("executed_at"),
        })
        .collect())
}

/// Settle expired Options & Futures positions (expiry <= CURRENT_DATE) at intrinsic / spot value.
pub async fn settle_expired_derivatives_db(
    pool: &PgPool,
    spot_prices: &std::collections::HashMap<u32, Decimal>,
) -> anyhow::Result<usize> {
    let rows = sqlx::query(
        r#"
        SELECT p.account_id, p.symbol_id, p.product_type, p.net_qty, p.avg_entry_price, p.realized_pnl,
               i.asset_class, i.strike, i.option_type, i.expiry
        FROM positions p
        JOIN instruments i ON i.symbol_id = p.symbol_id
        WHERE p.net_qty <> 0
          AND i.asset_class IN ('OPTION', 'FUTURE')
          AND i.expiry IS NOT NULL
          AND i.expiry <= CURRENT_DATE
        "#,
    )
    .fetch_all(pool)
    .await?;

    let mut settled_count = 0usize;
    for r in rows {
        let account_id: Uuid = r.get("account_id");
        let symbol_id: i32 = r.get("symbol_id");
        let product_type: String = r.get("product_type");
        let net_qty: Decimal = r.get("net_qty");
        let avg_entry: Decimal = r.get("avg_entry_price");
        let old_pnl: Decimal = r.get("realized_pnl");
        let asset_class: String = r.get("asset_class");
        let strike: Option<Decimal> = r.get("strike");
        let option_type: Option<String> = r.get("option_type");

        let spot = spot_prices
            .get(&(symbol_id as u32))
            .copied()
            .unwrap_or(avg_entry);

        let settlement_price = if asset_class == "OPTION" {
            let k = strike.unwrap_or(spot);
            match option_type.as_deref().map(str::trim) {
                Some("CE") => (spot - k).max(Decimal::ZERO),
                Some("PE") => (k - spot).max(Decimal::ZERO),
                _ => Decimal::ZERO,
            }
        } else {
            spot
        };

        let cash_delta = (net_qty * settlement_price).round_dp(8);
        let pnl_delta = ((settlement_price - avg_entry) * net_qty).round_dp(8);

        let mut tx = pool.begin().await?;
        let acc_row = sqlx::query("SELECT available_cash FROM trading_accounts WHERE id = $1 FOR UPDATE")
            .bind(account_id)
            .fetch_one(&mut *tx)
            .await?;
        let cash: Decimal = acc_row.get("available_cash");
        let new_cash = cash + cash_delta;

        sqlx::query("UPDATE trading_accounts SET available_cash = $1, updated_at = NOW() WHERE id = $2")
            .bind(new_cash)
            .bind(account_id)
            .execute(&mut *tx)
            .await?;

        sqlx::query(
            "UPDATE positions SET net_qty = 0, avg_entry_price = 0, realized_pnl = $1, updated_at = NOW() WHERE account_id = $2 AND symbol_id = $3 AND product_type = $4",
        )
        .bind(old_pnl + pnl_delta)
        .bind(account_id)
        .bind(symbol_id)
        .bind(&product_type)
        .execute(&mut *tx)
        .await?;

        sqlx::query(
            "INSERT INTO ledger_entries (account_id, entry_type, amount, balance_after) VALUES ($1, 'EXPIRY_SETTLEMENT', $2, $3)",
        )
        .bind(account_id)
        .bind(cash_delta)
        .bind(new_cash)
        .execute(&mut *tx)
        .await?;

        tx.commit().await?;
        settled_count += 1;
    }

    Ok(settled_count)
}

pub async fn fetch_unpublished_outbox(
    pool: &PgPool,
    limit: i64,
) -> anyhow::Result<Vec<(i64, serde_json::Value)>> {
    let rows = sqlx::query(
        "SELECT id, payload FROM outbox_events WHERE published = FALSE ORDER BY id ASC LIMIT $1",
    )
    .bind(limit)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| (r.get("id"), r.get("payload")))
        .collect())
}

pub async fn mark_outbox_published(pool: &PgPool, ids: &[i64]) -> anyhow::Result<()> {
    if ids.is_empty() {
        return Ok(());
    }
    sqlx::query("UPDATE outbox_events SET published = TRUE WHERE id = ANY($1)")
        .bind(ids)
        .execute(pool)
        .await?;
    Ok(())
}
