# Plan 2: High-Frequency (HF) vs. Rate-Limited Data Map

> **Goal:** Know *exactly* where Erandil can capture true sub-second/tick-by-tick market data at zero cost—and where exchange licensing, symbol caps, or REST throttling impose hard ceilings.

![Erandil High-Frequency vs. Rate-Limited Data Map](./assets/erandil-hf-vs-ratelimits.jpg)

---

## 1. Master High-Frequency vs. Rate-Limit Matrix

| Market & Segment | Provider | True HF Tick-by-Tick? | Hard Limits & Bottlenecks | Capture Strategy |
| :--- | :--- | :--- | :--- | :--- |
| **Crypto Spot & Futures** | **Binance Public WS** *(Coinbase / OKX / Kraken backups)* | **YES — Unthrottled HF** | • **Zero per-tick rate limit**<br>• Every trade (`@trade`) + `100ms` L2 depth (`@depth@100ms`)<br>• Max streams per socket (~1,024) & mandatory **24h reconnect**<br>• Must answer `ping` within 10m (sent every 3m) | Stream live 24/7; shard across multiple WebSockets if subscribing to >500 pairs; record ticks locally. |
| **India Equity & F&O** *(With Free Broker Account)* | **Upstox V3 WS / Angel One WS v2 / DhanHQ WS** | **YES — Sub-second Exchange Ticks** | • **Zero per-tick billing or tick throttling**<br>• **Instrument Cap:** e.g., Upstox V3 allows up to **5,000 keys** in LTPC mode (2–5 sockets); DhanHQ allows **5,000/socket** (up to 5 sockets)<br>• Full 20/200-level depth modes carry tighter symbol caps | Use a **Dynamic Subscription Manager** to subscribe only to active watchlists, open positions, and **ATM ± 10** option strikes. |
| **India Equity & F&O** *(Without Broker Account)* | **Yahoo Finance / NSE Website** | **NO — Heavy Throttling** | • NSE website uses strict **Cloudflare / anti-bot walls** (breaks & IP-bans)<br>• Yahoo Finance is **REST polling only** (HTTP 429 if polled aggressively)<br>• Zero L2 order book or F&O tick stream | Never scrape NSE in production. Use Yahoo only as a 5–15s fallback poller; rely on broker WS or `ReplayFeed` for HF. |
| **US Equities** | **Alpaca IEX WS / Finnhub Free WS** | **PARTIAL — Fast WS, Incomplete Volume** | • **Strict Symbol Cap:** **30 symbols** (Alpaca Free) / **50 symbols** (Finnhub Free)<br>• Alpaca Free uses **IEX only (~2–4% of US market volume)**, missing consolidated SIP prints & off-exchange volume<br>• Finnhub free is **personal/dev use only** | Use Dynamic Subscription Manager to stay strictly ≤30 symbols; clearly surface "IEX Feed" badge on US equities. |
| **US Options** | **Alpaca Free Options WS** | **NO — Indicative Only** | • **30-symbol cap** across the WebSocket<br>• **Indicative pricing feed** (not real-time OPRA NBBO)<br>• Historical options data only starts **Feb 2024+** | Good for learning option mechanics & UI flow; do **not** treat fills as institutional NBBO accuracy. |
| **Historical Data (All Markets)** | **Binance / Upstox / Angel / Alpaca / Finnhub REST** | **NO — All REST APIs Are Rate-Limited** | • **Binance REST:** 6,000 weight/min per IP (1,000 candles/req)<br>• **Upstox REST:** ~25 req/sec<br>• **Finnhub REST:** 60 req/min & 30 req/sec burst cap<br>• **Angel One:** Strict per-sec/per-min limits on `getCandleData` | **Backfill slowly once → store forever in TimescaleDB.** Never proxy user chart loads straight to external REST APIs. |

---

## 2. How to Work Around Symbol Caps & Rate Limits

### A. Dynamic Subscription Manager (Reference-Counted Feed Router)
Because free feeds cannot stream 50,000+ NSE F&O strikes or thousands of US stocks simultaneously:
1. Maintain a `DashMap<InstrumentId, usize>` of active subscribers inside `erandil-feed`.
2. **Who increments ref-counts?**
   * Active browser WebSocket tabs viewing a chart or watchlist
   * Any instrument with an **Open Limit / Stop-Loss order** (must stay subscribed so triggers fire!)
   * Any instrument with an **Open Position** (for live MTM P&L and margin/liquidation checks)
   * Option Chain window: automatically subscribes to `ATM ± 10` strikes around the underlying spot price, and **unsubscribes** old strikes if the index moves away and no open orders/positions exist there.
3. Result: Even with a **30-symbol cap (US)** or **5,000-symbol cap (India)**, every active user gets sub-second live ticks.

### B. Local Tick & Candle Archive ("Capture Once, Replay Forever")
* While users trade during live market hours (09:15–15:30 IST for India, 09:30–16:00 EST for US), Erandil asynchronously saves the incoming ticks and `1m` candles into TimescaleDB.
* Over time, Erandil builds its **own zero-rate-limit HF historical database** for instant chart loading and weekend/night Market Replay.
