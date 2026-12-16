use crate::{DynamicFeedCmd, FeedError, MarketFeed};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use dashmap::DashMap;
use erandil_domain::{
    BookLevel, Candle, Exchange, MarketTick, OrderBookSnapshot, SymbolId, SymbolInterner,
};
use futures_util::{SinkExt, StreamExt};
use rust_decimal::Decimal;
use serde::Deserialize;
use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::broadcast;
use tokio_tungstenite::{connect_async, tungstenite::Message};
use tracing::{info, warn};

/// Real-time, zero-key Binance Spot or USD-M Futures WebSocket feed (@bookTicker + @trade).
pub struct BinanceFeed {
    symbols: Vec<String>,
    interner: Arc<SymbolInterner>,
    is_futures: bool,
    cmd_tx: Option<broadcast::Sender<DynamicFeedCmd>>,
    depth_tx: Option<broadcast::Sender<OrderBookSnapshot>>,
}

impl BinanceFeed {
    pub fn new(symbols: Vec<String>, interner: Arc<SymbolInterner>) -> Self {
        Self {
            symbols: symbols.into_iter().map(|s| s.to_lowercase()).collect(),
            interner,
            is_futures: false,
            cmd_tx: None,
            depth_tx: None,
        }
    }

    pub fn with_commands(mut self, cmd_tx: broadcast::Sender<DynamicFeedCmd>) -> Self {
        self.cmd_tx = Some(cmd_tx);
        self
    }

    pub fn with_depth(mut self, depth_tx: broadcast::Sender<OrderBookSnapshot>) -> Self {
        self.depth_tx = Some(depth_tx);
        self
    }

    pub fn new_futures(symbols: Vec<String>, interner: Arc<SymbolInterner>) -> Self {
        Self {
            symbols: symbols.into_iter().map(|s| s.to_lowercase()).collect(),
            interner,
            is_futures: true,
            cmd_tx: None,
            depth_tx: None,
        }
    }

    fn stream_urls(&self) -> Vec<String> {
        let include_depth = self.depth_tx.is_some();
        let streams: Vec<String> = self
            .symbols
            .iter()
            .flat_map(|s| {
                let mut v = vec![format!("{s}@bookTicker"), format!("{s}@trade")];
                if include_depth {
                    v.push(format!("{s}@depth20@100ms"));
                }
                v
            })
            .collect();
        let query = streams.join("/");
        if self.is_futures {
            vec![format!("wss://fstream.binance.com/stream?streams={query}")]
        } else {
            vec![
                format!("wss://stream.binance.com:443/stream?streams={query}"),
                format!("wss://data-stream.binance.vision/stream?streams={query}"),
            ]
        }
    }
}

#[derive(Debug, Deserialize)]
struct CombinedStreamMsg {
    stream: String,
    data: serde_json::Value,
}

#[derive(Debug, Deserialize)]
struct BookTickerPayload {
    s: String,
    b: String,
    #[serde(rename = "B")]
    bid_qty: String,
    a: String,
    #[serde(rename = "A")]
    ask_qty: String,
}

#[derive(Debug, Deserialize)]
struct TradePayload {
    s: String,
    p: String,
    q: String,
    #[serde(rename = "T")]
    trade_time_ms: i64,
}

#[async_trait]
impl MarketFeed for BinanceFeed {
    fn name(&self) -> &'static str {
        if self.is_futures {
            "binance-perp-ws"
        } else {
            "binance-spot-ws"
        }
    }

    async fn run(&self, tx: broadcast::Sender<MarketTick>) -> Result<(), FeedError> {
        let latest_quotes: DashMap<SymbolId, MarketTick> = DashMap::new();
        let urls = self.stream_urls();
        let suffix = if self.is_futures { "_PERP" } else { "" };
        let mut url_idx = 0usize;
        let mut backoff_secs = 1u64;
        let mut cmd_rx = self.cmd_tx.as_ref().map(|c| c.subscribe());

        loop {
            let url = &urls[url_idx % urls.len()];
            info!(feed = self.name(), %url, "connecting to Binance public stream");

            match connect_async(url).await {
                Ok((ws_stream, _)) => {
                    info!(feed = self.name(), "connected to Binance public stream");
                    backoff_secs = 1;
                    let (mut write, mut read) = ws_stream.split();
                    let mut ping_interval = tokio::time::interval(Duration::from_secs(15));
                    ping_interval.tick().await;

                    loop {
                        tokio::select! {
                            _ = ping_interval.tick() => {
                                if write.send(Message::Ping(Vec::new().into())).await.is_err() {
                                    warn!(feed = self.name(), "WebSocket ping failed; reconnecting");
                                    break;
                                }
                            }
                            msg_opt = read.next() => {
                                match msg_opt {
                                    Some(Ok(Message::Text(text))) => {
                                        if let Some(ref dtx) = self.depth_tx
                                            && let Some(snap) =
                                                parse_depth_message(&text, &self.interner, suffix)
                                        {
                                            let _ = dtx.send(snap);
                                        }
                                        if let Some(tick) = parse_combined_message(
                                            &text,
                                            &self.interner,
                                            &latest_quotes,
                                            suffix,
                                        ) {
                                            let staleness_ms =
                                                (Utc::now() - tick.timestamp).num_milliseconds().max(0);
                                            metrics::counter!("erandil_ticks_ingested_total", "exchange" => "BINANCE")
                                                .increment(1);
                                            metrics::gauge!("erandil_feed_staleness_ms", "provider" => "binance")
                                                .set(staleness_ms as f64);
                                            let _ = tx.send(tick);
                                        }
                                    }
                                    Some(Ok(Message::Ping(payload))) => {
                                        let _ = write.send(Message::Pong(payload)).await;
                                    }
                                    Some(Ok(Message::Close(_))) | None => {
                                        warn!(feed = self.name(), "Binance closed connection; reconnecting");
                                        break;
                                    }
                                    Some(Err(e)) => {
                                        warn!(feed = self.name(), error = %e, "WebSocket read error; reconnecting");
                                        break;
                                    }
                                    _ => {}
                                }
                            }
                            cmd_res = async {
                                match cmd_rx.as_mut() {
                                    Some(rx) => rx.recv().await,
                                    None => std::future::pending().await,
                                }
                            } => {
                                if let Ok(cmd) = cmd_res {
                                    let (method, sym_opt) = match cmd {
                                        DynamicFeedCmd::Subscribe { exchange: Exchange::Binance, symbol }
                                            if symbol.ends_with("_PERP") == self.is_futures =>
                                        {
                                            ("SUBSCRIBE", Some(symbol))
                                        }
                                        DynamicFeedCmd::Unsubscribe { exchange: Exchange::Binance, symbol }
                                            if symbol.ends_with("_PERP") == self.is_futures =>
                                        {
                                            ("UNSUBSCRIBE", Some(symbol))
                                        }
                                        _ => ("", None),
                                    };
                                    if let Some(sym) = sym_opt {
                                        let s = sym.trim_end_matches("_PERP").to_lowercase();
                                        let payload = serde_json::json!({
                                            "method": method,
                                            "params": [format!("{s}@bookTicker"), format!("{s}@trade")],
                                            "id": 1
                                        });
                                        info!(feed = self.name(), method, symbol = %s, "dynamic Binance WS subscription");
                                        let _ = write.send(Message::Text(payload.to_string().into())).await;
                                    }
                                }
                            }
                        }
                    }
                }
                Err(e) => {
                    warn!(feed = self.name(), error = %e, "failed to connect to Binance stream");
                    url_idx = url_idx.wrapping_add(1);
                }
            }

            metrics::counter!("erandil_feed_reconnects_total", "provider" => "binance")
                .increment(1);
            tokio::time::sleep(Duration::from_secs(backoff_secs)).await;
            backoff_secs = (backoff_secs * 2).min(30);
        }
    }
}

fn parse_combined_message(
    text: &str,
    interner: &SymbolInterner,
    latest_quotes: &DashMap<SymbolId, MarketTick>,
    symbol_suffix: &str,
) -> Option<MarketTick> {
    let envelope: CombinedStreamMsg = serde_json::from_str(text).ok()?;
    let now = Utc::now();
    let ingest_ts_ns = now.timestamp_nanos_opt().unwrap_or(0);

    if envelope.stream.ends_with("@bookTicker") {
        let bt: BookTickerPayload = serde_json::from_value(envelope.data).ok()?;
        let bid = Decimal::from_str(&bt.b).ok()?;
        let ask = Decimal::from_str(&bt.a).ok()?;
        if bid <= Decimal::ZERO || ask <= Decimal::ZERO {
            return None;
        }
        let bq = Decimal::from_str(&bt.bid_qty).ok()?;
        let aq = Decimal::from_str(&bt.ask_qty).ok()?;

        let key = format!("BINANCE:{}{}", bt.s.to_uppercase(), symbol_suffix);
        let symbol_id = interner.intern(&key);

        let mut entry = latest_quotes.entry(symbol_id).or_insert_with(|| MarketTick {
            symbol_id,
            ltp: bid,
            bid,
            ask,
            bid_qty: bq,
            ask_qty: aq,
            last_qty: Decimal::ZERO,
            volume_24h: None,
            open_interest: None,
            timestamp: now,
            ingest_ts_ns,
        });
        entry.bid = bid;
        entry.ask = ask;
        entry.bid_qty = bq;
        entry.ask_qty = aq;
        entry.timestamp = now;
        entry.ingest_ts_ns = ingest_ts_ns;
        return Some(entry.clone());
    }

    if envelope.stream.ends_with("@trade") {
        let tr: TradePayload = serde_json::from_value(envelope.data).ok()?;
        let price = Decimal::from_str(&tr.p).ok()?;
        let qty = Decimal::from_str(&tr.q).ok()?;
        let ts = DateTime::from_timestamp_millis(tr.trade_time_ms).unwrap_or(now);

        let key = format!("BINANCE:{}{}", tr.s.to_uppercase(), symbol_suffix);
        let symbol_id = interner.intern(&key);

        let mut entry = latest_quotes.entry(symbol_id).or_insert_with(|| MarketTick {
            symbol_id,
            ltp: price,
            bid: price,
            ask: price,
            bid_qty: qty,
            ask_qty: qty,
            last_qty: qty,
            volume_24h: None,
            open_interest: None,
            timestamp: ts,
            ingest_ts_ns,
        });
        entry.ltp = price;
        entry.last_qty = qty;
        entry.timestamp = ts;
        entry.ingest_ts_ns = ingest_ts_ns;
        return Some(entry.clone());
    }

    None
}

/// Fetch recent 1m historical klines from Binance public REST API (zero API key).
pub async fn fetch_recent_1m_klines(
    symbol: &str,
    symbol_id: SymbolId,
    limit: u16,
) -> Result<Vec<Candle>, FeedError> {
    fetch_binance_klines(symbol, symbol_id, "1m", limit, false).await
}

/// Fetch historical klines for any Binance Spot or Futures (`is_futures = true`) symbol and interval.
pub async fn fetch_binance_klines(
    symbol: &str,
    symbol_id: SymbolId,
    interval: &str,
    limit: u16,
    is_futures: bool,
) -> Result<Vec<Candle>, FeedError> {
    fetch_binance_klines_before(symbol, symbol_id, interval, limit, is_futures, None).await
}

/// Fetch historical klines ending before `end_time_ms` (Unix milliseconds) for infinite scroll pagination.
pub async fn fetch_binance_klines_before(
    symbol: &str,
    symbol_id: SymbolId,
    interval: &str,
    limit: u16,
    is_futures: bool,
    end_time_ms: Option<i64>,
) -> Result<Vec<Candle>, FeedError> {
    let sym = symbol.trim_end_matches("_PERP").to_uppercase();
    let limit = limit.clamp(1, 1000);
    let interval = match interval {
        "1m" | "5m" | "15m" | "1h" | "1d" => interval,
        _ => "1m",
    };
    let end_qs = end_time_ms
        .map(|ms| format!("&endTime={ms}"))
        .unwrap_or_default();
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| FeedError::Http(e.to_string()))?;

    let endpoints = if is_futures {
        vec![format!(
            "https://fapi.binance.com/fapi/v1/klines?symbol={sym}&interval={interval}&limit={limit}{end_qs}"
        )]
    } else {
        vec![
            format!(
                "https://api.binance.com/api/v3/klines?symbol={sym}&interval={interval}&limit={limit}{end_qs}"
            ),
            format!(
                "https://data-api.binance.vision/api/v3/klines?symbol={sym}&interval={interval}&limit={limit}{end_qs}"
            ),
        ]
    };

    let mut last_err = String::new();
    for url in endpoints {
        match client.get(&url).send().await {
            Ok(resp) if resp.status().is_success() => {
                let raw: Vec<Vec<serde_json::Value>> = resp
                    .json()
                    .await
                    .map_err(|e| FeedError::Parse(e.to_string()))?;

                let mut candles = Vec::with_capacity(raw.len());
                for row in raw {
                    if row.len() < 6 {
                        continue;
                    }
                    let open_ms = row[0].as_i64().unwrap_or(0);
                    let time = DateTime::from_timestamp_millis(open_ms).unwrap_or_else(Utc::now);
                    let parse_dec = |v: &serde_json::Value| -> Result<Decimal, FeedError> {
                        v.as_str()
                            .ok_or_else(|| FeedError::Parse("expected decimal string".into()))
                            .and_then(|s| {
                                Decimal::from_str(s).map_err(|e| FeedError::Parse(e.to_string()))
                            })
                    };
                    candles.push(Candle {
                        symbol_id,
                        time,
                        open: parse_dec(&row[1])?,
                        high: parse_dec(&row[2])?,
                        low: parse_dec(&row[3])?,
                        close: parse_dec(&row[4])?,
                        volume: parse_dec(&row[5])?,
                        open_interest: None,
                    });
                }
                return Ok(candles);
            }
            Ok(resp) => {
                last_err = format!("HTTP {}", resp.status());
            }
            Err(e) => {
                last_err = e.to_string();
            }
        }
    }

    Err(FeedError::Http(last_err))
}

fn parse_levels(arr: Option<&serde_json::Value>) -> Vec<BookLevel> {
    let Some(items) = arr.and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|pair| {
            let p = pair.get(0)?.as_str()?;
            let q = pair.get(1)?.as_str()?;
            Some(BookLevel {
                price: Decimal::from_str(p).ok()?,
                qty: Decimal::from_str(q).ok()?,
            })
        })
        .collect()
}

pub fn parse_depth_message(
    raw: &str,
    interner: &SymbolInterner,
    suffix: &str,
) -> Option<OrderBookSnapshot> {
    let msg: CombinedStreamMsg = serde_json::from_str(raw).ok()?;
    if !msg.stream.contains("@depth") {
        return None;
    }
    let sym_prefix = msg.stream.split('@').next()?.to_uppercase();
    let key = format!("BINANCE:{sym_prefix}{suffix}");
    let symbol_id = interner.get_id(&key).unwrap_or_else(|| interner.intern(&key));

    let bids = parse_levels(msg.data.get("bids").or_else(|| msg.data.get("b")));
    let asks = parse_levels(msg.data.get("asks").or_else(|| msg.data.get("a")));
    if bids.is_empty() && asks.is_empty() {
        return None;
    }
    Some(OrderBookSnapshot {
        symbol_id,
        bids,
        asks,
        timestamp: Utc::now(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_book_ticker_and_trade() {
        let interner = SymbolInterner::new();
        let quotes = DashMap::new();

        let bt = r#"{"stream":"btcusdt@bookTicker","data":{"u":1,"s":"BTCUSDT","b":"95000.50","B":"1.25","a":"95001.00","A":"0.80"}}"#;
        let t1 = parse_combined_message(bt, &interner, &quotes, "").expect("should parse bookTicker");
        assert_eq!(t1.bid, Decimal::from_str("95000.50").unwrap());
        assert_eq!(t1.ask, Decimal::from_str("95001.00").unwrap());

        let tr = r#"{"stream":"btcusdt@trade","data":{"e":"trade","E":1700000000000,"s":"BTCUSDT","t":10,"p":"95000.75","q":"0.10","T":1700000000000,"m":false,"M":true}}"#;
        let t2 = parse_combined_message(tr, &interner, &quotes, "").expect("should parse trade");
        assert_eq!(t2.ltp, Decimal::from_str("95000.75").unwrap());
        assert_eq!(t1.symbol_id, t2.symbol_id);
    }

    #[test]
    fn parses_depth20_snapshot() {
        let interner = SymbolInterner::new();
        let msg = r#"{"stream":"btcusdt@depth20@100ms","data":{"lastUpdateId":10,"bids":[["95000.00","1.5"],["94999.00","2.0"]],"asks":[["95001.00","0.5"],["95002.00","3.0"]]}}"#;
        let snap = parse_depth_message(msg, &interner, "").expect("should parse depth");
        assert_eq!(snap.bids.len(), 2);
        assert_eq!(snap.asks.len(), 2);
        assert_eq!(snap.asks[1].price, Decimal::from_str("95002.00").unwrap());
    }
}
