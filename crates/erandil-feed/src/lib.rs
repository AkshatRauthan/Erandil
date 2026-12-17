pub mod angelone;
pub mod binance;
pub mod catalog;
pub mod health;
pub mod india;
pub mod replay;
pub mod subscription;
pub mod us;
pub mod yahoo;

use async_trait::async_trait;
use erandil_domain::{Exchange, MarketTick};
use tokio::sync::broadcast;

#[derive(Debug, Clone)]
pub enum DynamicFeedCmd {
    Subscribe { exchange: Exchange, symbol: String },
    Unsubscribe { exchange: Exchange, symbol: String },
}

#[derive(Debug, thiserror::Error)]
pub enum FeedError {
    #[error("websocket error: {0}")]
    WebSocket(String),
    #[error("http error: {0}")]
    Http(String),
    #[error("parse error: {0}")]
    Parse(String),
}

/// Unified trait for all market data adapters (Binance, Upstox, Angel One, Alpaca, Replay).
#[async_trait]
pub trait MarketFeed: Send + Sync {
    fn name(&self) -> &'static str;
    async fn run(&self, tx: broadcast::Sender<MarketTick>) -> Result<(), FeedError>;
}
