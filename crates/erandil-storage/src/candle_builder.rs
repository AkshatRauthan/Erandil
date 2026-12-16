use chrono::{DurationRound, TimeDelta};
use dashmap::{DashMap, mapref::entry::Entry};
use erandil_domain::{Candle, MarketTick, SymbolId};

/// In-memory 1-minute OHLCV candle builder for the cold-path batch writer.
pub struct CandleAggregator {
    active: DashMap<SymbolId, Candle>,
}

impl Default for CandleAggregator {
    fn default() -> Self {
        Self::new()
    }
}

impl CandleAggregator {
    pub fn new() -> Self {
        Self {
            active: DashMap::new(),
        }
    }

    /// Update the active 1-minute candle for `tick.symbol_id`.
    pub fn on_tick(&self, tick: &MarketTick) {
        if tick.ltp <= rust_decimal::Decimal::ZERO {
            return;
        }
        let minute_bucket = tick
            .timestamp
            .duration_trunc(TimeDelta::minutes(1))
            .unwrap_or(tick.timestamp);

        match self.active.entry(tick.symbol_id) {
            Entry::Vacant(v) => {
                v.insert(Candle {
                    symbol_id: tick.symbol_id,
                    time: minute_bucket,
                    open: tick.ltp,
                    high: tick.ltp,
                    low: tick.ltp,
                    close: tick.ltp,
                    volume: tick.last_qty,
                    open_interest: tick.open_interest.map(|oi| oi as i64),
                });
            }
            Entry::Occupied(mut o) => {
                let entry = o.get_mut();
                if minute_bucket > entry.time {
                    entry.time = minute_bucket;
                    entry.open = tick.ltp;
                    entry.high = tick.ltp;
                    entry.low = tick.ltp;
                    entry.close = tick.ltp;
                    entry.volume = tick.last_qty;
                    entry.open_interest = tick.open_interest.map(|oi| oi as i64);
                } else if minute_bucket == entry.time {
                    if tick.ltp > entry.high {
                        entry.high = tick.ltp;
                    }
                    if tick.ltp < entry.low {
                        entry.low = tick.ltp;
                    }
                    entry.close = tick.ltp;
                    entry.volume += tick.last_qty;
                    if let Some(oi) = tick.open_interest {
                        entry.open_interest = Some(oi as i64);
                    }
                }
            }
        }
    }

    /// Snapshot all currently tracked 1m candles for batch upsert into TimescaleDB.
    pub fn snapshot_all(&self) -> Vec<Candle> {
        self.active.iter().map(|r| r.value().clone()).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{DateTime, Utc};
    use rust_decimal::Decimal;
    use rust_decimal_macros::dec;

    #[test]
    fn aggregates_ohlcv_within_minute() {
        let agg = CandleAggregator::new();
        let ts = DateTime::parse_from_rfc3339("2026-12-15T10:00:10Z")
            .unwrap()
            .with_timezone(&Utc);
        let mk_tick = |ltp: Decimal, qty: Decimal| MarketTick {
            symbol_id: SymbolId(1),
            ltp,
            bid: ltp,
            ask: ltp,
            bid_qty: dec!(1),
            ask_qty: dec!(1),
            last_qty: qty,
            volume_24h: None,
            open_interest: None,
            timestamp: ts,
            ingest_ts_ns: 0,
        };

        agg.on_tick(&mk_tick(dec!(100), dec!(2)));
        agg.on_tick(&mk_tick(dec!(105), dec!(1)));
        agg.on_tick(&mk_tick(dec!(98), dec!(3)));
        agg.on_tick(&mk_tick(dec!(102), dec!(1)));

        let bars = agg.snapshot_all();
        assert_eq!(bars.len(), 1);
        assert_eq!(bars[0].open, dec!(100));
        assert_eq!(bars[0].high, dec!(105));
        assert_eq!(bars[0].low, dec!(98));
        assert_eq!(bars[0].close, dec!(102));
        assert_eq!(bars[0].volume, dec!(7));
    }
}
