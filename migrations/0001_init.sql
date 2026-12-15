-- Erandil Stage 0/1 Baseline Schema (Native PostgreSQL 16 + TimescaleDB)
CREATE EXTENSION IF NOT EXISTS timescaledb;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS trading_accounts (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mode TEXT NOT NULL CHECK (mode IN ('LIVE_PAPER', 'REPLAY_SANDBOX')),
    currency TEXT NOT NULL CHECK (currency IN ('INR', 'USD', 'USDT')),
    initial_capital NUMERIC(20, 8) NOT NULL,
    available_cash NUMERIC(20, 8) NOT NULL,
    blocked_margin NUMERIC(20, 8) NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS instruments (
    symbol_id INTEGER PRIMARY KEY,
    instrument_key TEXT NOT NULL UNIQUE,
    exchange TEXT NOT NULL,
    symbol TEXT NOT NULL,
    asset_class TEXT NOT NULL CHECK (asset_class IN ('EQUITY', 'FUTURE', 'OPTION', 'CRYPTO')),
    lot_size NUMERIC(18, 8) NOT NULL DEFAULT 1,
    tick_size NUMERIC(18, 8) NOT NULL DEFAULT 0.05,
    expiry DATE NULL,
    strike NUMERIC(18, 4) NULL,
    option_type CHAR(2) NULL CHECK (option_type IN ('CE', 'PE')),
    broker_token TEXT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS orders (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    account_id UUID NOT NULL REFERENCES trading_accounts(id),
    symbol_id INTEGER NOT NULL REFERENCES instruments(symbol_id),
    idempotency_key UUID NOT NULL UNIQUE,
    side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
    order_type TEXT NOT NULL CHECK (order_type IN ('MARKET', 'LIMIT', 'SL', 'SL_M')),
    product_type TEXT NOT NULL CHECK (product_type IN ('CNC', 'MIS', 'NRML', 'SPOT', 'PERP')),
    qty NUMERIC(20, 8) NOT NULL CHECK (qty > 0),
    filled_qty NUMERIC(20, 8) NOT NULL DEFAULT 0,
    limit_price NUMERIC(20, 8) NULL,
    trigger_price NUMERIC(20, 8) NULL,
    avg_fill_price NUMERIC(20, 8) NULL,
    status TEXT NOT NULL CHECK (status IN ('PENDING_RMS', 'OPEN', 'PARTIALLY_FILLED', 'FILLED', 'CANCELLED', 'REJECTED')),
    reject_reason TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_orders_account_created ON orders (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_open_active ON orders (symbol_id) WHERE status IN ('OPEN', 'PARTIALLY_FILLED');

CREATE TABLE IF NOT EXISTS fills (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    order_id UUID NOT NULL REFERENCES orders(id),
    account_id UUID NOT NULL REFERENCES trading_accounts(id),
    symbol_id INTEGER NOT NULL REFERENCES instruments(symbol_id),
    side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
    qty NUMERIC(20, 8) NOT NULL,
    price NUMERIC(20, 8) NOT NULL,
    brokerage NUMERIC(20, 8) NOT NULL DEFAULT 0,
    exchange_fee NUMERIC(20, 8) NOT NULL DEFAULT 0,
    taxes NUMERIC(20, 8) NOT NULL DEFAULT 0,
    executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS positions (
    account_id UUID NOT NULL REFERENCES trading_accounts(id),
    symbol_id INTEGER NOT NULL REFERENCES instruments(symbol_id),
    product_type TEXT NOT NULL,
    net_qty NUMERIC(20, 8) NOT NULL DEFAULT 0,
    avg_entry_price NUMERIC(20, 8) NOT NULL DEFAULT 0,
    realized_pnl NUMERIC(20, 8) NOT NULL DEFAULT 0,
    blocked_margin NUMERIC(20, 8) NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (account_id, symbol_id, product_type)
);

CREATE TABLE IF NOT EXISTS ledger_entries (
    id BIGSERIAL PRIMARY KEY,
    account_id UUID NOT NULL REFERENCES trading_accounts(id),
    ref_order_id UUID NULL,
    ref_fill_id UUID NULL,
    entry_type TEXT NOT NULL,
    amount NUMERIC(20, 8) NOT NULL,
    balance_after NUMERIC(20, 8) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ledger_account_time ON ledger_entries (account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS outbox_events (
    id BIGSERIAL PRIMARY KEY,
    aggregate_type TEXT NOT NULL,
    aggregate_id TEXT NOT NULL,
    payload JSONB NOT NULL,
    published BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- TimescaleDB 1-minute OHLCV + OI hypertable
CREATE TABLE IF NOT EXISTS candles_1m (
    time TIMESTAMPTZ NOT NULL,
    symbol_id INTEGER NOT NULL,
    open NUMERIC(20, 8) NOT NULL,
    high NUMERIC(20, 8) NOT NULL,
    low NUMERIC(20, 8) NOT NULL,
    close NUMERIC(20, 8) NOT NULL,
    volume NUMERIC(24, 8) NOT NULL,
    open_interest BIGINT NULL,
    PRIMARY KEY (symbol_id, time)
);

SELECT create_hypertable('candles_1m', by_range('time', INTERVAL '7 days'), if_not_exists => TRUE);
