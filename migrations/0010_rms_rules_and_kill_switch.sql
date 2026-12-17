-- Sprint 1 (1B): Hard Pre-Trade RMS Rules & Kill-Switch Persistence

CREATE TABLE IF NOT EXISTS rms_segment_rules (
    user_id                UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    segment                TEXT NOT NULL CHECK (segment IN ('EQUITY_IN', 'EQUITY_US', 'FNO_IN', 'CRYPTO')),
    max_daily_loss_abs     NUMERIC(18, 4),
    max_daily_loss_pct     NUMERIC(6, 4),
    max_consecutive_losses INT NOT NULL DEFAULT 0,
    max_order_notional_pct NUMERIC(6, 4) NOT NULL DEFAULT 0.25,
    price_band_pct         NUMERIC(6, 4) NOT NULL DEFAULT 0.05,
    max_net_delta_notional NUMERIC(18, 4),
    max_net_vega           NUMERIC(18, 4),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, segment)
);

CREATE TABLE IF NOT EXISTS rms_kill_switch_state (
    user_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    segment            TEXT NOT NULL CHECK (segment IN ('EQUITY_IN', 'EQUITY_US', 'FNO_IN', 'CRYPTO')),
    is_locked          BOOLEAN NOT NULL DEFAULT FALSE,
    reason             TEXT, -- 'DAILY_LOSS_LIMIT' | 'CONSECUTIVE_LOSSES' | 'MANUAL_LOCK'
    triggered_at       TIMESTAMPTZ,
    unlocks_at         TIMESTAMPTZ,
    consecutive_losses INT NOT NULL DEFAULT 0,
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, segment)
);
