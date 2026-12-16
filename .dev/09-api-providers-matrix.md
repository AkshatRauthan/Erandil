# Free Market Data APIs — Complete Comparison Matrix

> **Purpose:** Reference guide for every market-data API integrated (or planned) in **Erandil**, detailing **what segments they support**, **what you get for free (₹0 / \$0)**, **exact rate limits**, and **every real-world catch/disadvantage**.

![Erandil Free Market Data APIs Matrix](./assets/erandil-api-providers-matrix.jpg)

---

## 1. Master Comparison Table

| Provider | Domains & Segments | What You Get for Free (₹0 / \$0) | Rate Limits & Caps | Disadvantages / Catches | Erandil Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Binance Public WS & REST** | Crypto Spot & USD-M Perpetual Futures | • **Zero API key needed**<br>• Every live trade (`@trade`), L1 (`@bookTicker`), L2 (`@depth@100ms`)<br>• Full historical `1m–1d` klines | • **No per-tick WS limit**<br>• **6,000 weight/min** per IP on REST (`1,000` candles/req)<br>• Max ~1,024 streams/socket | • Mandatory **24h WS disconnect** (auto-reconnect required)<br>• Must reply to `ping` within 10m<br>• Main domain geo-blocked in some regions (use `data-stream.binance.vision`) | **LIVE** (`erandil-feed/src/binance.rs`) |
| **Coinbase / OKX / Kraken WS** | Crypto Spot | • Zero-key public WebSockets for live trades & L2 order books | • Connection & subscription-rate limits per IP | • Different symbol formats (`BTC-USD` vs `BTCUSDT`)<br>• Used as Crypto backup if Binance is blocked | **Planned Backup** |
| **Alpaca Free (IEX + Options)** | US Equities (`NASDAQ`/`NYSE`) & US Options | • Free API key (no credit card)<br>• Live IEX trades & quotes WS<br>• Multi-year `1Min–1Day` US stock bars<br>• Options WS (MessagePack) & Option bars (`Feb 2024+`) | • **30 symbols max** concurrently on WS<br>• **200 req/min** REST (standard free tier) | • Equities use **IEX only (~2–4% of US volume)**, not consolidated SIP<br>• Options use **Indicative** feed, not OPRA NBBO<br>• Options history starts **Feb 2024** | **LIVE** (`erandil-feed/src/us.rs`) |
| **Finnhub Free Tier** | US Stocks, Forex, Crypto | • Free API key (no credit card)<br>• Live trade/quote WS + REST fundamentals/quotes | • **50 symbols max** on WS<br>• **60 req/min** REST (30 req/sec burst cap) | • **Strictly personal/dev use only** (commercial requires paid plan)<br>• No US Options chain WS on free tier | **Optional Alternative** |
| **Upstox API (V2 / V3)** | India Equity (`NSE`/`BSE`) & F&O (`NFO`/`BFO`/`MCX`) | • **₹0 API fee** with free Upstox account<br>• Live **Protobuf V3 WS** (LTPC + Market Depth + OI)<br>• Active **AND Expired F&O** historical candles (`/v2/expired-instruments/...`) | • Up to **5,000 instrument keys** (LTPC mode) across 2–5 sockets<br>• **~25 req/sec** REST historical | • Requires free Upstox demat/trading account<br>• Daily OAuth token expiry (needs morning token refresh) | **Config Ready** (`erandil-feed/src/india.rs`) |
| **Angel One SmartAPI** | India Equity (`NSE`/`BSE`) & F&O (`NFO`/`MCX`) | • **₹0 API fee** with free Angel One account<br>• Live **Binary WS v2.0** (LTP, OHLC, Full Quote + OI, 20-level depth)<br>• Active contract historical candles (`getCandleData`) | • Strict per-sec / per-min REST caps on `getCandleData`<br>• Instrument cap per WS session | • Requires free Angel One demat account<br>• **Expired F&O** history is limited compared to Upstox<br>• *Big Pro:* **Unattended TOTP auto-login** | **Config Ready** (`erandil-feed/src/india.rs`) |
| **DhanHQ API** | India Equity & F&O (`NSE`/`BSE`/`MCX`) | • **₹0 API fee** with Dhan account<br>• Tick-by-tick WS + **20-level / 200-level Market Depth** | • Up to **5 WS connections** × **5,000 instruments** each | • Requires Dhan demat account<br>• Binary response parsing | **Future India Option** |
| **Yahoo Finance (`.NS` / `.BO` / US)** | India Equities/Indices & US Equities | • **Zero API key / zero demat** required<br>• Works for **any** `.NS`/`.BO` stock (`RELIANCE.NS`, `^NSEI`)<br>• Multi-year daily & 7-day `1m` historical bars | • **Unofficial REST polling only**<br>• Aggressive **HTTP 429 / IP throttling** if polled fast | • Not a WebSocket (delayed/polled quotes)<br>• **No L2 order book** and **no NSE F&O option chains**<br>• Endpoint format can change without notice | **Planned Zero-Key India Equity Poller** |
| **NSE Bhavcopy** | India Equity & F&O (End-of-Day) | • **100% free official daily CSVs** from NSE archives (spot, futures, options EOD OHLC + OI) | • Daily EOD batch download only | • **End-of-day only** (no intraday `1m` or live ticks)<br>• Protected by NSE CDN headers | **Planned EOD Archive** |

---

## 2. Which Provider Powers What in Erandil?

1. **Crypto (24/7 Live + Full History):** **Binance Public WS/REST** — Zero keys, unthrottled `@trade` + `@bookTicker`, 200+ `1m` candles backfilled on startup.
2. **US Equities (Live IEX + Multi-Year History):** **Alpaca Free** — Connected via `APCA_API_KEY_ID` / `APCA_API_SECRET_KEY`, gated by `DynamicSubscriptionManager(30)`, with `SimulatedUsFeed` fallback when keys are unset.
3. **India Equity & F&O:**
   * **When broker keys are added:** **Upstox V3** (best for Protobuf WS + Expired F&O replay) or **Angel One SmartAPI** (best for unattended morning TOTP auto-login).
   * **Without broker keys (current):** `SimulatedNseFeed` (Black-Scholes `ATM ± 5` Option Chain + Futures + Equities) — optionally paired with **Yahoo `.NS`** for real historical equity candles.
