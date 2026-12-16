-- Stage E1: TimeInForce (DAY/IOC/FOK/GTC), post_only, reduce_only on orders

ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS time_in_force TEXT NOT NULL DEFAULT 'DAY',
    ADD COLUMN IF NOT EXISTS post_only BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS reduce_only BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE orders
    DROP CONSTRAINT IF EXISTS orders_time_in_force_check;

ALTER TABLE orders
    ADD CONSTRAINT orders_time_in_force_check
    CHECK (time_in_force IN ('DAY', 'IOC', 'FOK', 'GTC'));
