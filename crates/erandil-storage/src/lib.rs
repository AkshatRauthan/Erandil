pub mod auth;
pub mod candle_builder;
pub mod ledger_chain;
pub mod settlement;
pub mod ledger;

pub use auth::*;
pub use candle_builder::CandleAggregator;
pub use ledger::*;
use chrono::{DateTime, Utc};
use erandil_domain::{AssetClass, Candle, Exchange, MarketTick, SymbolId, SymbolInterner};
use redis::AsyncCommands;
use rust_decimal::Decimal;
use sqlx::{PgPool, Row, postgres::PgPoolOptions};

/// Connect to native PostgreSQL 16 + TimescaleDB.
pub async fn connect_postgres(database_url: &str) -> anyhow::Result<PgPool> {
    let pool = PgPoolOptions::new()
        .max_connections(20)
        .connect(database_url)
        .await?;
    Ok(pool)
}

/// Connect to Redis L1 cache / PubSub.
pub async fn connect_redis(redis_url: &str) -> anyhow::Result<redis::aio::ConnectionManager> {
    let client = redis::Client::open(redis_url)?;
    let manager = redis::aio::ConnectionManager::new(client).await?;
    Ok(manager)
}

/// Seed default 24/7 Binance Spot instruments into Postgres and interner.
pub async fn seed_crypto_instruments(
    pool: &PgPool,
    interner: &SymbolInterner,
    symbols: &[&str],
) -> anyhow::Result<Vec<(SymbolId, String)>> {
    let mut seeded = Vec::with_capacity(symbols.len());
    for sym in symbols {
        let upper = sym.to_uppercase();
        let key = format!("BINANCE:{upper}");
        let symbol_id = interner.intern(&key);

        sqlx::query(
            r#"
            INSERT INTO instruments (symbol_id, instrument_key, exchange, symbol, asset_class, lot_size, tick_size, is_active)
            VALUES ($1, $2, 'BINANCE', $3, 'CRYPTO', 0.00001, 0.01, TRUE)
            ON CONFLICT (instrument_key) DO UPDATE
                SET is_active = TRUE
            "#,
        )
        .bind(symbol_id.0 as i32)
        .bind(&key)
        .bind(&upper)
        .execute(pool)
        .await?;

        // Read back authoritative symbol_id in case it already existed with a different ID
        let row = sqlx::query("SELECT symbol_id FROM instruments WHERE instrument_key = $1")
            .bind(&key)
            .fetch_one(pool)
            .await?;
        let db_id: i32 = row.get("symbol_id");
        let auth_id = SymbolId(db_id as u32);
        interner.register(&key, auth_id);
        seeded.push((auth_id, upper));
    }
    Ok(seeded)
}

/// Seed Indian NSE Equities, NIFTY Futures, and NIFTY Option Chain (ATM ± 5 strikes).
pub async fn seed_indian_instruments(
    pool: &PgPool,
    interner: &SymbolInterner,
) -> anyhow::Result<usize> {
    let mut count = 0usize;

    let equities = [
        ("NSE:RELIANCE", "NSE", "RELIANCE"),
        ("NSE:TCS", "NSE", "TCS"),
        ("NSE:HDFCBANK", "NSE", "HDFCBANK"),
        ("NSE:SUNPHARMA", "NSE", "SUNPHARMA"),
        ("NSE:MARUTI", "NSE", "MARUTI"),
        ("NSE:NIFTY50", "NSE", "NIFTY50"),
        ("NSE:BANKNIFTY", "NSE", "BANKNIFTY"),
        ("NSE:FINNIFTY", "NSE", "FINNIFTY"),
        ("BSE:SENSEX", "BSE", "SENSEX"),
    ];

    for (key, exch, sym) in equities {
        let id = interner.intern(key);
        sqlx::query(
            r#"
            INSERT INTO instruments (symbol_id, instrument_key, exchange, symbol, asset_class, lot_size, tick_size, is_active)
            VALUES ($1, $2, $3, $4, 'EQUITY', 1, 0.05, TRUE)
            ON CONFLICT (instrument_key) DO UPDATE SET is_active = TRUE
            "#,
        )
        .bind(id.0 as i32)
        .bind(key)
        .bind(exch)
        .bind(sym)
        .execute(pool)
        .await?;

        let db_id: i32 = sqlx::query_scalar("SELECT symbol_id FROM instruments WHERE instrument_key = $1")
            .bind(key)
            .fetch_one(pool)
            .await?;
        interner.register(key, SymbolId(db_id as u32));
        count += 1;
    }

    // Index Futures (NIFTY, BANKNIFTY, FINNIFTY)
    for (fut_key, fut_sym, lot) in [
        ("NFO:NIFTY_FUT", "NIFTY_FUT", 75),
        ("NFO:BANKNIFTY_FUT", "BANKNIFTY_FUT", 30),
        ("NFO:FINNIFTY_FUT", "FINNIFTY_FUT", 65),
    ] {
        let fut_id = interner.intern(fut_key);
        sqlx::query(
            r#"
            INSERT INTO instruments (symbol_id, instrument_key, exchange, symbol, asset_class, lot_size, tick_size, expiry, is_active)
            VALUES ($1, $2, 'NFO', $3, 'FUTURE', $4, 0.05, '2026-12-31', TRUE)
            ON CONFLICT (instrument_key) DO UPDATE SET is_active = TRUE
            "#,
        )
        .bind(fut_id.0 as i32)
        .bind(fut_key)
        .bind(fut_sym)
        .bind(lot)
        .execute(pool)
        .await?;
        let fut_db_id: i32 = sqlx::query_scalar("SELECT symbol_id FROM instruments WHERE instrument_key = $1")
            .bind(fut_key)
            .fetch_one(pool)
            .await?;
        interner.register(fut_key, SymbolId(fut_db_id as u32));
        count += 1;
    }
    count += 1;

    // NIFTY Options (24400..=24900 step 50, CE & PE)
    for strike in (24400..=24900).step_by(50) {
        for opt_type in ["CE", "PE"] {
            let sym = format!("NIFTY26DEC{strike}{opt_type}");
            let key = format!("NFO:{sym}");
            let id = interner.intern(&key);
            sqlx::query(
                r#"
                INSERT INTO instruments (symbol_id, instrument_key, exchange, symbol, asset_class, lot_size, tick_size, expiry, strike, option_type, is_active)
                VALUES ($1, $2, 'NFO', $3, 'OPTION', 75, 0.05, '2026-12-31', $4, $5, TRUE)
                ON CONFLICT (instrument_key) DO UPDATE SET is_active = TRUE
                "#,
            )
            .bind(id.0 as i32)
            .bind(&key)
            .bind(&sym)
            .bind(Decimal::from(strike))
            .bind(opt_type)
            .execute(pool)
            .await?;

            let db_id: i32 = sqlx::query_scalar("SELECT symbol_id FROM instruments WHERE instrument_key = $1")
                .bind(&key)
                .fetch_one(pool)
                .await?;
            interner.register(&key, SymbolId(db_id as u32));
            count += 1;
        }
    }

    Ok(count)
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct SearchInstrumentRow {
    pub symbol_id: u32,
    pub instrument_key: String,
    pub exchange: String,
    pub symbol: String,
    pub asset_class: String,
    pub lot_size: Decimal,
    pub tick_size: Decimal,
}

/// Load all existing `symbol_id <-> instrument_key` mappings from Postgres into `SymbolInterner`
/// so newly interned catalog instruments never collide with existing IDs.
pub async fn sync_interner_from_db(pool: &PgPool, interner: &SymbolInterner) -> anyhow::Result<usize> {
    let rows = sqlx::query("SELECT symbol_id, instrument_key FROM instruments")
        .fetch_all(pool)
        .await?;
    let count = rows.len();
    for r in rows {
        let id: i32 = r.get("symbol_id");
        let key: String = r.get("instrument_key");
        interner.register(&key, SymbolId(id as u32));
    }
    Ok(count)
}

/// Bulk upsert catalog instruments (Binance / Alpaca / NSE) using UNNEST.
pub async fn bulk_upsert_catalog(
    pool: &PgPool,
    interner: &SymbolInterner,
    items: &[(String, Exchange, String, AssetClass, Decimal, Decimal)],
) -> anyhow::Result<usize> {
    if items.is_empty() {
        return Ok(0);
    }

    let mut inserted_total = 0usize;
    for chunk in items.chunks(1000) {
        let mut ids = Vec::with_capacity(chunk.len());
        let mut keys = Vec::with_capacity(chunk.len());
        let mut exchs = Vec::with_capacity(chunk.len());
        let mut syms = Vec::with_capacity(chunk.len());
        let mut classes = Vec::with_capacity(chunk.len());
        let mut lots = Vec::with_capacity(chunk.len());
        let mut ticks = Vec::with_capacity(chunk.len());

        for (key, exch, sym, asset_class, lot, tick) in chunk {
            let sid = interner.intern(key);
            ids.push(sid.0 as i32);
            keys.push(key.clone());
            exchs.push(exch.to_string());
            syms.push(sym.clone());
            classes.push(match asset_class {
                AssetClass::Equity => "EQUITY".to_string(),
                AssetClass::Future => "FUTURE".to_string(),
                AssetClass::Option => "OPTION".to_string(),
                AssetClass::Crypto => "CRYPTO".to_string(),
            });
            lots.push(*lot);
            ticks.push(*tick);
        }

        let res = sqlx::query(
            r#"
            INSERT INTO instruments (symbol_id, instrument_key, exchange, symbol, asset_class, lot_size, tick_size, is_active)
            SELECT * FROM UNNEST($1::int4[], $2::text[], $3::text[], $4::text[], $5::text[], $6::numeric[], $7::numeric[], $8::bool[])
            ON CONFLICT (instrument_key) DO NOTHING
            "#,
        )
        .bind(&ids)
        .bind(&keys)
        .bind(&exchs)
        .bind(&syms)
        .bind(&classes)
        .bind(&lots)
        .bind(&ticks)
        .bind(vec![true; chunk.len()])
        .execute(pool)
        .await?;

        inserted_total += res.rows_affected() as usize;
    }

    // Re-sync authoritative IDs in case any key already existed with an earlier ID
    sync_interner_from_db(pool, interner).await?;
    Ok(inserted_total)
}

/// Fast prefix/substring instrument search across all synced catalogs.
pub async fn search_instruments(
    pool: &PgPool,
    q: &str,
    exchange: Option<&str>,
    limit: i64,
) -> anyhow::Result<Vec<SearchInstrumentRow>> {
    let pattern = format!("%{}%", q.trim().to_uppercase());
    let limit = limit.clamp(1, 100);

    let rows = match exchange.filter(|e| !e.is_empty()) {
        Some(exch) => {
            sqlx::query(
                r#"
                SELECT symbol_id, instrument_key, exchange, symbol, asset_class, lot_size, tick_size
                FROM instruments
                WHERE is_active = TRUE AND exchange = $1 AND (symbol ILIKE $2 OR instrument_key ILIKE $2)
                ORDER BY (CASE WHEN symbol = $3 THEN 0 ELSE 1 END), symbol ASC
                LIMIT $4
                "#,
            )
            .bind(exch.to_uppercase())
            .bind(&pattern)
            .bind(q.trim().to_uppercase())
            .bind(limit)
            .fetch_all(pool)
            .await?
        }
        None => {
            sqlx::query(
                r#"
                SELECT symbol_id, instrument_key, exchange, symbol, asset_class, lot_size, tick_size
                FROM instruments
                WHERE is_active = TRUE AND (symbol ILIKE $1 OR instrument_key ILIKE $1)
                ORDER BY (CASE WHEN symbol = $2 THEN 0 ELSE 1 END), symbol ASC
                LIMIT $3
                "#,
            )
            .bind(&pattern)
            .bind(q.trim().to_uppercase())
            .bind(limit)
            .fetch_all(pool)
            .await?
        }
    };

    Ok(rows
        .into_iter()
        .map(|r| SearchInstrumentRow {
            symbol_id: r.get::<i32, _>("symbol_id") as u32,
            instrument_key: r.get("instrument_key"),
            exchange: r.get("exchange"),
            symbol: r.get("symbol"),
            asset_class: r.get("asset_class"),
            lot_size: r.get("lot_size"),
            tick_size: r.get("tick_size"),
        })
        .collect())
}

/// Seed US Equities (`NASDAQ:AAPL`, `NASDAQ:NVDA`, `NYSE:SPY`) and Crypto Perpetuals (`BTCUSDT_PERP`, `ETHUSDT_PERP`).
pub async fn seed_us_and_perp_instruments(
    pool: &PgPool,
    interner: &SymbolInterner,
) -> anyhow::Result<usize> {
    let mut count = 0usize;

    for (key, exch, sym) in [
        ("NASDAQ:AAPL", "NASDAQ", "AAPL"),
        ("NASDAQ:NVDA", "NASDAQ", "NVDA"),
        ("NYSE:SPY", "NYSE", "SPY"),
    ] {
        let id = interner.intern(key);
        sqlx::query(
            r#"
            INSERT INTO instruments (symbol_id, instrument_key, exchange, symbol, asset_class, lot_size, tick_size, is_active)
            VALUES ($1, $2, $3, $4, 'EQUITY', 1, 0.01, TRUE)
            ON CONFLICT (instrument_key) DO UPDATE SET is_active = TRUE
            "#,
        )
        .bind(id.0 as i32)
        .bind(key)
        .bind(exch)
        .bind(sym)
        .execute(pool)
        .await?;

        let db_id: i32 = sqlx::query_scalar("SELECT symbol_id FROM instruments WHERE instrument_key = $1")
            .bind(key)
            .fetch_one(pool)
            .await?;
        interner.register(key, SymbolId(db_id as u32));
        count += 1;
    }

    for (key, sym) in [
        ("BINANCE:BTCUSDT_PERP", "BTCUSDT_PERP"),
        ("BINANCE:ETHUSDT_PERP", "ETHUSDT_PERP"),
    ] {
        let id = interner.intern(key);
        sqlx::query(
            r#"
            INSERT INTO instruments (symbol_id, instrument_key, exchange, symbol, asset_class, lot_size, tick_size, is_active)
            VALUES ($1, $2, 'BINANCE', $3, 'FUTURE', 0.001, 0.01, TRUE)
            ON CONFLICT (instrument_key) DO UPDATE SET is_active = TRUE
            "#,
        )
        .bind(id.0 as i32)
        .bind(key)
        .bind(sym)
        .execute(pool)
        .await?;

        let db_id: i32 = sqlx::query_scalar("SELECT symbol_id FROM instruments WHERE instrument_key = $1")
            .bind(key)
            .fetch_one(pool)
            .await?;
        interner.register(key, SymbolId(db_id as u32));
        count += 1;
    }

    Ok(count)
}

/// Bulk upsert 1-minute candles into TimescaleDB `candles_1m` using UNNEST.
pub async fn upsert_candles_1m(pool: &PgPool, candles: &[Candle]) -> anyhow::Result<()> {
    if candles.is_empty() {
        return Ok(());
    }

    let mut times = Vec::with_capacity(candles.len());
    let mut symbol_ids = Vec::with_capacity(candles.len());
    let mut opens = Vec::with_capacity(candles.len());
    let mut highs = Vec::with_capacity(candles.len());
    let mut lows = Vec::with_capacity(candles.len());
    let mut closes = Vec::with_capacity(candles.len());
    let mut volumes = Vec::with_capacity(candles.len());

    for c in candles {
        times.push(c.time);
        symbol_ids.push(c.symbol_id.0 as i32);
        opens.push(c.open);
        highs.push(c.high);
        lows.push(c.low);
        closes.push(c.close);
        volumes.push(c.volume);
    }

    sqlx::query(
        r#"
        INSERT INTO candles_1m (time, symbol_id, open, high, low, close, volume)
        SELECT * FROM UNNEST($1::timestamptz[], $2::int4[], $3::numeric[], $4::numeric[], $5::numeric[], $6::numeric[], $7::numeric[])
        ON CONFLICT (symbol_id, time) DO UPDATE SET
            high = GREATEST(candles_1m.high, EXCLUDED.high),
            low = LEAST(candles_1m.low, EXCLUDED.low),
            close = EXCLUDED.close,
            volume = EXCLUDED.volume
        "#,
    )
    .bind(&times)
    .bind(&symbol_ids)
    .bind(&opens)
    .bind(&highs)
    .bind(&lows)
    .bind(&closes)
    .bind(&volumes)
    .execute(pool)
    .await?;

    Ok(())
}

/// Query OHLCV candles from TimescaleDB using `time_bucket` aggregation.
pub async fn query_candles(
    pool: &PgPool,
    symbol_id: SymbolId,
    interval: &str,
    limit: i64,
) -> anyhow::Result<Vec<Candle>> {
    query_candles_before(pool, symbol_id, interval, limit, None).await
}

pub async fn query_candles_before(
    pool: &PgPool,
    symbol_id: SymbolId,
    interval: &str,
    limit: i64,
    before: Option<chrono::DateTime<chrono::Utc>>,
) -> anyhow::Result<Vec<Candle>> {
    let bucket = match interval {
        "1m" => "1 minute",
        "5m" => "5 minutes",
        "15m" => "15 minutes",
        "1h" => "1 hour",
        "1d" => "1 day",
        _ => "1 minute",
    };
    let limit = limit.clamp(1, 1000);

    let rows = sqlx::query(
        r#"
        SELECT
            time_bucket($1::interval, time) AS bucket,
            first(open, time) AS open,
            max(high) AS high,
            min(low) AS low,
            last(close, time) AS close,
            sum(volume) AS volume
        FROM candles_1m
        WHERE symbol_id = $2
          AND ($4::timestamptz IS NULL OR time < $4)
        GROUP BY bucket
        ORDER BY bucket DESC
        LIMIT $3
        "#,
    )
    .bind(bucket)
    .bind(symbol_id.0 as i32)
    .bind(limit)
    .bind(before)
    .fetch_all(pool)
    .await?;

    let mut out: Vec<Candle> = rows
        .into_iter()
        .map(|r| Candle {
            symbol_id,
            time: r.get::<DateTime<Utc>, _>("bucket"),
            open: r.get::<Decimal, _>("open"),
            high: r.get::<Decimal, _>("high"),
            low: r.get::<Decimal, _>("low"),
            close: r.get::<Decimal, _>("close"),
            volume: r.get::<Decimal, _>("volume"),
            open_interest: None,
        })
        .collect();
    out.reverse();
    Ok(out)
}

/// Cache latest L1 quote in Redis hash `erandil:quotes`.
pub async fn cache_quote_redis(
    redis: &mut redis::aio::ConnectionManager,
    tick: &MarketTick,
) -> anyhow::Result<()> {
    let payload = serde_json::to_string(tick)?;
    let _: () = redis
        .hset("erandil:quotes", tick.symbol_id.0.to_string(), payload)
        .await?;
    Ok(())
}
