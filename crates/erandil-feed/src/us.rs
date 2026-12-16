use crate::{
    DynamicFeedCmd, FeedError, MarketFeed,
    subscription::{DynamicSubscriptionManager, SubscriptionDelta},
};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use dashmap::DashMap;
use erandil_domain::{Candle, Exchange, MarketTick, SymbolId, SymbolInterner};
use futures_util::{SinkExt, StreamExt};
use rust_decimal::Decimal;
use rust_decimal::prelude::FromPrimitive;
use rust_decimal_macros::dec;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::broadcast;
use tokio_tungstenite::{connect_async, tungstenite::Message};
use tracing::{info, warn};

#[derive(Debug, Clone)]
pub struct AlpacaConfig {
    pub api_key: String,
    pub api_secret: String,
}

impl AlpacaConfig {
    pub fn from_env() -> Option<Self> {
        Some(Self {
            api_key: std::env::var("APCA_API_KEY_ID")
                .ok()
                .filter(|s| !s.is_empty())?,
            api_secret: std::env::var("APCA_API_SECRET_KEY")
                .ok()
                .filter(|s| !s.is_empty())?,
        })
    }
}

fn instrument_key_for_us(symbol: &str) -> String {
    match symbol {
        "SPY" => "NYSE:SPY".to_string(),
        other => format!("NASDAQ:{other}"),
    }
}

/// Real-time Alpaca Markets IEX WebSocket feed (capped at 30 symbols on free tier).
pub struct AlpacaFeed {
    config: AlpacaConfig,
    symbols: Vec<String>,
    interner: Arc<SymbolInterner>,
    sub_mgr: DynamicSubscriptionManager,
    cmd_tx: Option<broadcast::Sender<DynamicFeedCmd>>,
}

impl AlpacaFeed {
    pub fn new(
        config: AlpacaConfig,
        symbols: Vec<String>,
        interner: Arc<SymbolInterner>,
    ) -> Self {
        let sub_mgr = DynamicSubscriptionManager::new(30);
        let filtered: Vec<String> = symbols
            .into_iter()
            .map(|s| s.to_uppercase())
            .filter(|s| {
                let id = interner.intern(&instrument_key_for_us(s));
                sub_mgr.acquire(id).is_some()
            })
            .collect();

        Self {
            config,
            symbols: filtered,
            interner,
            sub_mgr,
            cmd_tx: None,
        }
    }

    pub fn with_commands(mut self, cmd_tx: broadcast::Sender<DynamicFeedCmd>) -> Self {
        self.cmd_tx = Some(cmd_tx);
        self
    }

    pub fn active_symbol_count(&self) -> usize {
        self.sub_mgr.active_count()
    }
}

#[derive(Debug, Deserialize)]
struct AlpacaWsItem {
    #[serde(rename = "T")]
    msg_type: String,
    #[serde(rename = "S")]
    symbol: Option<String>,
    msg: Option<String>,
    p: Option<f64>,
    s: Option<f64>,
    bp: Option<f64>,
    bs: Option<f64>,
    ap: Option<f64>,
    #[serde(rename = "as")]
    ask_size: Option<f64>,
    t: Option<String>,
}

#[async_trait]
impl MarketFeed for AlpacaFeed {
    fn name(&self) -> &'static str {
        "alpaca-iex-ws"
    }

    async fn run(&self, tx: broadcast::Sender<MarketTick>) -> Result<(), FeedError> {
        let url = "wss://stream.data.alpaca.markets/v2/iex";
        let latest_quotes: DashMap<SymbolId, MarketTick> = DashMap::new();
        let mut backoff_secs = 1u64;
        let mut cmd_rx = self.cmd_tx.as_ref().map(|c| c.subscribe());

        loop {
            info!(
                feed = self.name(),
                symbols = ?self.symbols,
                "connecting to Alpaca IEX stream"
            );

            match connect_async(url).await {
                Ok((ws_stream, _)) => {
                    backoff_secs = 1;
                    let (mut write, mut read) = ws_stream.split();

                    let auth_msg = serde_json::json!({
                        "action": "auth",
                        "key": self.config.api_key,
                        "secret": self.config.api_secret,
                    });
                    if write
                        .send(Message::Text(auth_msg.to_string().into()))
                        .await
                        .is_err()
                    {
                        warn!(feed = self.name(), "failed to send Alpaca auth frame");
                        tokio::time::sleep(Duration::from_secs(backoff_secs)).await;
                        continue;
                    }

                    let mut subscribed = false;

                    loop {
                        tokio::select! {
                            msg_opt = read.next() => {
                                match msg_opt {
                                    Some(Ok(Message::Text(text))) => {
                                        if let Ok(items) = serde_json::from_str::<Vec<AlpacaWsItem>>(&text) {
                                            for item in items {
                                                match item.msg_type.as_str() {
                                                    "success" => {
                                                        if item.msg.as_deref() == Some("authenticated")
                                                            && !subscribed
                                                        {
                                                            info!(
                                                                feed = self.name(),
                                                                "authenticated with Alpaca IEX WS"
                                                            );
                                                            let sub = serde_json::json!({
                                                                "action": "subscribe",
                                                                "trades": self.symbols,
                                                                "quotes": self.symbols,
                                                            });
                                                            let _ = write
                                                                .send(Message::Text(sub.to_string().into()))
                                                                .await;
                                                            subscribed = true;
                                                        }
                                                    }
                                                    "error" => {
                                                        warn!(
                                                            feed = self.name(),
                                                            msg = ?item.msg,
                                                            "Alpaca WS error message"
                                                        );
                                                    }
                                                    "t" | "q" => {
                                                        if let Some(tick) = parse_alpaca_item(
                                                            &item,
                                                            &self.interner,
                                                            &latest_quotes,
                                                        ) {
                                                            let staleness = (Utc::now() - tick.timestamp)
                                                                .num_milliseconds()
                                                                .max(0);
                                                            metrics::counter!(
                                                                "erandil_ticks_ingested_total",
                                                                "exchange" => "ALPACA_IEX"
                                                            )
                                                            .increment(1);
                                                            metrics::gauge!(
                                                                "erandil_feed_staleness_ms",
                                                                "provider" => "alpaca"
                                                            )
                                                            .set(staleness as f64);
                                                            let _ = tx.send(tick);
                                                        }
                                                    }
                                                    _ => {}
                                                }
                                            }
                                        }
                                    }
                                    Some(Ok(Message::Ping(p))) => {
                                        let _ = write.send(Message::Pong(p)).await;
                                    }
                                    Some(Ok(Message::Close(_))) | None => {
                                        warn!(feed = self.name(), "Alpaca closed WS; reconnecting");
                                        break;
                                    }
                                    Some(Err(e)) => {
                                        warn!(feed = self.name(), error = %e, "Alpaca WS read error");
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
                                if subscribed {
                                    if let Ok(cmd) = cmd_res {
                                        match cmd {
                                            DynamicFeedCmd::Subscribe { exchange: Exchange::Nasdaq | Exchange::Nyse, symbol } => {
                                                let sym = symbol.to_uppercase();
                                                let id = self.interner.intern(&instrument_key_for_us(&sym));
                                                if matches!(self.sub_mgr.acquire(id), Some(SubscriptionDelta::Subscribe(_))) {
                                                    let payload = serde_json::json!({
                                                        "action": "subscribe",
                                                        "trades": [&sym],
                                                        "quotes": [&sym],
                                                    });
                                                    info!(feed = self.name(), symbol = %sym, active = self.sub_mgr.active_count(), "dynamic Alpaca IEX subscribe");
                                                    let _ = write.send(Message::Text(payload.to_string().into())).await;
                                                }
                                            }
                                            DynamicFeedCmd::Unsubscribe { exchange: Exchange::Nasdaq | Exchange::Nyse, symbol } => {
                                                let sym = symbol.to_uppercase();
                                                let id = self.interner.intern(&instrument_key_for_us(&sym));
                                                if self.sub_mgr.release(id) == SubscriptionDelta::Unsubscribe(id) {
                                                    let payload = serde_json::json!({
                                                        "action": "unsubscribe",
                                                        "trades": [&sym],
                                                        "quotes": [&sym],
                                                    });
                                                    info!(feed = self.name(), symbol = %sym, "dynamic Alpaca IEX unsubscribe");
                                                    let _ = write.send(Message::Text(payload.to_string().into())).await;
                                                }
                                            }
                                            _ => {}
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                Err(e) => {
                    warn!(feed = self.name(), error = %e, "failed to connect to Alpaca IEX WS");
                }
            }

            metrics::counter!("erandil_feed_reconnects_total", "provider" => "alpaca").increment(1);
            tokio::time::sleep(Duration::from_secs(backoff_secs)).await;
            backoff_secs = (backoff_secs * 2).min(30);
        }
    }
}

fn parse_alpaca_item(
    item: &AlpacaWsItem,
    interner: &SymbolInterner,
    latest_quotes: &DashMap<SymbolId, MarketTick>,
) -> Option<MarketTick> {
    let sym = item.symbol.as_deref()?;
    let key = instrument_key_for_us(sym);
    let symbol_id = interner.intern(&key);
    let now = Utc::now();
    let ts = item
        .t
        .as_deref()
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|dt| dt.with_timezone(&Utc))
        .unwrap_or(now);
    let ingest_ts_ns = now.timestamp_nanos_opt().unwrap_or(0);

    match item.msg_type.as_str() {
        "t" => {
            let price = Decimal::from_f64(item.p?)?.round_dp(4);
            let qty = Decimal::from_f64(item.s.unwrap_or(1.0))?.round_dp(4);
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
            Some(entry.clone())
        }
        "q" => {
            let bid = Decimal::from_f64(item.bp?)?.round_dp(4);
            let ask = Decimal::from_f64(item.ap?)?.round_dp(4);
            let bq = Decimal::from_f64(item.bs.unwrap_or(1.0))?.round_dp(4);
            let aq = Decimal::from_f64(item.ask_size.unwrap_or(1.0))?.round_dp(4);
            let mut entry = latest_quotes.entry(symbol_id).or_insert_with(|| MarketTick {
                symbol_id,
                ltp: ((bid + ask) / dec!(2)).round_dp(4),
                bid,
                ask,
                bid_qty: bq,
                ask_qty: aq,
                last_qty: Decimal::ZERO,
                volume_24h: None,
                open_interest: None,
                timestamp: ts,
                ingest_ts_ns,
            });
            entry.bid = bid;
            entry.ask = ask;
            entry.bid_qty = bq;
            entry.ask_qty = aq;
            entry.timestamp = ts;
            entry.ingest_ts_ns = ingest_ts_ns;
            Some(entry.clone())
        }
        _ => None,
    }
}

#[derive(Debug, Deserialize)]
struct AlpacaBar {
    t: String,
    o: f64,
    h: f64,
    l: f64,
    c: f64,
    v: f64,
}

#[derive(Debug, Deserialize)]
struct AlpacaBarsResp {
    #[serde(default)]
    bars: HashMap<String, Vec<AlpacaBar>>,
}

/// Fetch recent 1-minute US Equity bars from Alpaca Data API v2 (IEX feed).
pub async fn fetch_alpaca_1m_bars(
    config: &AlpacaConfig,
    symbols: &[&str],
    interner: &SymbolInterner,
    limit: u16,
) -> Result<Vec<Candle>, FeedError> {
    let joined = symbols.join(",");
    let limit = limit.clamp(1, 1000);
    let start = (Utc::now() - chrono::TimeDelta::days(7)).format("%Y-%m-%dT%H:%M:%SZ");
    let url = format!(
        "https://data.alpaca.markets/v2/stocks/bars?symbols={joined}&timeframe=1Min&start={start}&limit={limit}&feed=iex"
    );

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| FeedError::Http(e.to_string()))?;

    let resp = client
        .get(&url)
        .header("APCA-API-KEY-ID", &config.api_key)
        .header("APCA-API-SECRET-KEY", &config.api_secret)
        .send()
        .await
        .map_err(|e| FeedError::Http(e.to_string()))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(FeedError::Http(format!("Alpaca HTTP {status}: {body}")));
    }

    let parsed: AlpacaBarsResp = resp
        .json()
        .await
        .map_err(|e| FeedError::Parse(e.to_string()))?;

    let mut out = Vec::new();
    for (sym, bars) in parsed.bars {
        let symbol_id = interner.intern(&instrument_key_for_us(&sym));
        for b in bars {
            let time = DateTime::parse_from_rfc3339(&b.t)
                .map(|dt| dt.with_timezone(&Utc))
                .unwrap_or_else(|_| Utc::now());
            out.push(Candle {
                symbol_id,
                time,
                open: Decimal::from_f64(b.o).unwrap_or(Decimal::ZERO).round_dp(4),
                high: Decimal::from_f64(b.h).unwrap_or(Decimal::ZERO).round_dp(4),
                low: Decimal::from_f64(b.l).unwrap_or(Decimal::ZERO).round_dp(4),
                close: Decimal::from_f64(b.c).unwrap_or(Decimal::ZERO).round_dp(4),
                volume: Decimal::from_f64(b.v).unwrap_or(Decimal::ZERO).round_dp(4),
                open_interest: None,
            });
        }
    }
    Ok(out)
}

/// 24/7 Simulated US Equities feed (`NASDAQ:AAPL`, `NASDAQ:NVDA`, `NYSE:SPY`)
/// used when US market is closed or `APCA_API_KEY_ID` is not set.
pub struct SimulatedUsFeed {
    interner: Arc<SymbolInterner>,
}

impl SimulatedUsFeed {
    pub fn new(interner: Arc<SymbolInterner>) -> Self {
        Self { interner }
    }
}

#[async_trait]
impl MarketFeed for SimulatedUsFeed {
    fn name(&self) -> &'static str {
        "simulated-us-equities-feed"
    }

    async fn run(&self, tx: broadcast::Sender<MarketTick>) -> Result<(), FeedError> {
        info!(feed = self.name(), "starting simulated US Equities feed (AAPL, NVDA, SPY)");

        let mut equities = vec![
            ("NASDAQ:AAPL", 228.50_f64, 0.05_f64),
            ("NASDAQ:NVDA", 138.20_f64, 0.05_f64),
            ("NYSE:SPY", 598.40_f64, 0.05_f64),
        ];
        let mut step: u64 = 0;

        loop {
            tokio::time::sleep(Duration::from_millis(600)).await;
            step = step.wrapping_add(1);
            let now = Utc::now();
            let ingest_ts_ns = now.timestamp_nanos_opt().unwrap_or(0);

            for (idx, (key, price, tick_step)) in equities.iter_mut().enumerate() {
                let dir = match (step + idx as u64) % 5 {
                    0 | 1 => 1.0,
                    3 => -1.0,
                    _ => 0.0,
                };
                *price += dir * (*tick_step);
                let ltp = Decimal::from_f64(*price).unwrap_or(dec!(100)).round_dp(2);
                let spread = dec!(0.02);
                let _ = tx.send(MarketTick {
                    symbol_id: self.interner.intern(key),
                    ltp,
                    bid: ltp - spread,
                    ask: ltp + spread,
                    bid_qty: dec!(500),
                    ask_qty: dec!(500),
                    last_qty: dec!(10),
                    volume_24h: Some(dec!(42000000)),
                    open_interest: None,
                    timestamp: now,
                    ingest_ts_ns,
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_alpaca_trade_and_quote() {
        let interner = SymbolInterner::new();
        let quotes = DashMap::new();

        let q_json = r#"{"T":"q","S":"AAPL","bp":228.45,"bs":10,"ap":228.50,"as":5,"t":"2026-12-16T05:00:00Z"}"#;
        let q_item: AlpacaWsItem = serde_json::from_str(q_json).unwrap();
        let t1 = parse_alpaca_item(&q_item, &interner, &quotes).unwrap();
        assert_eq!(t1.bid, dec!(228.45));
        assert_eq!(t1.ask, dec!(228.50));

        let t_json = r#"{"T":"t","S":"AAPL","p":228.48,"s":2,"t":"2026-12-16T05:00:01Z"}"#;
        let t_item: AlpacaWsItem = serde_json::from_str(t_json).unwrap();
        let t2 = parse_alpaca_item(&t_item, &interner, &quotes).unwrap();
        assert_eq!(t2.ltp, dec!(228.48));
        assert_eq!(t1.symbol_id, t2.symbol_id);
    }
}
