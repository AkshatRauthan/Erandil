-- Erandil: Real FX Rates Hypertable, 7 Baseline Currencies & Execution-Time FX Anchor

ALTER TABLE users
    DROP CONSTRAINT IF EXISTS users_reporting_currency_check;

ALTER TABLE users
    ADD CONSTRAINT users_reporting_currency_check
    CHECK (reporting_currency IN ('INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'JPY'));

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS fx_usdt_mode VARCHAR(16) NOT NULL DEFAULT 'LIVE_PEG'
        CHECK (fx_usdt_mode IN ('PARITY', 'LIVE_PEG')),
    ADD COLUMN IF NOT EXISTS fx_hedge_mode VARCHAR(16) NOT NULL DEFAULT 'UNHEDGED'
        CHECK (fx_hedge_mode IN ('UNHEDGED', 'HEDGED_SIM'));

CREATE TABLE IF NOT EXISTS fx_rates_history (
    ts            TIMESTAMPTZ    NOT NULL,
    currency      VARCHAR(8)     NOT NULL, -- 'INR', 'EUR', 'GBP', 'AED', 'SGD', 'JPY', 'USDT'
    rate_per_usd  NUMERIC(18, 8) NOT NULL, -- units of currency per 1 USD
    source        VARCHAR(24)    NOT NULL, -- 'FRANKFURTER_V2', 'YAHOO_SPOT', 'BINANCE_PEG', 'COINBASE_PEG', 'CARRY_FORWARD'
    is_stale      BOOLEAN        NOT NULL DEFAULT FALSE,
    PRIMARY KEY (currency, ts)
);

SELECT create_hypertable('fx_rates_history', 'ts', if_not_exists => TRUE);

CREATE INDEX IF NOT EXISTS idx_fx_rates_currency_ts_desc
    ON fx_rates_history (currency, ts DESC);

ALTER TABLE fills
    ADD COLUMN IF NOT EXISTS quote_currency VARCHAR(8),
    ADD COLUMN IF NOT EXISTS fx_quote_to_usd NUMERIC(18, 8);
