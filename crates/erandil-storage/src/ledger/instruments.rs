use super::{parse_asset_class, parse_exchange, parse_product_type, product_type_str};
use chrono::NaiveDate;
use erandil_domain::{Instrument, OptionType, Position, ProductType, SymbolId};
use rust_decimal::Decimal;
use sqlx::{PgPool, Row};
use uuid::Uuid;

fn row_to_instrument(r: &sqlx::postgres::PgRow) -> Instrument {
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
        circuit_lower: r.try_get("circuit_lower").ok().flatten(),
        circuit_upper: r.try_get("circuit_upper").ok().flatten(),
    }
}

fn row_to_position(r: &sqlx::postgres::PgRow) -> Position {
    Position {
        account_id: r.get("account_id"),
        symbol_id: SymbolId(r.get::<i32, _>("symbol_id") as u32),
        product_type: parse_product_type(r.get("product_type")),
        net_qty: r.get("net_qty"),
        avg_entry_price: r.get("avg_entry_price"),
        realized_pnl: r.get("realized_pnl"),
        blocked_margin: r.get("blocked_margin"),
        updated_at: r.get("updated_at"),
    }
}

pub async fn get_instrument(pool: &PgPool, symbol_id: SymbolId) -> anyhow::Result<Option<Instrument>> {
    let row = sqlx::query(
        "SELECT symbol_id, instrument_key, exchange, symbol, asset_class, lot_size, tick_size, expiry, strike, option_type, circuit_lower, circuit_upper FROM instruments WHERE symbol_id = $1",
    )
    .bind(symbol_id.0 as i32)
    .fetch_optional(pool)
    .await?;
    Ok(row.as_ref().map(row_to_instrument))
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
    Ok(rows.iter().map(row_to_position).collect())
}

/// Fetch all non-zero positions for an account joined with their instrument metadata in a single query.
pub async fn list_positions_with_instruments(
    pool: &PgPool,
    account_id: Uuid,
) -> anyhow::Result<Vec<(Position, Instrument)>> {
    let rows = sqlx::query(
        r#"
        SELECT p.account_id, p.symbol_id, p.product_type, p.net_qty, p.avg_entry_price,
               p.realized_pnl, p.blocked_margin, p.updated_at,
               i.instrument_key, i.exchange, i.symbol, i.asset_class, i.lot_size,
               i.tick_size, i.expiry, i.strike, i.option_type, i.circuit_lower, i.circuit_upper
        FROM positions p
        INNER JOIN instruments i ON i.symbol_id = p.symbol_id
        WHERE p.account_id = $1 AND p.net_qty <> 0
        ORDER BY p.updated_at DESC
        "#,
    )
    .bind(account_id)
    .fetch_all(pool)
    .await?;

    Ok(rows
        .iter()
        .map(|r| (row_to_position(r), row_to_instrument(r)))
        .collect())
}
