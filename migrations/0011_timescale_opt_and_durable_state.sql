-- Sprint 1 (1D): TimescaleDB 7-Day Compression, Continuous Aggregates, Settlement Logs & Durable Checkpoints

-- 1. Enable 7-day compression on candles_1m hypertable (guarded for idempotency)
DO $$
BEGIN
    ALTER TABLE candles_1m SET (
        timescaledb.compress,
        timescaledb.compress_segmentby = 'symbol_id',
        timescaledb.compress_orderby = 'time DESC'
    );
    PERFORM add_compression_policy('candles_1m', INTERVAL '7 days', if_not_exists => TRUE);
EXCEPTION WHEN OTHERS THEN
    NULL;
END $$;

-- 2. Continuous Aggregates for 5m, 15m, 1h, 1d OHLCV rollups
CREATE MATERIALIZED VIEW IF NOT EXISTS ohlcv_5m
WITH (timescaledb.continuous) AS
SELECT
    time_bucket('5 minutes', time) AS bucket,
    symbol_id,
    first(open, time) AS open,
    max(high)         AS high,
    min(low)          AS low,
    last(close, time) AS close,
    sum(volume)       AS volume
FROM candles_1m
GROUP BY bucket, symbol_id
WITH NO DATA;

CREATE MATERIALIZED VIEW IF NOT EXISTS ohlcv_15m
WITH (timescaledb.continuous) AS
SELECT
    time_bucket('15 minutes', time) AS bucket,
    symbol_id,
    first(open, time) AS open,
    max(high)         AS high,
    min(low)          AS low,
    last(close, time) AS close,
    sum(volume)       AS volume
FROM candles_1m
GROUP BY bucket, symbol_id
WITH NO DATA;

CREATE MATERIALIZED VIEW IF NOT EXISTS ohlcv_1h
WITH (timescaledb.continuous) AS
SELECT
    time_bucket('1 hour', time) AS bucket,
    symbol_id,
    first(open, time) AS open,
    max(high)         AS high,
    min(low)          AS low,
    last(close, time) AS close,
    sum(volume)       AS volume
FROM candles_1m
GROUP BY bucket, symbol_id
WITH NO DATA;

CREATE MATERIALIZED VIEW IF NOT EXISTS ohlcv_1d
WITH (timescaledb.continuous) AS
SELECT
    time_bucket('1 day', time) AS bucket,
    symbol_id,
    first(open, time) AS open,
    max(high)         AS high,
    min(low)          AS low,
    last(close, time) AS close,
    sum(volume)       AS volume
FROM candles_1m
GROUP BY bucket, symbol_id
WITH NO DATA;

DO $$
BEGIN
    PERFORM add_continuous_aggregate_policy('ohlcv_5m', start_offset => INTERVAL '2 hours', end_offset => INTERVAL '5 minutes', schedule_interval => INTERVAL '5 minutes', if_not_exists => TRUE);
    PERFORM add_continuous_aggregate_policy('ohlcv_15m', start_offset => INTERVAL '6 hours', end_offset => INTERVAL '15 minutes', schedule_interval => INTERVAL '15 minutes', if_not_exists => TRUE);
    PERFORM add_continuous_aggregate_policy('ohlcv_1h', start_offset => INTERVAL '1 day', end_offset => INTERVAL '1 hour', schedule_interval => INTERVAL '1 hour', if_not_exists => TRUE);
    PERFORM add_continuous_aggregate_policy('ohlcv_1d', start_offset => INTERVAL '7 days', end_offset => INTERVAL '1 day', schedule_interval => INTERVAL '1 day', if_not_exists => TRUE);
EXCEPTION WHEN OTHERS THEN
    NULL;
END $$;

-- 3. Idempotent Crypto 8h Funding Settlement Log
CREATE TABLE IF NOT EXISTS funding_settlements (
    id            BIGSERIAL PRIMARY KEY,
    account_id    UUID NOT NULL REFERENCES trading_accounts(id) ON DELETE CASCADE,
    symbol_id     INTEGER NOT NULL,
    settlement_ts TIMESTAMPTZ NOT NULL,
    position_qty  NUMERIC(24, 8) NOT NULL,
    mark_price    NUMERIC(24, 8) NOT NULL,
    funding_rate  NUMERIC(12, 8) NOT NULL,
    funding_fee   NUMERIC(24, 8) NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (account_id, symbol_id, settlement_ts)
);

-- 4. Durable StrategyRunner Checkpoints
CREATE TABLE IF NOT EXISTS strategy_runner_checkpoints (
    strategy_id       UUID PRIMARY KEY,
    user_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    segment           TEXT NOT NULL,
    status            TEXT NOT NULL CHECK (status IN ('RUNNING', 'PAUSED', 'STOPPED')),
    state_json        JSONB NOT NULL,
    last_processed_ts TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
