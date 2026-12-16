use chrono::{DateTime, NaiveDate, Utc};
use erandil_domain::{
    AssetClass, Exchange, Fill, GttRule, Instrument, LedgerEntry, OptionType, Order, OrderStatus,
    OrderType, Position, ProductType, Side, SymbolId, TimeInForce, TradingAccount,
};
use rust_decimal::Decimal;
use rust_decimal_macros::dec;
use sqlx::{PgPool, Row};
use uuid::Uuid;

fn parse_exchange(s: &str) -> Exchange {
    match s {
        "NSE" => Exchange::Nse,
        "NFO" => Exchange::Nfo,
        "BSE" => Exchange::Bse,
        "NASDAQ" => Exchange::Nasdaq,
        "NYSE" => Exchange::Nyse,
        _ => Exchange::Binance,
    }
}

fn parse_asset_class(s: &str) -> AssetClass {
    match s {
        "EQUITY" => AssetClass::Equity,
        "FUTURE" => AssetClass::Future,
        "OPTION" => AssetClass::Option,
        _ => AssetClass::Crypto,
    }
}

fn parse_side(s: &str) -> Side {
    if s == "SELL" { Side::Sell } else { Side::Buy }
}

fn side_str(s: Side) -> &'static str {
    match s {
        Side::Buy => "BUY",
        Side::Sell => "SELL",
    }
}

fn order_type_str(t: OrderType) -> &'static str {
    match t {
        OrderType::Market => "MARKET",
        OrderType::Limit => "LIMIT",
        OrderType::Sl => "SL",
        OrderType::SlM => "SL_M",
        OrderType::TrailingSl => "TRAILING_SL",
    }
}

fn parse_order_type(s: &str) -> OrderType {
    match s {
        "LIMIT" => OrderType::Limit,
        "SL" => OrderType::Sl,
        "SL_M" => OrderType::SlM,
        "TRAILING_SL" => OrderType::TrailingSl,
        _ => OrderType::Market,
    }
}

fn product_type_str(p: ProductType) -> &'static str {
    match p {
        ProductType::Cnc => "CNC",
        ProductType::Mis => "MIS",
        ProductType::Nrml => "NRML",
        ProductType::Spot => "SPOT",
        ProductType::Perp => "PERP",
    }
}

fn parse_product_type(s: &str) -> ProductType {
    match s {
        "CNC" => ProductType::Cnc,
        "MIS" => ProductType::Mis,
        "NRML" => ProductType::Nrml,
        "PERP" => ProductType::Perp,
        _ => ProductType::Spot,
    }
}

fn status_str(st: OrderStatus) -> &'static str {
    match st {
        OrderStatus::PendingRms => "PENDING_RMS",
        OrderStatus::Open => "OPEN",
        OrderStatus::PartiallyFilled => "PARTIALLY_FILLED",
        OrderStatus::Filled => "FILLED",
        OrderStatus::Cancelled => "CANCELLED",
        OrderStatus::Rejected => "REJECTED",
    }
}

fn parse_status(s: &str) -> OrderStatus {
    match s {
        "PENDING_RMS" => OrderStatus::PendingRms,
        "OPEN" => OrderStatus::Open,
        "PARTIALLY_FILLED" => OrderStatus::PartiallyFilled,
        "FILLED" => OrderStatus::Filled,
        "CANCELLED" => OrderStatus::Cancelled,
        _ => OrderStatus::Rejected,
    }
}

fn tif_str(t: TimeInForce) -> &'static str {
    match t {
        TimeInForce::Day => "DAY",
        TimeInForce::Ioc => "IOC",
        TimeInForce::Fok => "FOK",
        TimeInForce::Gtc => "GTC",
    }
}

fn parse_tif(s: &str) -> TimeInForce {
    match s {
        "IOC" => TimeInForce::Ioc,
        "FOK" => TimeInForce::Fok,
        "GTC" => TimeInForce::Gtc,
        _ => TimeInForce::Day,
    }
}

/// Ensure default paper trading accounts (USDT + INR) exist for Stage 2 & Stage 3 testing.
pub async fn ensure_demo_account(pool: &PgPool) -> anyhow::Result<TradingAccount> {
    let mut tx = pool.begin().await?;
    let user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO users (email, password_hash) VALUES ('trader@erandil.local', 'demo-hash') ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id",
    )
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;

    for mode in ["LIVE_PAPER", "REPLAY_SANDBOX"] {
        for (currency, initial) in [
            ("USDT", dec!(100000.00000000)),
            ("INR", dec!(1000000.00000000)),
            ("USD", dec!(100000.00000000)),
        ] {
            let exists: Option<Uuid> = sqlx::query_scalar(
                "SELECT id FROM trading_accounts WHERE user_id = $1 AND mode = $2 AND currency = $3 LIMIT 1",
            )
            .bind(user_id)
            .bind(mode)
            .bind(currency)
            .fetch_optional(pool)
            .await?;

            if exists.is_none() {
                let mut tx = pool.begin().await?;
                let acc_id: Uuid = sqlx::query_scalar(
                    r#"
                    INSERT INTO trading_accounts (user_id, mode, currency, initial_capital, available_cash, blocked_margin)
                    VALUES ($1, $2, $3, $4, $4, 0)
                    RETURNING id
                    "#,
                )
                .bind(user_id)
                .bind(mode)
                .bind(currency)
                .bind(initial)
                .fetch_one(&mut *tx)
                .await?;

                sqlx::query(
                    "INSERT INTO ledger_entries (account_id, entry_type, amount, balance_after) VALUES ($1, 'DEPOSIT', $2, $2)",
                )
                .bind(acc_id)
                .bind(initial)
                .execute(&mut *tx)
                .await?;
                tx.commit().await?;
            }
        }
    }

    let row = sqlx::query(
        "SELECT id, user_id, mode, currency, initial_capital, available_cash, blocked_margin, updated_at FROM trading_accounts WHERE user_id = $1 ORDER BY currency ASC LIMIT 1",
    )
    .bind(user_id)
    .fetch_one(pool)
    .await?;

    Ok(TradingAccount {
        id: row.get("id"),
        user_id: row.get("user_id"),
        mode: row.get("mode"),
        currency: row.get("currency"),
        initial_capital: row.get("initial_capital"),
        available_cash: row.get("available_cash"),
        blocked_margin: row.get("blocked_margin"),
        updated_at: row.get("updated_at"),
    })
}

pub async fn list_accounts(pool: &PgPool) -> anyhow::Result<Vec<TradingAccount>> {
    let rows = sqlx::query(
        "SELECT id, user_id, mode, currency, initial_capital, available_cash, blocked_margin, updated_at FROM trading_accounts ORDER BY updated_at DESC",
    )
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|row| TradingAccount {
            id: row.get("id"),
            user_id: row.get("user_id"),
            mode: row.get("mode"),
            currency: row.get("currency"),
            initial_capital: row.get("initial_capital"),
            available_cash: row.get("available_cash"),
            blocked_margin: row.get("blocked_margin"),
            updated_at: row.get("updated_at"),
        })
        .collect())
}

pub async fn list_accounts_for_user(
    pool: &PgPool,
    user_id: Uuid,
) -> anyhow::Result<Vec<TradingAccount>> {
    let rows = sqlx::query(
        "SELECT id, user_id, mode, currency, initial_capital, available_cash, blocked_margin, updated_at FROM trading_accounts WHERE user_id = $1 ORDER BY mode ASC, currency ASC",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|row| TradingAccount {
            id: row.get("id"),
            user_id: row.get("user_id"),
            mode: row.get("mode"),
            currency: row.get("currency"),
            initial_capital: row.get("initial_capital"),
            available_cash: row.get("available_cash"),
            blocked_margin: row.get("blocked_margin"),
            updated_at: row.get("updated_at"),
        })
        .collect())
}

pub async fn get_account(pool: &PgPool, account_id: Uuid) -> anyhow::Result<Option<TradingAccount>> {
    let row = sqlx::query(
        "SELECT id, user_id, mode, currency, initial_capital, available_cash, blocked_margin, updated_at FROM trading_accounts WHERE id = $1",
    )
    .bind(account_id)
    .fetch_optional(pool)
    .await?;

    Ok(row.map(|row| TradingAccount {
        id: row.get("id"),
        user_id: row.get("user_id"),
        mode: row.get("mode"),
        currency: row.get("currency"),
        initial_capital: row.get("initial_capital"),
        available_cash: row.get("available_cash"),
        blocked_margin: row.get("blocked_margin"),
        updated_at: row.get("updated_at"),
    }))
}

pub async fn get_instrument(pool: &PgPool, symbol_id: SymbolId) -> anyhow::Result<Option<Instrument>> {
    let row = sqlx::query(
        "SELECT symbol_id, instrument_key, exchange, symbol, asset_class, lot_size, tick_size, expiry, strike, option_type FROM instruments WHERE symbol_id = $1",
    )
    .bind(symbol_id.0 as i32)
    .fetch_optional(pool)
    .await?;

    Ok(row.map(|r| {
        let opt: Option<String> = r.get("option_type");
        Instrument {
            symbol_id: SymbolId(r.get::<i32, _>("symbol_id") as u32),
            instrument_key: r.get("instrument_key"),
            exchange: parse_exchange(r.get("exchange")),
            symbol: r.get("symbol"),
            asset_class: parse_asset_class(r.get("asset_class")),
            lot_size: r.get("lot_size"),
            tick_size: r.get("tick_size"),
            expiry: r.get::<Option<NaiveDate>, _>("expiry"),
            strike: r.get("strike"),
            option_type: opt.and_then(|v| match v.trim() {
                "CE" => Some(OptionType::Ce),
                "PE" => Some(OptionType::Pe),
                _ => None,
            }),
        }
    }))
}

pub async fn get_position_qty(
    pool: &PgPool,
    account_id: Uuid,
    symbol_id: SymbolId,
    product_type: ProductType,
) -> anyhow::Result<Decimal> {
    let qty: Option<Decimal> = sqlx::query_scalar(
        "SELECT net_qty FROM positions WHERE account_id = $1 AND symbol_id = $2 AND product_type = $3",
    )
    .bind(account_id)
    .bind(symbol_id.0 as i32)
    .bind(product_type_str(product_type))
    .fetch_optional(pool)
    .await?;

    Ok(qty.unwrap_or(Decimal::ZERO))
}

fn row_to_order(r: &sqlx::postgres::PgRow) -> Order {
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
        INSERT INTO orders (id, account_id, symbol_id, idempotency_key, side, order_type, product_type, qty, filled_qty, limit_price, trigger_price, time_in_force, post_only, reduce_only, trail_offset, trail_is_percent, high_water_mark, disclosed_qty, parent_order_id, oco_group_id, leg_role, status, reserved_margin, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)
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

/// Atomically settle a Fill inside PostgreSQL: release reserved margin, update order/position/account, append ledger + outbox.
pub async fn settle_fill(pool: &PgPool, order: &Order, fill: &Fill) -> anyhow::Result<()> {
    let mut tx = pool.begin().await?;

    let ord_row = sqlx::query(
        "SELECT status, reserved_margin FROM orders WHERE id = $1 FOR UPDATE",
    )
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

    // 1. Update order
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

    // 2. Insert immutable fill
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

    // 3. Upsert position & compute realized PnL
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
            let nq = old_qty + fill.qty;
            let avg = if nq > Decimal::ZERO {
                ((old_qty * old_avg) + (fill.qty * fill.price)) / nq
            } else {
                Decimal::ZERO
            };
            (nq, avg.round_dp(8), old_pnl)
        }
        Side::Sell => {
            let realized = ((fill.price - old_avg) * fill.qty).round_dp(8);
            let nq = old_qty - fill.qty;
            let avg = if nq > Decimal::ZERO {
                old_avg
            } else {
                Decimal::ZERO
            };
            (nq, avg, old_pnl + realized)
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

    // 4. Release reserved margin and settle fill cash + fees in ledger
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

/// Cancel all OPEN/PARTIALLY_FILLED orders for an account (optionally filtered by symbol_id) and release all margin.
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

pub async fn list_positions(pool: &PgPool, account_id: Option<Uuid>) -> anyhow::Result<Vec<Position>> {
    let rows = match account_id {
        Some(aid) => {
            sqlx::query("SELECT * FROM positions WHERE account_id = $1 ORDER BY updated_at DESC")
                .bind(aid)
                .fetch_all(pool)
                .await?
        }
        None => {
            sqlx::query("SELECT * FROM positions ORDER BY updated_at DESC")
                .fetch_all(pool)
                .await?
        }
    };

    Ok(rows
        .into_iter()
        .map(|r| Position {
            account_id: r.get("account_id"),
            symbol_id: SymbolId(r.get::<i32, _>("symbol_id") as u32),
            product_type: parse_product_type(r.get("product_type")),
            net_qty: r.get("net_qty"),
            avg_entry_price: r.get("avg_entry_price"),
            realized_pnl: r.get("realized_pnl"),
            blocked_margin: r.get("blocked_margin"),
            updated_at: r.get("updated_at"),
        })
        .collect())
}

pub async fn list_ledger(pool: &PgPool, account_id: Uuid) -> anyhow::Result<Vec<LedgerEntry>> {
    let rows = sqlx::query(
        "SELECT id, account_id, ref_order_id, ref_fill_id, entry_type, amount, balance_after, created_at FROM ledger_entries WHERE account_id = $1 ORDER BY id DESC LIMIT 200",
    )
    .bind(account_id)
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| LedgerEntry {
            id: r.get("id"),
            account_id: r.get("account_id"),
            ref_order_id: r.get("ref_order_id"),
            ref_fill_id: r.get("ref_fill_id"),
            entry_type: r.get("entry_type"),
            amount: r.get("amount"),
            balance_after: r.get("balance_after"),
            created_at: r.get("created_at"),
        })
        .collect())
}

/// Ledger Invariant Auditor: verifies `Initial + RealizedPnL - Fees == Cash + BlockedMargin + OpenCostBasis`.
/// Returns absolute discrepancy (must be 0).
pub async fn audit_account_invariant(pool: &PgPool, account_id: Uuid) -> anyhow::Result<Decimal> {
    let acc = get_account(pool, account_id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("account not found"))?;

    let realized_pnl: Decimal = sqlx::query_scalar(
        "SELECT COALESCE(SUM(realized_pnl), 0) FROM positions WHERE account_id = $1",
    )
    .bind(account_id)
    .fetch_one(pool)
    .await?;

    let open_cost_basis: Decimal = sqlx::query_scalar(
        "SELECT COALESCE(SUM(net_qty * avg_entry_price), 0) FROM positions WHERE account_id = $1",
    )
    .bind(account_id)
    .fetch_one(pool)
    .await?;

    let total_fees: Decimal = sqlx::query_scalar(
        "SELECT COALESCE(SUM(brokerage + exchange_fee + taxes), 0) FROM fills WHERE account_id = $1",
    )
    .bind(account_id)
    .fetch_one(pool)
    .await?;

    let lhs = acc.initial_capital + realized_pnl - total_fees;
    let rhs = acc.available_cash + acc.blocked_margin + open_cost_basis;
    Ok((lhs - rhs).abs().round_dp(6))
}

/// Reset a virtual paper or replay sandbox account back to its initial capital.
pub async fn reset_account(pool: &PgPool, account_id: Uuid) -> anyhow::Result<Option<TradingAccount>> {
    let mut tx = pool.begin().await?;
    let Some(row) = sqlx::query(
        "SELECT id, user_id, mode, currency, initial_capital FROM trading_accounts WHERE id = $1 FOR UPDATE",
    )
    .bind(account_id)
    .fetch_optional(&mut *tx)
    .await?
    else {
        return Ok(None);
    };

    let initial: Decimal = row.get("initial_capital");

    sqlx::query(
        "UPDATE orders SET status = 'CANCELLED', reserved_margin = 0, updated_at = NOW() WHERE account_id = $1 AND status IN ('OPEN', 'PARTIALLY_FILLED')",
    )
    .bind(account_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query("DELETE FROM fills WHERE account_id = $1")
        .bind(account_id)
        .execute(&mut *tx)
        .await?;

    sqlx::query("DELETE FROM positions WHERE account_id = $1")
        .bind(account_id)
        .execute(&mut *tx)
        .await?;

    sqlx::query(
        "UPDATE trading_accounts SET available_cash = $1, blocked_margin = 0, updated_at = NOW() WHERE id = $2",
    )
    .bind(initial)
    .bind(account_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "INSERT INTO ledger_entries (account_id, entry_type, amount, balance_after) VALUES ($1, 'RESET', $2, $2)",
    )
    .bind(account_id)
    .bind(initial)
    .execute(&mut *tx)
    .await?;

    let updated = sqlx::query(
        "SELECT id, user_id, mode, currency, initial_capital, available_cash, blocked_margin, updated_at FROM trading_accounts WHERE id = $1",
    )
    .bind(account_id)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;

    Ok(Some(TradingAccount {
        id: updated.get("id"),
        user_id: updated.get("user_id"),
        mode: updated.get("mode"),
        currency: updated.get("currency"),
        initial_capital: updated.get("initial_capital"),
        available_cash: updated.get("available_cash"),
        blocked_margin: updated.get("blocked_margin"),
        updated_at: updated.get("updated_at"),
    }))
}

/// Cancel all sibling orders sharing an `oco_group_id` except `filled_order_id`.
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

pub async fn list_positions_with_instruments(
    pool: &PgPool,
    account_id: Uuid,
) -> anyhow::Result<Vec<(Position, Instrument)>> {
    let positions = list_positions(pool, Some(account_id)).await?;
    let mut out = Vec::with_capacity(positions.len());
    for pos in positions {
        if pos.net_qty == Decimal::ZERO {
            continue;
        }
        if let Some(inst) = get_instrument(pool, pos.symbol_id).await? {
            out.push((pos, inst));
        }
    }
    Ok(out)
}

/// Atomically adjust available_cash and append a ledger entry (used for FUNDING_RATE / LIQUIDATION).
pub async fn apply_cash_ledger_event(
    pool: &PgPool,
    account_id: Uuid,
    entry_type: &str,
    amount: Decimal,
) -> anyhow::Result<()> {
    let mut tx = pool.begin().await?;
    let row = sqlx::query("SELECT available_cash FROM trading_accounts WHERE id = $1 FOR UPDATE")
        .bind(account_id)
        .fetch_one(&mut *tx)
        .await?;
    let cash: Decimal = row.get("available_cash");
    let new_cash = cash + amount;
    sqlx::query("UPDATE trading_accounts SET available_cash = $1, updated_at = NOW() WHERE id = $2")
        .bind(new_cash)
        .bind(account_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO ledger_entries (account_id, entry_type, amount, balance_after) VALUES ($1, $2, $3, $4)",
    )
    .bind(account_id)
    .bind(entry_type)
    .bind(amount)
    .bind(new_cash)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Cancel all OPEN/PARTIALLY_FILLED DAY orders for the given exchanges.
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
