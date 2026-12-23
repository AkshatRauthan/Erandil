-- Erandil: Allow any valid 3-4 letter uppercase ISO currency code dynamically

ALTER TABLE users
    DROP CONSTRAINT IF EXISTS users_reporting_currency_check;

ALTER TABLE users
    ADD CONSTRAINT users_reporting_currency_check
    CHECK (reporting_currency ~ '^[A-Z]{3,4}$');
