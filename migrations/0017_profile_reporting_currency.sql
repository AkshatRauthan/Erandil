-- Erandil: User Reporting Currency for Integrated /profile Dashboard

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS reporting_currency VARCHAR(8) NOT NULL DEFAULT 'INR'
        CHECK (reporting_currency IN ('INR', 'USD'));
