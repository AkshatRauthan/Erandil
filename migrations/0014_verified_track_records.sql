-- Step 5 (5A): Cryptographically Verifiable Track Records (SHA-256 Hash-Chained Ledger & Public Profiles)

CREATE TABLE IF NOT EXISTS public_profiles (
    user_id                UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    handle                 TEXT NOT NULL UNIQUE CHECK (handle ~ '^[a-zA-Z0-9_-]{3,24}$'),
    display_name           TEXT NOT NULL,
    bio                    TEXT NOT NULL DEFAULT '',
    visible_segments       TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    shadow_sharing_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE ledger_entries
    ADD COLUMN IF NOT EXISTS prev_hash  TEXT,
    ADD COLUMN IF NOT EXISTS entry_hash TEXT;

CREATE INDEX IF NOT EXISTS idx_ledger_acct_seq
    ON ledger_entries (account_id, created_at ASC, id ASC);

CREATE TABLE IF NOT EXISTS ledger_hash_checkpoints (
    checkpoint_id   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    segment         TEXT NOT NULL,
    last_ledger_id  BIGINT NOT NULL,
    entry_count     BIGINT NOT NULL,
    chain_head_hash TEXT NOT NULL,
    verified_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, segment, last_ledger_id)
);
