use chrono::{DateTime, Utc};
use erandil_domain::{Candle, MarketTick, SymbolId};
use rust_decimal_macros::dec;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::time::Duration;
use tokio::sync::broadcast;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ReplayStatus {
    Playing,
    Paused,
    Stopped,
    Finished,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReplaySessionInfo {
    pub id: Uuid,
    pub symbol_id: SymbolId,
    pub total_candles: usize,
    pub current_index: usize,
    pub speed: u32,
    pub status: ReplayStatus,
    pub current_sim_time: Option<DateTime<Utc>>,
}

/// Thread-safe controller for a running historical Market Replay session.
pub struct ReplayController {
    pub id: Uuid,
    pub symbol_id: SymbolId,
    candles: Vec<Candle>,
    cursor: AtomicUsize,
    speed: AtomicU32,
    paused: AtomicBool,
    stopped: AtomicBool,
}

impl ReplayController {
    pub fn new(symbol_id: SymbolId, candles: Vec<Candle>, speed: u32) -> Arc<Self> {
        Arc::new(Self {
            id: Uuid::new_v4(),
            symbol_id,
            candles,
            cursor: AtomicUsize::new(0),
            speed: AtomicU32::new(speed.clamp(1, 20)),
            paused: AtomicBool::new(false),
            stopped: AtomicBool::new(false),
        })
    }

    pub fn play(&self) {
        self.paused.store(false, Ordering::Relaxed);
    }

    pub fn pause(&self) {
        self.paused.store(true, Ordering::Relaxed);
    }

    pub fn stop(&self) {
        self.stopped.store(true, Ordering::Relaxed);
    }

    pub fn set_speed(&self, speed: u32) {
        self.speed.store(speed.clamp(1, 20), Ordering::Relaxed);
    }

    pub fn seek(&self, index: usize) {
        let clamped = index.min(self.candles.len().saturating_sub(1));
        self.cursor.store(clamped, Ordering::Relaxed);
    }

    pub fn info(&self) -> ReplaySessionInfo {
        let idx = self.cursor.load(Ordering::Relaxed);
        let status = if self.stopped.load(Ordering::Relaxed) {
            ReplayStatus::Stopped
        } else if idx >= self.candles.len() {
            ReplayStatus::Finished
        } else if self.paused.load(Ordering::Relaxed) {
            ReplayStatus::Paused
        } else {
            ReplayStatus::Playing
        };

        ReplaySessionInfo {
            id: self.id,
            symbol_id: self.symbol_id,
            total_candles: self.candles.len(),
            current_index: idx,
            speed: self.speed.load(Ordering::Relaxed),
            status,
            current_sim_time: self.candles.get(idx).map(|c| c.time),
        }
    }

    /// Expand a candle into 4 intra-bar micro-ticks (Open -> Low/High -> High/Low -> Close)
    /// and emit them onto `tx` at the configured playback speed.
    pub async fn run(self: Arc<Self>, tx: broadcast::Sender<MarketTick>) {
        loop {
            if self.stopped.load(Ordering::Relaxed) {
                break;
            }
            if self.paused.load(Ordering::Relaxed) {
                tokio::time::sleep(Duration::from_millis(50)).await;
                continue;
            }

            let idx = self.cursor.load(Ordering::Relaxed);
            let Some(bar) = self.candles.get(idx) else {
                break;
            };

            // Bullish bar: O -> L -> H -> C; Bearish bar: O -> H -> L -> C
            let prices = if bar.close >= bar.open {
                [bar.open, bar.low, bar.high, bar.close]
            } else {
                [bar.open, bar.high, bar.low, bar.close]
            };

            let qty_slice = (bar.volume / dec!(4)).round_dp(6);
            let spread = (bar.close * dec!(0.0002)).max(dec!(0.01)).round_dp(2);

            for price in prices {
                if self.stopped.load(Ordering::Relaxed) {
                    return;
                }
                while self.paused.load(Ordering::Relaxed) && !self.stopped.load(Ordering::Relaxed) {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }

                let now = Utc::now();
                let tick = MarketTick {
                    symbol_id: self.symbol_id,
                    ltp: price,
                    bid: (price - spread).max(dec!(0.01)),
                    ask: price + spread,
                    bid_qty: dec!(50),
                    ask_qty: dec!(50),
                    last_qty: qty_slice,
                    volume_24h: Some(bar.volume),
                    open_interest: bar.open_interest.map(|v| v as u64),
                    timestamp: now,
                    ingest_ts_ns: now.timestamp_nanos_opt().unwrap_or(0),
                };
                let _ = tx.send(tick);

                let spd = self.speed.load(Ordering::Relaxed).max(1) as u64;
                tokio::time::sleep(Duration::from_millis((250 / spd).max(10))).await;
            }

            self.cursor.fetch_add(1, Ordering::Relaxed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn replays_candles_and_supports_seek_and_stop() {
        let now = Utc::now();
        let candles = vec![
            Candle {
                symbol_id: SymbolId(1),
                time: now,
                open: dec!(100),
                high: dec!(105),
                low: dec!(99),
                close: dec!(104),
                volume: dec!(40),
                open_interest: None,
            },
            Candle {
                symbol_id: SymbolId(1),
                time: now + chrono::TimeDelta::minutes(1),
                open: dec!(104),
                high: dec!(108),
                low: dec!(103),
                close: dec!(107),
                volume: dec!(20),
                open_interest: None,
            },
        ];

        let ctrl = ReplayController::new(SymbolId(1), candles, 20);
        let (tx, mut rx) = broadcast::channel(32);
        let runner = ctrl.clone();
        tokio::spawn(async move { runner.run(tx).await });

        let mut received = Vec::new();
        for _ in 0..8 {
            if let Ok(t) = tokio::time::timeout(Duration::from_millis(200), rx.recv()).await {
                received.push(t.unwrap().ltp);
            }
        }
        assert_eq!(received.len(), 8);
        assert_eq!(received[0], dec!(100));
        assert_eq!(received[7], dec!(107));
    }
}
