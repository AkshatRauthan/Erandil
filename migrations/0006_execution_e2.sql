-- Stage E2: Trailing SL, Bracket/Cover OCO legs, Iceberg/disclosed_qty, and GTT rules

ALTER TABLE orders
    DROP CONSTRAINT IF EXISTS orders_order_type_check;

ALTER TABLE orders
    ADD CONSTRAINT orders_order_type_check
    CHECK (order_type IN ('MARKET', 'LIMIT', 'SL', 'SL_M', 'TRAILING_SL'));

ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS trail_offset NUMERIC(20, 8),
    ADD COLUMN IF NOT EXISTS trail_is_percent BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS high_water_mark NUMERIC(20, 8),
    ADD COLUMN IF NOT EXISTS disclosed_qty NUMERIC(20, 8),
    ADD COLUMN IF NOT EXISTS parent_order_id UUID REFERENCES orders(id),
    ADD COLUMN IF NOT EXISTS oco_group_id UUID,
    ADD COLUMN IF NOT EXISTS leg_role TEXT;

CREATE INDEX IF NOT EXISTS idx_orders_oco_group ON orders (oco_group_id) WHERE oco_group_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS gtt_rules (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    account_id UUID NOT NULL REFERENCES trading_accounts(id),
    symbol_id INTEGER NOT NULL REFERENCES instruments(symbol_id),
    side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
    order_type TEXT NOT NULL CHECK (order_type IN ('MARKET', 'LIMIT')),
    product_type TEXT NOT NULL CHECK (product_type IN ('CNC', 'MIS', 'NRML', 'SPOT', 'PERP')),
    qty NUMERIC(20, 8) NOT NULL CHECK (qty > 0),
    trigger_price NUMERIC(20, 8) NOT NULL,
    limit_price NUMERIC(20, 8),
    trigger_direction TEXT NOT NULL CHECK (trigger_direction IN ('ABOVE', 'BELOW')),
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'TRIGGERED', 'CANCELLED', 'EXPIRED')),
    triggered_order_id UUID REFERENCES orders(id),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gtt_active_symbol ON gtt_rules (symbol_id, status) WHERE status = 'ACTIVE';
