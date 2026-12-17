-- 0009_strategy_runner_dev_api_webhooks.sql
-- Live Strategy Execution, Deterministic Order Queue, API Keys, Webhooks & Telemetry

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ============================================================================
-- 1. LIVE STRATEGY DEPLOYMENTS & EXECUTION LOGS
-- ============================================================================
CREATE TABLE IF NOT EXISTS strategy_deployments (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                 UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    account_id              UUID NOT NULL REFERENCES trading_accounts(id) ON DELETE CASCADE,
    strategy_id             UUID REFERENCES backtest_strategies(id) ON DELETE SET NULL,
    strategy_name           TEXT NOT NULL,
    mode                    TEXT NOT NULL CHECK (mode IN ('LIVE_PAPER', 'REPLAY_SANDBOX')),
    segment                 TEXT NOT NULL CHECK (segment IN ('EQUITY', 'FNO', 'CRYPTO')),
    instrument_key          TEXT NOT NULL,
    timeframe               TEXT NOT NULL CHECK (timeframe IN ('1m', '3m', '5m', '15m', '1h', '1d')),
    ast_snapshot_json       JSONB NOT NULL,
    status                  TEXT NOT NULL DEFAULT 'RUNNING'
                            CHECK (status IN ('RUNNING', 'PAUSED', 'KILLED', 'ERROR')),

    -- Automated Risk & Kill-Switch Guardrails
    max_daily_loss          NUMERIC(18, 4) NOT NULL DEFAULT 10000.0000,
    max_open_positions      INT NOT NULL DEFAULT 1,
    max_orders_per_minute   INT NOT NULL DEFAULT 6,
    trading_hours_window    JSONB,
    auto_journal_enabled    BOOLEAN NOT NULL DEFAULT TRUE,

    -- Live Runtime Telemetry
    last_bar_ts             TIMESTAMPTZ,
    last_signal_ts          TIMESTAMPTZ,
    last_signal_side        TEXT CHECK (last_signal_side IN ('BUY', 'SELL', 'EXIT')),
    indicator_state_json    JSONB NOT NULL DEFAULT '{}'::jsonb,
    daily_realized_pnl      NUMERIC(18, 4) NOT NULL DEFAULT 0,
    total_realized_pnl      NUMERIC(18, 4) NOT NULL DEFAULT 0,
    total_trades            INT NOT NULL DEFAULT 0,
    winning_trades          INT NOT NULL DEFAULT 0,
    last_error              TEXT,

    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_strat_deploy_user_status ON strategy_deployments (user_id, status);
CREATE INDEX IF NOT EXISTS idx_strat_deploy_active_inst ON strategy_deployments (instrument_key, mode) WHERE status = 'RUNNING';
CREATE INDEX IF NOT EXISTS idx_strat_deploy_account     ON strategy_deployments (account_id, segment);

CREATE TABLE IF NOT EXISTS strategy_execution_logs (
    id                      BIGSERIAL,
    deployment_id           UUID NOT NULL REFERENCES strategy_deployments(id) ON DELETE CASCADE,
    ts                      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    level                   TEXT NOT NULL CHECK (level IN ('INFO', 'SIGNAL', 'GUARDRAIL', 'ORDER', 'ERROR')),
    bar_ts                  TIMESTAMPTZ,
    message                 TEXT NOT NULL,
    indicator_snapshot      JSONB,
    order_id                UUID,
    PRIMARY KEY (id, ts)
);

SELECT create_hypertable('strategy_execution_logs', 'ts', if_not_exists => TRUE);
CREATE INDEX IF NOT EXISTS idx_strat_logs_deploy_ts ON strategy_execution_logs (deployment_id, ts DESC);

-- ============================================================================
-- 2. DETERMINISTIC ORDER QUEUE & DEAD-LETTER QUEUE (DLQ)
-- ============================================================================
CREATE TABLE IF NOT EXISTS order_queue_events (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    idempotency_key         TEXT NOT NULL UNIQUE,
    user_id                 UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    account_id              UUID NOT NULL REFERENCES trading_accounts(id) ON DELETE CASCADE,
    segment                 TEXT NOT NULL CHECK (segment IN ('EQUITY', 'FNO', 'CRYPTO')),
    source                  TEXT NOT NULL CHECK (source IN ('STRATEGY', 'GTT', 'BRACKET', 'MANUAL', 'WEBHOOK_INBOUND', 'API')),
    source_ref_id           UUID,
    priority                SMALLINT NOT NULL DEFAULT 5,
    payload_json            JSONB NOT NULL,
    status                  TEXT NOT NULL DEFAULT 'QUEUED'
                            CHECK (status IN ('QUEUED', 'PROCESSING', 'FILLED', 'REJECTED', 'DLQ')),
    attempts                SMALLINT NOT NULL DEFAULT 0,
    max_attempts            SMALLINT NOT NULL DEFAULT 3,
    reject_reason           TEXT,
    resulting_order_id      UUID,
    enqueued_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at            TIMESTAMPTZ,
    latency_us              BIGINT
);

CREATE INDEX IF NOT EXISTS idx_oq_status_priority ON order_queue_events (status, priority, enqueued_at ASC);
CREATE INDEX IF NOT EXISTS idx_oq_account_time    ON order_queue_events (account_id, enqueued_at DESC);
CREATE INDEX IF NOT EXISTS idx_oq_dlq             ON order_queue_events (user_id, enqueued_at DESC) WHERE status IN ('REJECTED', 'DLQ');

-- ============================================================================
-- 3. DEVELOPER API KEYS & REQUEST TELEMETRY
-- ============================================================================
CREATE TABLE IF NOT EXISTS api_keys (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                 UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name                    TEXT NOT NULL,
    environment             TEXT NOT NULL CHECK (environment IN ('LIVE_PAPER', 'REPLAY_SANDBOX')),
    key_prefix              TEXT NOT NULL,
    key_hash                TEXT NOT NULL UNIQUE,
    scopes                  TEXT[] NOT NULL,
    allowed_segments        TEXT[] NOT NULL DEFAULT ARRAY['EQUITY','FNO','CRYPTO'],
    ip_allowlist            TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    rate_limit_per_min      INT NOT NULL DEFAULT 120,
    status                  TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVOKED', 'EXPIRED')),
    last_used_at            TIMESTAMPTZ,
    expires_at              TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revoked_at              TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_api_keys_user   ON api_keys (user_id, status);
CREATE INDEX IF NOT EXISTS idx_api_keys_hash   ON api_keys (key_hash) WHERE status = 'ACTIVE';

CREATE TABLE IF NOT EXISTS api_request_logs (
    id                      BIGSERIAL,
    user_id                 UUID NOT NULL,
    api_key_id              UUID REFERENCES api_keys(id) ON DELETE SET NULL,
    key_prefix              TEXT,
    ts                      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    method                  TEXT NOT NULL,
    path                    TEXT NOT NULL,
    status_code             SMALLINT NOT NULL,
    latency_ms              DOUBLE PRECISION NOT NULL,
    ip_addr                 TEXT,
    rate_limit_remaining    INT,
    PRIMARY KEY (id, ts)
);

SELECT create_hypertable('api_request_logs', 'ts', if_not_exists => TRUE);
CREATE INDEX IF NOT EXISTS idx_api_req_user_ts ON api_request_logs (user_id, ts DESC);
CREATE INDEX IF NOT EXISTS idx_api_req_key_ts  ON api_request_logs (api_key_id, ts DESC);

-- ============================================================================
-- 4. OUTBOUND WEBHOOKS, DELIVERIES & INBOUND TRIGGERS
-- ============================================================================
CREATE TABLE IF NOT EXISTS webhooks (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                 UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name                    TEXT NOT NULL,
    target_url              TEXT NOT NULL,
    signing_secret          TEXT NOT NULL,
    subscribed_events       TEXT[] NOT NULL,
    is_active               BOOLEAN NOT NULL DEFAULT TRUE,
    consecutive_failures    INT NOT NULL DEFAULT 0,
    last_delivery_at        TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_webhooks_user_active ON webhooks (user_id) WHERE is_active = TRUE;

CREATE TABLE IF NOT EXISTS webhook_deliveries (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    webhook_id              UUID NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
    user_id                 UUID NOT NULL,
    event_type              TEXT NOT NULL,
    payload_json            JSONB NOT NULL,
    attempt                 SMALLINT NOT NULL DEFAULT 1,
    http_status             SMALLINT,
    response_time_ms        INT,
    response_body_preview   TEXT,
    status                  TEXT NOT NULL CHECK (status IN ('PENDING', 'SUCCESS', 'RETRYING', 'FAILED')),
    next_retry_at           TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wh_deliv_webhook ON webhook_deliveries (webhook_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wh_deliv_retry   ON webhook_deliveries (next_retry_at) WHERE status = 'RETRYING';

CREATE TABLE IF NOT EXISTS inbound_webhook_tokens (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                 UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    account_id              UUID NOT NULL REFERENCES trading_accounts(id) ON DELETE CASCADE,
    name                    TEXT NOT NULL,
    token_hash              TEXT NOT NULL UNIQUE,
    allowed_segments        TEXT[] NOT NULL DEFAULT ARRAY['EQUITY','FNO','CRYPTO'],
    allowed_symbols         TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    max_order_notional      NUMERIC(18, 4) NOT NULL DEFAULT 500000.0000,
    is_active               BOOLEAN NOT NULL DEFAULT TRUE,
    last_triggered_at       TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
