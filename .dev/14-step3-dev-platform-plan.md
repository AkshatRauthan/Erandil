# Erandil — Step 3 (P1/P2): API Hardening, Developer Portal & Polyglot SDKs

**Scope:** Idempotency, Distributed Rate Limiting, Granular RBAC Scopes, OpenAPI 3.1 Spec Generation, Standalone Developer Portal (`apps/developer-portal`), Python Quant SDK (`sdk/erandil-py`), and TypeScript SDK (`sdk/erandil-ts`).

**Existing Primitives Leveraged:**

- `crates/erandil-api/src/modules/developer/` (API keys, webhooks, inbound webhook tokens, deployments, telemetry)
- `crates/erandil-api/src/ws_dev.rs` (`/ws/v1/stream`)
- `migrations/0009_strategy_runner_dev_api_webhooks.sql`

**Execution Order:** `3A` $\rightarrow$ `3B` $\rightarrow$ `3C` $\rightarrow$ `3D`

## Sub-Step 3A: API Production Hardening & OpenAPI 3.1 (`erandil-api`)

**Goal:** Harden all developer-facing REST and WebSocket endpoints with Redis-backed idempotency, atomic Token Bucket rate limiting, granular RBAC scopes, and an auto-generated OpenAPI 3.1 specification.

### 3A.1 SQL Migration (`migrations/0013_dev_api_rbac_hardening.sql`)

Extend the existing `api_keys` table from `0009_strategy_runner_dev_api_webhooks.sql` with granular scopes, IP allowlisting, and rate-limit tiers:

```sql
ALTER TABLE api_keys
    ADD COLUMN IF NOT EXISTS scopes            TEXT[] NOT NULL DEFAULT ARRAY['read:market', 'read:portfolio'],
    ADD COLUMN IF NOT EXISTS ip_allowlist      CIDR[] DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS rate_limit_rps    INT NOT NULL DEFAULT 10,
    ADD COLUMN IF NOT EXISTS order_limit_rps   INT NOT NULL DEFAULT 5,
    ADD COLUMN IF NOT EXISTS expires_at        TIMESTAMPTZ DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_api_keys_active ON api_keys (key_prefix) WHERE revoked_at IS NULL;
```

### 3A.2 File & Module Structure

- crates/erandil-api/src/middleware/idempotency.rs *(NEW)* — Axum middleware for `X-Idempotency-Key`.
- crates/erandil-api/src/middleware/rate_limit.rs *(NEW)* — Atomic Redis Lua Token Bucket limiter.
- crates/erandil-api/src/middleware/rbac.rs *(NEW)* — Scope + IP allowlist + expiry enforcer.
- crates/erandil-api/src/openapi.rs *(NEW)* — `utoipa::OpenApi` spec builder mounted at `GET /api/v1/openapi.json`.
- crates/erandil-api/src/modules/developer/mod.rs *(MODIFY)* — Add scope validation, webhook DLQ replay endpoint (`POST /api/v1/dev/webhooks/deliveries/:id/replay`), and OpenAPI annotations.

### 3A.3 Core Rust Signatures & Mechanics

#### 1. Granular RBAC Scopes (`rbac.rs`)

```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum ApiScope {
    ReadMarket,      // "read:market"
    ReadPortfolio,   // "read:portfolio"
    TradeEquity,     // "trade:equity"
    TradeFno,        // "trade:fno"
    TradeCrypto,     // "trade:crypto"
    AdminWebhooks,   // "admin:webhooks"
}

pub struct AuthenticatedApiKey {
    pub key_id: uuid::Uuid,
    pub user_id: uuid::Uuid,
    pub scopes: Vec<ApiScope>,
    pub rate_limit_rps: u32,
    pub order_limit_rps: u32,
}

impl AuthenticatedApiKey {
    pub fn require_scope(&self, required: ApiScope) -> Result<(), ApiError>;
    pub fn require_trade_scope_for_segment(&self, segment: &str) -> Result<(), ApiError>;
}
```

- **Segment Isolation Rule:** An API key with `trade:crypto` **cannot** submit orders to `EQUITY_IN`, `EQUITY_US`, or `FNO_IN` (returns `403 Forbidden` with `INSUFFICIENT_SCOPE`).
- **Expiry & IP Check:** Reject expired keys (`expires_at < NOW()`) with `401 Unauthorized` and non-allowlisted IPs with `403 Forbidden`.

#### 2. Idempotency Middleware (`idempotency.rs`)

- Applies to `POST /api/v1/orders`, `POST /api/v1/dev/inbound/:token`, and `POST /api/v1/rms/cooldown`.
- Reads `X-Idempotency-Key` header (must be valid UUID or $\le 64$ ASCII chars).
- **Redis Flow:**
  1. Key: `idem:{user_id}:{idempotency_key}`.
  2. Execute `SET key "IN_FLIGHT" NX EX 86400`.
  3. If key already exists:
     - If value is `"IN_FLIGHT"` $\rightarrow$ return `409 Conflict` (`IDEMPOTENCY_IN_FLIGHT`).
     - Else $\rightarrow$ return cached `{ status, body }` with header `X-Idempotency-Replayed: true`.
  4. On handler completion $\rightarrow$ overwrite Redis key with serialized `{ status, body }` (`EX 86400`).

#### 3. Distributed Token Bucket Rate Limiter (`rate_limit.rs`)

- Uses an atomic **Redis Lua script** per `(api_key_id, bucket_type)` where `bucket_type` is `"order"` (for order mutation routes) or `"read"` (for all other routes).
- **Response Headers (Always Emitted):**
  - `X-RateLimit-Limit: <rps>`
  - `X-RateLimit-Remaining: <tokens_left>`
  - `Retry-After: <seconds>` (only on `429 Too Many Requests`).

#### 4. OpenAPI 3.1 Spec (`openapi.rs`)

- Add `utoipa = { version = "5", features = ["axum_extras", "chrono", "uuid", "decimal"] }` to `crates/erandil-api/Cargo.toml`.
- Annotate core developer, order, portfolio, RMS, and webhook DTOs with `#[derive(ToSchema)]` and handlers with `#[utoipa::path(...)]`.
- Mount `GET /api/v1/openapi.json` (public, cached in memory via `OnceLock`).

### 3A.4 Verification Tests (3A)

- `test_idempotency_prevents_duplicate_order`: Fire two identical `POST /api/v1/orders` requests with the same `X-Idempotency-Key` $\rightarrow$ assert only 1 order enters `OrderQueue` and the 2nd response has `X-Idempotency-Replayed: true`.
- `test_token_bucket_429_and_headers`: Burst `order_limit_rps + 2` requests in 100ms $\rightarrow$ assert request `N+1` returns `429` with `Retry-After >= 1` and `X-RateLimit-Remaining: 0`.
- `test_rbac_segment_isolation`: Use a `trade:crypto`-only key to submit an `FNO_IN` order $\rightarrow$ assert `403 Forbidden`.
- `test_openapi_json_valid`: `GET /api/v1/openapi.json` returns `200 OK` with `"openapi": "3.1.0"` and all `/api/v1/` paths present.

## Sub-Step 3B: Standalone Developer Portal (`apps/developer-portal/`)

**Goal:** Build a dedicated, lightweight Vite + React + TypeScript + Tailwind application matching Erandil's `#0B0E14` institutional aesthetic so quant and PineScript developers have a focused workspace separate from the trading terminal.

### 3B.1 Directory & Module Structure

```text
apps/developer-portal/
├── package.json                  # Vite 6, React 19, TypeScript, Tailwind CSS, Lucide Icons
├── vite.config.ts                # Dev proxy -> erandil-api (localhost:8080)
└── src/
    ├── App.tsx                   # Sidebar nav + Auth (JWT / API Key session)
    ├── lib/api.ts                # Typed fetch wrapper for /api/v1/dev/*
    └── pages/
        ├── ApiKeysPage.tsx       # Create/Revoke keys, RBAC scope checkboxes, IP allowlist, one-time secret copy
        ├── ApiExplorerPage.tsx   # Fetches /api/v1/openapi.json -> interactive "Try It" console
        ├── WebhooksPage.tsx      # Outbound webhook endpoints, delivery logs, HMAC-SHA256 verifier, 1-click DLQ Replay
        └── TradingViewWizard.tsx # PineScript Alert-to-Order JSON + Inbound Webhook URL generator
```

### 3B.2 Key Feature Specifications

1. **API Key RBAC Manager (`ApiKeysPage.tsx`):**
   - Scope matrix grouped cleanly by **Read** (`read:market`, `read:portfolio`), **Trade** (`trade:equity`, `trade:fno`, `trade:crypto`), and **Admin** (`admin:webhooks`).
   - Optional CIDR IP allowlist input (e.g., `203.0.113.10/32`) and expiry selector (`30d`, `90d`, `Never`).
   - Displays the raw secret **once** on creation with a copy button and security warning.
2. **Interactive OpenAPI Explorer (`ApiExplorerPage.tsx`):**
   - Dynamically parses `GET /api/v1/openapi.json`.
   - Allows developers to select any endpoint, auto-populates a sample JSON body from the schema, attaches their active API key + auto-generated `X-Idempotency-Key` UUID, executes live against their paper account, and displays status code, latency (`ms`), rate-limit headers, and formatted JSON response.
3. **Webhook Delivery & DLQ Replay Inspector (`WebhooksPage.tsx`):**
   - Table of recent webhook deliveries: `Event Type`, `HTTP Status`, `Latency`, `Attempt #`, `Payload`, and `Response Body`.
   - **1-Click DLQ Replay:** Calls `POST /api/v1/dev/webhooks/deliveries/:id/replay` for failed deliveries.
   - **HMAC-SHA256 Verification Snippet:** Copy-ready Python/Node/Rust snippet showing how to verify the `X-Erandil-Signature` header.
4. **TradingView PineScript Webhook Wizard (`TradingViewWizard.tsx`):**
   - Interactive form: Select `Inbound Token`, `Segment` (`EQUITY_IN`, `EQUITY_US`, `FNO_IN`, `CRYPTO`), `Order Type` (`MARKET` / `LIMIT`), `Qty / Lot Mode`, and optional `Bracket (SL% / TP%)`.
   - Generates:
     1. **Webhook URL:** `https://api.erandil.io/api/v1/dev/inbound/{token}`
     2. **Ready-to-paste TradingView Alert Message JSON:**
        ```json
        {
          "segment": "FNO_IN",
          "symbol": "{{ticker}}",
          "side": "{{strategy.order.action}}",
          "qty": 50,
          "order_type": "MARKET",
          "bracket": { "sl_pct": 1.0, "tp_pct": 2.5 },
          "idempotency_key": "{{timenow}}-{{ticker}}"
        }
        ```
     3. **"Send Test Alert" Button:** Fires a dry-run/paper test payload directly to the inbound endpoint and displays the resulting order status.

### 3B.3 Verification Tests (3B)

- `npm run build` compiles with zero TypeScript errors.
- Playwright/Vitest smoke test: Create API key with `trade:crypto`, verify TradingView Wizard generates valid JSON with `{{ticker}}` placeholders, and verify OpenAPI Explorer renders endpoints from `/api/v1/openapi.json`.

## Sub-Step 3C: Python Quant SDK (`sdk/erandil-py/`)

**Goal:** Ship a clean, ergonomic Python SDK (`erandil`) built for Jupyter Notebooks, Polars/Pandas researchers, and live algorithmic traders with **backtest-to-live strategy parity**.

### 3C.1 Package Layout

```text
sdk/erandil-py/
├── pyproject.toml                # hatchling, httpx, websockets, pydantic>=2, optional [data]: polars, pandas
├── src/erandil/
│   ├── __init__.py
│   ├── models.py                 # Pydantic v2 models (Order, Fill, Position, Tick, OrderBook, CoachSnapshot)
│   ├── client.py                 # AsyncErandilClient (httpx.AsyncClient + auto X-Idempotency-Key + retry on 429)
│   ├── sync_client.py            # ErandilClient (synchronous wrapper for Jupyter/scripts)
│   ├── stream.py                 # ErandilStream (async /ws/v1/stream with auto-reconnect & heartbeat)
│   ├── dataframes.py             # to_polars() / to_pandas() helpers for OHLCV, fills, and journal trades
│   └── strategy.py               # Base Strategy class with backtest-to-live parity
└── tests/
    ├── test_client.py
    ├── test_stream.py
    └── test_strategy.py
```

### 3C.2 Core Python Signatures

```python
# src/erandil/client.py
class AsyncErandilClient:
    def __init__(self, api_key: str, base_url: str = "http://localhost:8080"): ...
    async def place_order(self, segment: str, symbol: str, side: str, qty: float,
                          order_type: str = "MARKET", price: float | None = None,
                          idempotency_key: str | None = None) -> OrderResponse: ...
    async def preview_order(self, ...) -> OrderPreview: ...
    async def get_positions(self, segment: str) -> list[Position]: ...
    async def get_ohlcv(self, segment: str, symbol: str, interval: str = "1m", limit: int = 500) -> list[Bar]: ...
    async def get_coach_snapshot(self, segment: str, days: int = 30) -> CoachSnapshot: ...

# src/erandil/strategy.py (Backtest-to-Live Parity)
class Strategy(ABC):
    def __init__(self, segment: str, symbols: list[str]): ...
    @abstractmethod
    async def on_bar(self, bar: Bar, ctx: StrategyContext) -> None: ...
    async def on_fill(self, fill: Fill, ctx: StrategyContext) -> None: ...

    async def run_live(self, client: AsyncErandilClient) -> None:
        """Attaches to /ws/v1/stream and routes live bars/fills to on_bar/on_fill."""
    def run_backtest(self, bars: list[Bar], initial_capital: float = 100_000.0) -> BacktestResult:
        """Runs the exact same Strategy subclass against historical bars locally."""
```

### 3C.3 Verification Tests (3C)

- `pytest tests/test_client.py`: Mock `httpx` transport to verify `X-Idempotency-Key` auto-injection and automatic backoff on `429 Retry-After`.
- `pytest tests/test_strategy.py`: Run a sample `SmaCrossover(Strategy)` via `run_backtest()` and assert deterministic fills and equity curve output.
- `pytest tests/test_dataframes.py`: Verify `ohlcv_to_polars()` and `ohlcv_to_pandas()` return properly typed datetime/float columns.

## Sub-Step 3D: TypeScript / Node SDK (`sdk/erandil-ts/`)

**Goal:** Provide a zero-bloat, strictly typed TypeScript SDK (`@erandil/sdk`) for Node.js bots, Next.js dashboards, and custom execution scripts.

### 3D.1 Package Layout

```text
sdk/erandil-ts/
├── package.json                  # tsup (ESM + CJS + .d.ts), vitest
├── tsconfig.json
└── src/
    ├── index.ts
    ├── types.ts                  # Strict TS interfaces matching OpenAPI 3.1 schemas
    ├── client.ts                 # ErandilClient (native fetch, X-Idempotency-Key, 429 retry)
    └── stream.ts                 # ErandilStream (auto-reconnecting /ws/v1/stream + local L2 orderbook cache)
```

### 3D.2 Core TypeScript Signatures

```typescript
// src/client.ts
export class ErandilClient {
  constructor(config: { apiKey: string; baseUrl?: string; maxRetries?: number });
  placeOrder(req: PlaceOrderRequest, idempotencyKey?: string): Promise<OrderResponse>;
  previewOrder(req: PlaceOrderRequest): Promise<OrderPreview>;
  getPositions(segment: Segment): Promise<Position[]>;
  getRmsStatus(segment: Segment): Promise<RmsStatus>;
  activateCooldown(segment: Segment, durationMins?: number): Promise<RmsStatus>;
}

// src/stream.ts
export class ErandilStream extends EventEmitter {
  constructor(config: { apiKey: string; wsUrl: string; reconnectDelayMs?: number });
  connect(): void;
  subscribe(channels: Array<{ channel: 'orderbook' | 'trades' | 'orders' | 'positions' | 'rms'; segment: Segment; symbol?: string }>): void;
  getOrderBook(segment: Segment, symbol: string): OrderBookSnapshot | undefined;
  close(): void;
}
```

### 3D.3 Verification Tests (3D)

- `vitest run`:
  - `client.test.ts`: Verify `X-Api-Key` and `X-Idempotency-Key` headers are attached, and `429` responses respect `Retry-After`.
  - `stream.test.ts`: Simulate WebSocket disconnect $\rightarrow$ assert exponential backoff reconnect and automatic channel re-subscription.

## Definition of Done (Step 3 Sign-Off)

- [ ] `erandil-api` enforces `X-Idempotency-Key` (Redis `SET NX EX 86400`), atomic Redis Token Bucket rate limiting (`X-RateLimit-Remaining`, `Retry-After`), and granular RBAC scopes + IP allowlist.
- [ ] `GET /api/v1/openapi.json` serves a valid OpenAPI 3.1 spec covering all developer & trading endpoints.
- [ ] Standalone Developer Portal (`apps/developer-portal`) runs cleanly with API Key RBAC Manager, Interactive OpenAPI Explorer, Webhook DLQ Replay Inspector, and TradingView PineScript Webhook Wizard.
- [ ] `sdk/erandil-py` passes `pytest` with async/sync clients, Polars/Pandas helpers, and `erandil.Strategy` parity runner.
- [ ] `sdk/erandil-ts` builds ESM/CJS/types cleanly and passes `vitest` for REST + auto-reconnecting `/ws/v1/stream`.
