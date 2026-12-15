pub mod candle_builder;
pub mod ledger;

pub use candle_builder::CandleAggregator;
pub use ledger::*;
use chrono::{DateTime, Utc};
use erandil_domain::{Candle, MarketTick, SymbolId, SymbolInterner};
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
        ("NSE:NIFTY50", "NSE", "NIFTY50"),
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

    // NIFTY Futures
    let fut_key = "NFO:NIFTY_FUT";
    let fut_id = interner.intern(fut_key);
    sqlx::query(
        r#"
        INSERT INTO instruments (symbol_id, instrument_key, exchange, symbol, asset_class, lot_size, tick_size, expiry, is_active)
        VALUES ($1, $2, 'NFO', 'NIFTY_FUT', 'FUTURE', 75, 0.05, '2026-12-31', TRUE)
        ON CONFLICT (instrument_key) DO UPDATE SET is_active = TRUE
        "#,
    )
    .bind(fut_id.0 as i32)
    .bind(fut_key)
    .execute(pool)
    .await?;
    let fut_db_id: i32 = sqlx::query_scalar("SELECT symbol_id FROM instruments WHERE instrument_key = $1")
        .bind(fut_key)
        .fetch_one(pool)
        .await?;
    interner.register(fut_key, SymbolId(fut_db_id as u32));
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
        GROUP BY bucket
        ORDER BY bucket DESC
        LIMIT $3
        "#,
    )
    .bind(bucket)
    .bind(symbol_id.0 as i32)
    .bind(limit)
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
