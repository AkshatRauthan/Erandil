-- Step 5 (5B): Prop-Firm Evaluation Sandbox ("Challenge Mode")

CREATE TABLE IF NOT EXISTS prop_challenges (
    challenge_id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    segment                TEXT NOT NULL CHECK (segment IN ('EQUITY_IN', 'EQUITY_US', 'FNO_IN', 'CRYPTO')),
    tier_name              TEXT NOT NULL,
    starting_capital       NUMERIC(18, 4) NOT NULL,
    current_equity         NUMERIC(18, 4) NOT NULL,
    high_water_mark        NUMERIC(18, 4) NOT NULL,
    day_start_equity       NUMERIC(18, 4) NOT NULL,
    max_daily_loss_pct     NUMERIC(6, 4) NOT NULL DEFAULT 0.0500,
    max_total_drawdown_pct NUMERIC(6, 4) NOT NULL DEFAULT 0.1000,
    profit_target_pct      NUMERIC(6, 4) NOT NULL DEFAULT 0.0800,
    min_trading_days       INT NOT NULL DEFAULT 5,
    trading_days_completed INT NOT NULL DEFAULT 0,
    last_trade_date        DATE,
    status                 TEXT NOT NULL DEFAULT 'ACTIVE'
                           CHECK (status IN ('ACTIVE', 'PASSED', 'FAILED')),
    failure_reason         TEXT,
    started_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at           TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_prop_per_segment
    ON prop_challenges (user_id, segment)
    WHERE status = 'ACTIVE';
