-- Step 2 (2C): AI Behavioral & Quant Trade Coach Reports

CREATE TABLE IF NOT EXISTS ai_coaching_reports (
    report_id     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    segment       TEXT NOT NULL CHECK (segment IN ('EQUITY_IN', 'EQUITY_US', 'FNO_IN', 'CRYPTO')),
    report_type   TEXT NOT NULL CHECK (report_type IN ('DAILY_EOD', 'WEEKLY_REVIEW')),
    period_start  TIMESTAMPTZ NOT NULL,
    period_end    TIMESTAMPTZ NOT NULL,
    snapshot_json JSONB NOT NULL,
    markdown_body TEXT NOT NULL,
    action_items  JSONB NOT NULL,
    model_used    TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, segment, report_type, period_start)
);

CREATE INDEX IF NOT EXISTS idx_ai_reports_user_seg
    ON ai_coaching_reports (user_id, segment, created_at DESC);
