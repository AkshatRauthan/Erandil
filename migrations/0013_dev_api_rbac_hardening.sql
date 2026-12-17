-- Step 3 (3A): Developer API Hardening (RBAC Scopes, IP Allowlist, Rate-Limit Tiers & Expiry)

ALTER TABLE api_keys
    ADD COLUMN IF NOT EXISTS scopes          TEXT[] NOT NULL DEFAULT ARRAY['read:market', 'read:portfolio'],
    ADD COLUMN IF NOT EXISTS ip_allowlist    CIDR[] DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS rate_limit_rps  INT NOT NULL DEFAULT 10,
    ADD COLUMN IF NOT EXISTS order_limit_rps INT NOT NULL DEFAULT 5,
    ADD COLUMN IF NOT EXISTS expires_at      TIMESTAMPTZ DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_api_keys_active
    ON api_keys (key_prefix)
    WHERE revoked_at IS NULL;
