# REST API, WebSocket Protocol & Terminal UI Blueprint

---

## 1. REST API Contract (`/api/v1`)

### Auth & Accounts
* `POST /api/v1/auth/register` & `POST /api/v1/auth/login` (returns JWT + HTTP-only refresh cookie)
* `GET /api/v1/accounts` — List `LIVE_PAPER` & `REPLAY_SANDBOX` accounts with available cash, blocked margin, unrealized/realized P&L
* `POST /api/v1/accounts/:id/reset` — Reset virtual paper balance to initial capital

### Instruments, Market Data & Option Chain
* `GET /api/v1/instruments/search?q=NIFTY&exchange=NFO` — Fast autocomplete across Equity/Futures/Options/Crypto
* `GET /api/v1/candles?symbol_id=42&interval=5m&from=...&to=...` — Serves from TimescaleDB (queues background backfill if range is missing)
* `GET /api/v1/option-chain?underlying=NSE:NIFTY50&expiry=2026-12-31` — Returns `ATM ± 10` strikes with live LTP, Bid/Ask, OI, Change in OI, IV, and Black-Scholes Greeks (`Δ, Γ, Θ, ν`)

### Orders, Positions & Ledger
* `POST /api/v1/orders` *(Requires `Idempotency-Key` header)* — Submit Market / Limit / SL / SL-M order
* `POST /api/v1/orders/margin-preview` — Instant pre-trade margin & brokerage estimate before clicking Buy/Sell
* `DELETE /api/v1/orders/:id` — Cancel an open Limit/SL order & release blocked margin
* `GET /api/v1/orders` & `GET /api/v1/fills`
* `GET /api/v1/positions` & `GET /api/v1/holdings`
* `GET /api/v1/ledger` — Paginated append-only cash/margin audit history

### Replay & System Health
* `POST /api/v1/replay/sessions` — Start a `ReplayFeed` session (`date`, `speed: 1x|2x|5x|10x`, `symbols[]`)
* `PATCH /api/v1/replay/sessions/:id` — `pause | resume | seek | set_speed`
* `GET /health` & `GET /metrics` (Prometheus scrape endpoint)

---

## 2. WebSocket Protocol (`/ws/stream`)

### Client → Server Messages
```json
{ "op": "subscribe", "mode": "quote", "symbols": ["NSE:RELIANCE", "BINANCE:BTCUSDT"] }
{ "op": "subscribe", "mode": "depth", "symbols": ["BINANCE:BTCUSDT"] }
{ "op": "unsubscribe", "symbols": ["NSE:RELIANCE"] }
```
*Note: Subscribing/unsubscribing automatically updates the reference count in `DynamicSubscriptionManager`.*

### Server → Client Messages
* **Conflated Tick Batch (every 50ms):**
  ```json
  { "type": "ticks", "data": [{ "id": 42, "ltp": "2951.25", "bid": "2951.00", "ask": "2951.50", "oi": 4500120, "ts": 1797350000123 }] }
  ```
* **Execution / Order Update (Immediate, never conflated):**
  ```json
  { "type": "order_update", "order_id": "...", "status": "FILLED", "avg_price": "2951.50", "filled_qty": "10" }
  ```
* **Feed Health Alert:**
  ```json
  { "type": "feed_status", "exchange": "NSE", "status": "DEGRADED", "staleness_ms": 6200 }
  ```

---

## 3. Zerodha Kite-Inspired Terminal UI (`web/`)

1. **Top Ticker Bar:** Live `NIFTY 50`, `BANKNIFTY`, `SENSEX`, `BTCUSDT`, `SPY` + Market Status pill (`LIVE | REPLAY | DEGRADED`) + Account Margin summary.
2. **Left Watchlist Panel:** Multi-tab watchlists (e.g., *NSE F&O*, *US Tech*, *Crypto*), live `% change`, instant **B / S / Chart / Depth** hover actions.
3. **Center Workspace:**
   * **TradingView Lightweight Charts** (`1m`, `5m`, `15m`, `1h`, `1d`) with live candlestick updates, volume, and trade entry/exit markers.
   * **Option Chain Tab:** Straddle-style layout (`Calls | Strike | Puts`) with live OI bars, IV, and Greeks (`Δ, Θ`).
   * **Replay Control Bar** (visible in Replay mode): Play/Pause, `1x–10x` speed, timeline scrubber.
4. **Floating / Docked Order Ticket:** Buy/Sell toggle, `MIS | CNC | NRML | PERP`, `Market | Limit | SL`, Lot/Qty stepper, live **Required Margin & Est. Brokerage** preview.
5. **Bottom Portfolio Dock:** Tabs for **Open Orders**, **Executed Trades**, **Positions (Live MTM)**, **Holdings**, **Ledger**, and **P&L Analytics / Win-Rate Journal**.
