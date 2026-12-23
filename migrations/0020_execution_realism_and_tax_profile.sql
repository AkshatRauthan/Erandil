-- Erandil Phase 2 Lite: Execution Realism & Lightweight Tax Estimation Profile

-- 1. User tax estimation preferences (read-only estimator; never mutates ledger)
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS tax_jurisdiction VARCHAR(8) NOT NULL DEFAULT 'IN'
        CHECK (tax_jurisdiction IN ('IN', 'US', 'NONE')),
    ADD COLUMN IF NOT EXISTS tax_slab_pct NUMERIC(5, 2) NOT NULL DEFAULT 30.00
        CHECK (tax_slab_pct >= 0 AND tax_slab_pct <= 50);

-- 2. Per-account execution realism toggle
ALTER TABLE trading_accounts
    ADD COLUMN IF NOT EXISTS fill_mode VARCHAR(16) NOT NULL DEFAULT 'STRICT_L2'
        CHECK (fill_mode IN ('STRICT_L2', 'IDEAL_LTP'));

-- 3. Execution slippage & depth telemetry stamped on every fill
ALTER TABLE fills
    ADD COLUMN IF NOT EXISTS reference_l1_price NUMERIC(18, 8),
    ADD COLUMN IF NOT EXISTS slippage_bps NUMERIC(10, 4) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS book_levels_swept SMALLINT NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS fill_source VARCHAR(20) NOT NULL DEFAULT 'L2_BOOK_WALK'
        CHECK (fill_source IN ('IDEAL_LTP', 'L2_BOOK_WALK', 'SYNTHETIC_FALLBACK'));
