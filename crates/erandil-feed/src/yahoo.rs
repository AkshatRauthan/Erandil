use chrono::{DateTime, Utc};
use erandil_domain::{Candle, MarketTick, SymbolId, SymbolInterner};
use rust_decimal::Decimal;
use rust_decimal::prelude::FromPrimitive;
use rust_decimal_macros::dec;
use serde::Deserialize;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{RwLock, broadcast};
use tracing::{info, warn};

use crate::FeedError;

#[derive(Debug, Deserialize)]
struct YahooChartResp {
    chart: YahooChartBody,
}

#[derive(Debug, Deserialize)]
struct YahooChartBody {
    result: Option<Vec<YahooChartResult>>,
}

#[derive(Debug, Deserialize)]
struct YahooChartResult {
    meta: YahooMeta,
    timestamp: Option<Vec<i64>>,
    indicators: YahooIndicators,
}

#[derive(Debug, Deserialize)]
struct YahooMeta {
    #[serde(rename = "regularMarketPrice")]
    regular_market_price: Option<f64>,
}

#[derive(Debug, Deserialize)]
struct YahooIndicators {
    quote: Vec<YahooQuoteSeries>,
}

#[derive(Debug, Deserialize)]
struct YahooQuoteSeries {
    open: Vec<Option<f64>>,
    high: Vec<Option<f64>>,
    low: Vec<Option<f64>>,
    close: Vec<Option<f64>>,
    volume: Vec<Option<u64>>,
}

/// Convert an Erandil NSE/BSE key (e.g. `NSE:RELIANCE` or `NSE:TATAMOTORS.NS`) to Yahoo ticker (`RELIANCE.NS`).
pub fn to_yahoo_symbol(symbol: &str, exchange: &str) -> String {
    let s = symbol.to_uppercase();
    if s.ends_with(".NS") || s.ends_with(".BO") || s.starts_with('^') {
        s
    } else if s == "NIFTY50" || s == "NIFTY 50" {
        "^NSEI".to_string()
    } else if s == "BANKNIFTY" || s == "NIFTY BANK" {
        "^NSEBANK".to_string()
    } else if exchange == "BSE" {
        format!("{s}.BO")
    } else {
        format!("{s}.NS")
    }
}

/// Fetch 1-minute historical candles (last 5 days) for any `.NS`/`.BO`/US symbol via Yahoo Finance.
pub async fn fetch_yahoo_1m_candles(
    yahoo_symbol: &str,
    symbol_id: SymbolId,
) -> Result<(Vec<Candle>, Option<Decimal>), FeedError> {
    let url = format!(
        "https://query1.finance.yahoo.com/v8/finance/chart/{yahoo_symbol}?interval=1m&range=5d"
    );

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36")
        .build()
        .map_err(|e| FeedError::Http(e.to_string()))?;

    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| FeedError::Http(e.to_string()))?;

    if !resp.status().is_success() {
        return Err(FeedError::Http(format!("Yahoo HTTP {}", resp.status())));
    }

    let parsed: YahooChartResp = resp
        .json()
        .await
        .map_err(|e| FeedError::Parse(e.to_string()))?;

    let result = parsed
        .chart
        .result
        .and_then(|mut r| r.pop())
        .ok_or_else(|| FeedError::Parse("empty Yahoo chart result".into()))?;

    let market_price = result
        .meta
        .regular_market_price
        .and_then(Decimal::from_f64)
        .map(|d| d.round_dp(2));

    let timestamps = result.timestamp.unwrap_or_default();
    let quote = result
        .indicators
        .quote
        .into_iter()
        .next()
        .ok_or_else(|| FeedError::Parse("missing Yahoo quote series".into()))?;

    let mut candles = Vec::with_capacity(timestamps.len());
    for i in 0..timestamps.len() {
        let (Some(o), Some(h), Some(l), Some(c)) = (
            quote.open.get(i).and_then(|v| *v),
            quote.high.get(i).and_then(|v| *v),
            quote.low.get(i).and_then(|v| *v),
            quote.close.get(i).and_then(|v| *v),
        ) else {
            continue;
        };
        let vol = quote
            .volume
            .get(i)
            .and_then(|v| *v)
            .unwrap_or(0);
        let time = DateTime::from_timestamp(timestamps[i], 0).unwrap_or_else(Utc::now);

        candles.push(Candle {
            symbol_id,
            time,
            open: Decimal::from_f64(o).unwrap_or(Decimal::ZERO).round_dp(2),
            high: Decimal::from_f64(h).unwrap_or(Decimal::ZERO).round_dp(2),
            low: Decimal::from_f64(l).unwrap_or(Decimal::ZERO).round_dp(2),
            close: Decimal::from_f64(c).unwrap_or(Decimal::ZERO).round_dp(2),
            volume: Decimal::from(vol),
            open_interest: None,
        });
    }

    Ok((candles, market_price))
}

/// On-demand 5-second poller for active `.NS`/`.BO` Indian equities (zero-key fallback).
pub async fn run_yahoo_poller(
    watched: Arc<RwLock<Vec<(SymbolId, String)>>>,
    _interner: Arc<SymbolInterner>,
    tx: broadcast::Sender<MarketTick>,
) {
    info!("Yahoo Finance .NS/.BO on-demand poller started (5s interval)");
    loop {
        tokio::time::sleep(Duration::from_secs(5)).await;
        let list = watched.read().await.clone();
        for (symbol_id, yahoo_sym) in list.into_iter().take(10) {
            if let Ok((candles, mkt)) = fetch_yahoo_1m_candles(&yahoo_sym, symbol_id).await {
                if let Some(ltp) = mkt.or_else(|| candles.last().map(|c| c.close)) {
                    let now = Utc::now();
                    let spread = dec!(0.05);
                    let _ = tx.send(MarketTick {
                        symbol_id,
                        ltp,
                        bid: (ltp - spread).max(dec!(0.05)),
                        ask: ltp + spread,
                        bid_qty: dec!(100),
                        ask_qty: dec!(100),
                        last_qty: candles.last().map(|c| c.volume).unwrap_or(Decimal::ZERO),
                        volume_24h: None,
                        open_interest: None,
                        timestamp: now,
                        ingest_ts_ns: now.timestamp_nanos_opt().unwrap_or(0),
                    });
                }
            } else {
                warn!(symbol = %yahoo_sym, "Yahoo poll failed");
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }
}
