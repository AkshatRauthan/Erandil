# Database Schema, TimescaleDB & Financial Ledger Design

> **Core Principle:** Financial state lives in **ACID PostgreSQL** with an **append-only ledger** and **idempotent order submission**. Time-series market data lives in **TimescaleDB hypertables** with continuous aggregates.

---

## 1. Core Relational Tables (OLTP / Financial Ledger)

### `users` & `trading_accounts`
* `users`: `id (UUID PK)`, `email (UNIQUE)`, `password_hash (Argon2id)`, `created_at`
* `trading_accounts`:
  * `id (UUID PK)`, `user_id (FK)`
  * `mode`: `'LIVE_PAPER' | 'REPLAY_SANDBOX'`
  * `currency`: `'INR' | 'USD' | 'USDT'` (virtual multi-wallet or isolated per-market accounts)
  * `initial_capital (NUMERIC(20,8))`, `available_cash (NUMERIC(20,8))`, `blocked_margin (NUMERIC(20,8))`
  * `updated_at`

### `instruments` (Synced Daily at 08:30 IST / EST)
* `symbol_id (INT4 PK)` — **Interned compact integer ID** used across the Rust hot path!
* `instrument_key (TEXT UNIQUE)` — e.g., `NSE:RELIANCE`, `NFO:NIFTY26DEC24500CE`, `BINANCE:BTCUSDT`, `NASDAQ:AAPL`
* `exchange`, `symbol`, `asset_class` (`EQUITY | FUTURE | OPTION | CRYPTO`)
* `lot_size (NUMERIC(18,8))`, `tick_size (NUMERIC(18,8))`
* `expiry (DATE NULL)`, `strike (NUMERIC(18,4) NULL)`, `option_type (CHAR(2) NULL)` (`CE` / `PE`)
* `broker_token (TEXT NULL)` — Upstox instrument key / Angel One numeric token
* `is_active (BOOLEAN)`

### `orders` (Idempotent Order Lifecycle)
* `id (UUID PK)`, `account_id (UUID FK)`, `symbol_id (INT4 FK)`
* `idempotency_key (UUID UNIQUE)` — Prevents duplicate orders on client retries / double-clicks
* `side` (`BUY | SELL`), `order_type` (`MARKET | LIMIT | SL | SL_M`), `product_type` (`CNC | MIS | NRML | SPOT | PERP`)
* `qty (NUMERIC(20,8))`, `filled_qty (NUMERIC(20,8))`
* `limit_price (NUMERIC(20,8) NULL)`, `trigger_price (NUMERIC(20,8) NULL)`, `avg_fill_price (NUMERIC(20,8) NULL)`
* `status` (`PENDING_RMS | OPEN | PARTIALLY_FILLED | FILLED | CANCELLED | REJECTED`)
* `reject_reason (TEXT NULL)`, `created_at`, `updated_at`
* **Index:** `(account_id, created_at DESC)`, partial index on `WHERE status IN ('OPEN', 'PARTIALLY_FILLED')`

### `fills` (Immutable Execution Records)
* `id (UUID PK)`, `order_id (UUID FK)`, `account_id (UUID FK)`, `symbol_id (INT4 FK)`
* `side`, `qty (NUMERIC(20,8))`, `price (NUMERIC(20,8))`
* `brokerage (NUMERIC(20,8))`, `exchange_fee (NUMERIC(20,8))`, `taxes (NUMERIC(20,8))` *(STT / Stamp Duty / GST)*
* `executed_at (TIMESTAMPTZ)`

### `positions`
* `account_id (UUID)`, `symbol_id (INT4)`, `product_type` — **Composite PK `(account_id, symbol_id, product_type)`**
* `net_qty (NUMERIC(20,8))`, `avg_entry_price (NUMERIC(20,8))`
* `realized_pnl (NUMERIC(20,8))`, `blocked_margin (NUMERIC(20,8))`
* `updated_at`

### `ledger_entries` (Strictly Append-Only Audit Trail)
* `id (BIGSERIAL PK)`, `account_id (UUID FK)`, `ref_order_id (UUID NULL)`, `ref_fill_id (UUID NULL)`
* `entry_type`: `DEPOSIT | MARGIN_BLOCK | MARGIN_RELEASE | FILL_DEBIT | FILL_CREDIT | FEE | MTM_SETTLE | FUNDING_RATE | EXPIRY_SETTLE`
* `amount (NUMERIC(20,8))` *(signed: `+` credit, `-` debit)*
* `balance_after (NUMERIC(20,8))`
* `created_at (TIMESTAMPTZ)`

### `outbox_events` (Transactional Outbox)
* `id (BIGSERIAL PK)`, `aggregate_type`, `aggregate_id`, `payload (JSONB)`, `published (BOOLEAN DEFAULT FALSE)`, `created_at`
* Guarantees zero lost execution/notification events without needing Kafka in Stages 0–4.

---

## 2. TimescaleDB Time-Series Tables (Market Data)

### `candles_1m` (Hypertable)
* `time (TIMESTAMPTZ NOT NULL)`, `symbol_id (INT4 NOT NULL)`
* `open`, `high`, `low`, `close` (`NUMERIC(20,8)`), `volume (NUMERIC(24,8))`, `open_interest (BIGINT NULL)`
* **Primary Key:** `(symbol_id, time)`
* **Chunk Interval:** `7 days`
* **Compression Policy:** Compress chunks older than `7 days` (`segmentby = 'symbol_id'`, `orderby = 'time DESC'`) → ~85–90% disk savings.

### Continuous Aggregates (Auto-Rolled Up by TimescaleDB)
* `candles_5m`, `candles_15m`, `candles_1h`, `candles_1d` — Materialized views refreshed automatically from `candles_1m` so Erandil never needs extra API calls for higher timeframes.

### `recorded_ticks` (Hypertable — For Replay & HF Archive)
* `time (TIMESTAMPTZ NOT NULL)`, `symbol_id (INT4 NOT NULL)`
* `ltp`, `bid`, `ask`, `bid_qty`, `ask_qty`, `last_qty`, `open_interest`
* **Chunk Interval:** `1 day`, compressed after `3 days`.

---

## 3. Broker Credentials Table (Encrypted)
* `broker_connections`: `id`, `user_id`, `provider` (`UPSTOX | ANGEL_ONE | ALPACA`), `encrypted_credentials (BYTEA — AES-256-GCM)`, `access_token_expires_at`, `status`
