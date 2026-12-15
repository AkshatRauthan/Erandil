use crate::{FeedError, MarketFeed};
use async_trait::async_trait;
use chrono::Utc;
use erandil_domain::{MarketTick, SymbolInterner};
use rust_decimal::Decimal;
use rust_decimal::prelude::FromPrimitive;
use rust_decimal_macros::dec;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::broadcast;
use tracing::info;

#[derive(Debug, Clone)]
pub struct AlpacaConfig {
    pub api_key: String,
    pub api_secret: String,
}

impl AlpacaConfig {
    pub fn from_env() -> Option<Self> {
        Some(Self {
            api_key: std::env::var("APCA_API_KEY_ID").ok().filter(|s| !s.is_empty())?,
            api_secret: std::env::var("APCA_API_SECRET_KEY").ok().filter(|s| !s.is_empty())?,
        })
    }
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
