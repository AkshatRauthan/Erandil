-- Erandil: Day-Wise Session Log & User Timezone Preferences

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS timezone_mode TEXT NOT NULL DEFAULT 'AUTO_BY_SEGMENT'
        CHECK (timezone_mode IN ('AUTO_BY_SEGMENT', 'MANUAL_OVERRIDE')),
    ADD COLUMN IF NOT EXISTS timezone_override TEXT NOT NULL DEFAULT 'Asia/Kolkata';

CREATE TABLE IF NOT EXISTS daily_journal_sessions (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    account_id         UUID NOT NULL REFERENCES trading_accounts(id) ON DELETE CASCADE,
    segment            TEXT NOT NULL CHECK (segment IN ('EQUITY', 'FNO', 'CRYPTO')),
    session_date       DATE NOT NULL,
    market_tz          TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    pre_market_notes   TEXT NOT NULL DEFAULT '',
    post_market_notes  TEXT NOT NULL DEFAULT '',
    rules_for_tomorrow JSONB NOT NULL DEFAULT '[]'::jsonb,
    scores_json        JSONB NOT NULL DEFAULT '{}'::jsonb,
    linked_report_id   UUID NULL REFERENCES ai_coaching_reports(report_id) ON DELETE SET NULL,
    version            INTEGER NOT NULL DEFAULT 1,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (account_id, segment, session_date)
);

CREATE INDEX IF NOT EXISTS idx_daily_journal_lookup
    ON daily_journal_sessions (account_id, segment, session_date DESC);

CREATE INDEX IF NOT EXISTS idx_daily_journal_report
    ON daily_journal_sessions (linked_report_id)
    WHERE linked_report_id IS NOT NULL;
