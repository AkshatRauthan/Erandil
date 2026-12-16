# Trade Execution Infrastructure — Complete Blueprint (Equity, Futures, Options & Crypto)

> **Goal:** Upgrade Erandil’s execution core from basic Market/Limit/SL fills into a **complete, institutional-grade retail & pro execution engine** supporting every order type, validity modifier, modification flow, multi-leg option basket, and automated lifecycle daemon across **Equity**, **Futures**, **Options**, and **Crypto**.

![Erandil Complete Trade Execution Infrastructure](./assets/erandil-execution-infra.jpg)

---

## 1. Full Order Types & Execution Modifiers

### A. Order Types
| Order Type | Trigger / Resting Behavior | Fill Price Rule | Supported Segments |
| :--- | :--- | :--- | :--- |
| **`MARKET`** | Executes immediately against live book | BUY at `ask` / SELL at `bid` (walking L2 depth for slippage) | All |
| **`LIMIT`** | Fills if marketable (`buy >= ask` / `sell <= bid`), else rests in `BTreeMap` price-time book | Limit price or better | All |
| **`SL` (Stop-Loss Limit)** | Dormant until `ltp >= trigger` (BUY) or `ltp <= trigger` (SELL); promotes to `LIMIT` | `limit_price` or better | All |
| **`SL_M` (Stop-Loss Market)** | Dormant until triggered; promotes to `MARKET` | Market Bid/Ask + slippage | Equity, Futures, Crypto |
| **`TRAILING_SL`** | `trail_offset` (`₹`/`$` or `%`); trigger price ratchets favorably as `ltp` moves in profit, never moves backward | Market/Limit on trigger | All |
| **`BRACKET` (BO — OCO)** | Entry order + linked **Target (`LIMIT`)** + **Stop-Loss (`SL_M`)**; when either exit leg fills, the other is atomically cancelled (**OCO**) | Entry fill spawns OCO legs | Intraday Equity, Futures, Crypto |
| **`COVER` (CO)** | Entry order + mandatory protective `SL_M` leg (allows higher intraday leverage) | Entry fill arms SL leg | Intraday Equity, Futures |
| **`GTT` (Good-Till-Triggered)** | Long-lived price alert/order (up to 365 days) armed in DB; fires order when target/SL condition hits | Market/Limit on trigger | Equity Delivery, Crypto |

### B. Time-in-Force (Validity) & Pro Modifiers
* **`DAY`:** Active until market close (`15:30 IST` India / `16:00 EST` US), then auto-cancelled and margin released.
* **`IOC` (Immediate-or-Cancel):** Fills whatever quantity is immediately available in the book; cancels any unfilled remainder instantly (never rests).
* **`FOK` (Fill-or-Kill):** Must fill 100% of `qty` immediately or reject/cancel with zero partial fill.
* **`GTC` (Good-Till-Cancelled):** Persists across sessions until filled or cancelled (Crypto & US Equities).
* **`POST_ONLY` (Maker-Only):** Rejected if it would cross the spread immediately (ensures maker fee tier).
* **`REDUCE_ONLY`:** Allowed only if it reduces an existing open position; capped at `abs(position.net_qty)` so it can never flip a position.
* **`disclosed_qty` (Iceberg / Freeze-Qty Slicer):** Automatically slices large orders (e.g., NSE NIFTY orders exceeding freeze quantity `1,800` qty) into sequential child orders.

---

## 2. Order Modification, Cancellation & Position Actions

1. **`PATCH /api/v1/orders/{id}` (In-Place Modify):**
   * Allowed on `OPEN` and `PARTIALLY_FILLED` orders (`qty`, `limit_price`, `trigger_price`, `order_type`).
   * **Delta Margin Check:** Compute `new_required_margin - old_reserved_margin`. If positive, lock additional cash (`FOR UPDATE`); if negative, release excess cash back to `available_cash` immediately.
   * Updates the resting order inside its `InstrumentShard` (resetting time priority if price/qty increased, preserving priority if qty decreased).
2. **`DELETE /api/v1/orders/{id}` & `DELETE /api/v1/orders` (Cancel / Cancel-All):**
   * Atomically removes from shard book, sets `CANCELLED`, and releases `reserved_margin`.
3. **One-Click Position Actions:**
   * **`EXIT` (Square-Off):** Places an opposite `MARKET` (`REDUCE_ONLY`) order for `abs(net_qty)`.
   * **`REVERSE` (Flip Position):** Closes existing position and opens equal opposite position in one atomic flow.

---

## 3. Segment-Specific Execution & Margin Rules

### A. Equity (`NSE`, `BSE`, `NASDAQ`, `NYSE`)
* **Product Modes:**
  * `CNC` (Delivery): 100% cash upfront on `BUY`; `SELL` requires existing holdings (no naked shorting).
  * `MIS` (Intraday): 5x leverage (`20%` margin), **allows intraday short-selling**, mandatory auto-square-off at `15:15 IST` / `15:45 EST`.
* **Circuit Bands:** Reject orders outside daily Upper/Lower circuit limits.
* **Realistic Indian Equity Charges:** Brokerage (`₹0` CNC / `₹20` or `0.03%` MIS), STT (`0.1%` CNC / `0.025%` MIS sell), Exchange Txn (`0.00325%`), Stamp Duty, SEBI charges, `18%` GST on brokerage+txn.

### B. Futures (`NFO`, `BINANCE_PERP`)
* **Strict Lot Size & Freeze Qty:** `qty % lot_size == 0`; auto-slice above exchange freeze limit.
* **Margin:** `NRML` (~15% SPAN+Exposure) / `MIS` (~10% intraday).
* **Crypto Perpetuals:**
  * User-selectable leverage (`1x–20x`) and `ISOLATED` vs `CROSS` margin mode.
  * Triggers (`SL` / `Liquidation`) can evaluate against **Mark Price** (preventing wick manipulation) or **Last Price**.
  * Maker (`2 bps`) vs Taker (`5 bps`) fee tiers.

### C. Options (`NFO` & `US` — `CE` / `PE`)
* **Option Buyer (`BUY`):** Pays 100% `premium * qty` upfront (no leverage).
* **Option Seller / Writer (`SELL`):**
  * **Naked Short:** SPAN + Exposure margin (~15% underlying notional + premium).
  * **Hedged Spread Benefit:** If the account holds a protective long leg on the same underlying/expiry (e.g., **Bull Call Spread** or **Iron Condor**), reduce blocked margin to **Max Defined Loss** (`|K1 - K2| * qty - net_credit`).
* **Multi-Leg Strategy Basket (`POST /api/v1/orders/basket`):**
  * Automatically sorts legs to execute **`BUY` (hedge) legs first**, then **`SELL` (short) legs**, so users get instant hedge margin relief without failing pre-trade RMS!

---

## 4. Realistic Matching & Liquidity Model

1. **L2 Depth Walk (`erandil-engine`):**
   * When L2 `OrderBookSnapshot` (`bids[]`, `asks[]`) is available (Binance `@depth@100ms` / Upstox 20-level depth), Market and marketable Limit orders walk levels sequentially (`level_0`, `level_1`, ...) to compute exact VWAP fill price and multi-level slippage.
2. **Partial Fills:**
   * If a Limit order's `qty` exceeds available top-of-book liquidity on a tick, fill `available_qty` (`status = PARTIALLY_FILLED`), settle that partial `Fill`, and leave `remaining_qty` resting (or cancel remainder if `IOC`).

---

## 5. Automated Risk & Lifecycle Daemons (Background Workers)

1. **Live Liquidation Daemon (`1s` / On-Tick):**
   * Runs `evaluate_liquidation` on accounts with leveraged `PERP` / `FUTURE` / `MIS` / short `OPTION` positions.
   * When `Equity < Maintenance Margin`: auto-cancels open resting orders to free margin first; if still breached, fires a `MARKET` liquidation order and records a `LIQUIDATION` ledger entry.
2. **Intraday Auto-Square-Off Cron:**
   * **`15:15 IST` (India) / `15:45 EST` (US):** Auto-squares off all open `MIS` & `CO`/`BO` intraday positions and cancels pending `MIS` orders.
3. **`DAY` Order Expiry Cron (`15:30 IST` / `16:00 EST`):**
   * Cancels all remaining `DAY`-validity `OPEN` orders and releases blocked margin.
4. **Options & Futures Expiry Engine (`15:30 IST` on Expiry Date):**
   * **ITM Options:** Auto-settled at intrinsic value (`max(0, Spot - Strike)` for `CE`, `max(0, Strike - Spot)` for `PE`).
   * **OTM Options:** Expire worthless (`0`), releasing writer margin.
   * **Futures:** Cash-settled at final closing spot price.
5. **Crypto Perp 8h Funding Rate (`00:00`, `08:00`, `16:00 UTC`):**
   * Credits/debits `Position Notional * Funding Rate` in `ledger_entries` (`FUNDING_RATE`).

---

## 6. Implementation Sub-Stages (E1 → E4)

* **Stage E1 — Core Execution Completeness:**
  * `PATCH /api/v1/orders/{id}` (Modify order + delta margin), `IOC` / `FOK` / `DAY` / `GTC` / `POST_ONLY` / `REDUCE_ONLY`, Partial Fills, and L2 Depth Walk.
* **Stage E2 — Pro Order Types:**
  * `TRAILING_SL` (ratcheting trigger), `BRACKET` (Entry + Target + SL OCO), `COVER`, `GTT`, and `Iceberg / Freeze-Qty` auto-slicer.
* **Stage E3 — Segment & Multi-Leg Intelligence:**
  * Hedged Option Spread Margin Calculator, Multi-Leg Basket Executor (`BUY`-first ordering), and realistic Indian Equity/F&O tax & fee calculator.
* **Stage E4 — Automated Lifecycle Daemons:**
  * Live Liquidation Daemon, `15:15 IST` MIS Square-Off, `DAY` Order Expiry, Options/Futures Expiry Settlement, and 8h Crypto Perp Funding.
