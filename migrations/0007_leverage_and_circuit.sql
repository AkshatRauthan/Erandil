-- Leverage (1x-20x) on PERP orders + optional circuit bands on instruments

ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS leverage NUMERIC(6, 2);

ALTER TABLE instruments
    ADD COLUMN IF NOT EXISTS circuit_lower NUMERIC(20, 8),
    ADD COLUMN IF NOT EXISTS circuit_upper NUMERIC(20, 8);
