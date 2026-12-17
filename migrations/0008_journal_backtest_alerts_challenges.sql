-- Erandil Stage 8: Journal, Strategy Backtester, Price Alerts & Learning Challenges

CREATE TABLE IF NOT EXISTS trade_journal_entries (
    trade_id TEXT PRIMARY KEY,
    account_id UUID NOT NULL REFERENCES trading_accounts(id) ON DELETE CASCADE,
    symbol_id INTEGER NOT NULL REFERENCES instruments(symbol_id),
    instrument_key TEXT NOT NULL,
    side TEXT NOT NULL,
    setup_tags JSONB NOT NULL DEFAULT '[]'::jsonb,
    emotion_tags JSONB NOT NULL DEFAULT '[]'::jsonb,
    execution_rating SMALLINT NULL CHECK (execution_rating BETWEEN 1 AND 5),
    planned_sl NUMERIC(20, 8) NULL,
    planned_tp NUMERIC(20, 8) NULL,
    markdown_notes TEXT NOT NULL DEFAULT '',
    study_snapshot_json JSONB NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_journal_account_updated ON trade_journal_entries (account_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS user_custom_tags (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    account_id UUID NOT NULL REFERENCES trading_accounts(id) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK (category IN ('SETUP', 'EMOTION')),
    tag_name TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (account_id, category, tag_name)
);

CREATE TABLE IF NOT EXISTS backtest_strategies (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    account_id UUID NOT NULL REFERENCES trading_accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    segment TEXT NOT NULL DEFAULT 'EQUITY',
    spec_json JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_backtest_strategies_account ON backtest_strategies (account_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS backtest_runs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    strategy_id UUID NULL REFERENCES backtest_strategies(id) ON DELETE SET NULL,
    account_id UUID NOT NULL REFERENCES trading_accounts(id) ON DELETE CASCADE,
    instrument_key TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    summary_json JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS price_alerts (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    account_id UUID NOT NULL REFERENCES trading_accounts(id) ON DELETE CASCADE,
    symbol_id INTEGER NOT NULL REFERENCES instruments(symbol_id),
    instrument_key TEXT NOT NULL,
    segment TEXT NOT NULL,
    condition_category TEXT NOT NULL CHECK (condition_category IN ('PRICE', 'MOVE', 'INDICATOR')),
    operator TEXT NOT NULL,
    threshold NUMERIC(20, 8) NOT NULL,
    timeframe TEXT NOT NULL DEFAULT '5m',
    frequency TEXT NOT NULL DEFAULT 'ONCE',
    sound_tone TEXT NOT NULL DEFAULT 'SONAR',
    auto_draw_line BOOLEAN NOT NULL DEFAULT TRUE,
    memo TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PAUSED', 'TRIGGERED', 'EXPIRED')),
    expires_at TIMESTAMPTZ NULL,
    last_triggered_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_price_alerts_account_status ON price_alerts (account_id, status);

CREATE TABLE IF NOT EXISTS alert_triggers (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    alert_id UUID NOT NULL REFERENCES price_alerts(id) ON DELETE CASCADE,
    account_id UUID NOT NULL REFERENCES trading_accounts(id) ON DELETE CASCADE,
    instrument_key TEXT NOT NULL,
    trigger_price NUMERIC(20, 8) NOT NULL,
    message TEXT NOT NULL,
    triggered_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_alert_triggers_account_time ON alert_triggers (account_id, triggered_at DESC);

CREATE TABLE IF NOT EXISTS user_challenges (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    account_id UUID NOT NULL REFERENCES trading_accounts(id) ON DELETE CASCADE,
    challenge_code TEXT NOT NULL,
    segment TEXT NOT NULL DEFAULT 'ALL',
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PAUSED', 'COMPLETED')),
    progress INTEGER NOT NULL DEFAULT 0,
    target INTEGER NOT NULL,
    violations INTEGER NOT NULL DEFAULT 0,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ NULL,
    UNIQUE (account_id, challenge_code)
);

CREATE TABLE IF NOT EXISTS challenge_events (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    challenge_id UUID NOT NULL REFERENCES user_challenges(id) ON DELETE CASCADE,
    trade_id TEXT NULL,
    event_type TEXT NOT NULL CHECK (event_type IN ('PROGRESS', 'VIOLATION', 'COMPLETED')),
    detail TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
