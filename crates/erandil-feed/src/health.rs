use dashmap::DashMap;
use std::sync::atomic::{AtomicI64, Ordering};

/// Default staleness threshold (5 seconds).
pub const DEFAULT_MAX_STALE_MS: i64 = 5_000;

#[derive(Debug, Clone, Copy, Default)]
pub struct SequenceState {
    pub last_seq: u64,
    pub last_rx_ms: i64,
}

/// Tracks feed packet recency, sequence-number gaps, and Prometheus health gauges.
#[derive(Debug, Default)]
pub struct FeedHealthTracker {
    /// Keyed by `(segment, venue, symbol)` for per-symbol sequence-number gap detection.
    symbol_seq: DashMap<(String, String, String), SequenceState>,
    /// Keyed by `segment` for fast O(1) segment staleness lookups.
    segment_last_rx: DashMap<String, AtomicI64>,
}

impl FeedHealthTracker {
    pub fn new() -> Self {
        Self::default()
    }

    /// Record an inbound packet. Returns `true` if a sequence gap was detected (`seq > last_seq + 1`).
    pub fn record_packet(
        &self,
        segment: &str,
        venue: &str,
        symbol: &str,
        seq_num: Option<u64>,
        now_ms: i64,
    ) -> bool {
        self.update_segment_rx(segment, venue, now_ms);

        let Some(seq) = seq_num else {
            return false;
        };

        let key = (segment.to_string(), venue.to_string(), symbol.to_string());
        let mut gap_detected = false;
        let mut entry = self.symbol_seq.entry(key).or_default();
        if entry.last_seq > 0 && seq > entry.last_seq + 1 {
            gap_detected = true;
            metrics::counter!(
                "erandil_feed_sequence_gaps_total",
                "segment" => segment.to_string(),
                "venue" => venue.to_string()
            )
            .increment(1);
            tracing::warn!(
                segment,
                venue,
                symbol,
                prev_seq = entry.last_seq,
                new_seq = seq,
                "Feed sequence gap detected"
            );
        }
        entry.last_seq = seq;
        entry.last_rx_ms = now_ms;
        gap_detected
    }

    /// Binance depth stream gap detector (`firstUpdateId` = `U`, `finalUpdateId` = `u`).
    /// Returns `true` if `U > last_seq + 1`, indicating missed depth deltas requiring REST resync.
    pub fn record_binance_depth_update(
        &self,
        segment: &str,
        venue: &str,
        symbol: &str,
        first_u: u64,
        final_u: u64,
        now_ms: i64,
    ) -> bool {
        self.update_segment_rx(segment, venue, now_ms);

        let key = (segment.to_string(), venue.to_string(), symbol.to_string());
        let mut gap_detected = false;
        let mut entry = self.symbol_seq.entry(key).or_default();
        if entry.last_seq > 0 && first_u > entry.last_seq + 1 {
            gap_detected = true;
            metrics::counter!(
                "erandil_feed_sequence_gaps_total",
                "segment" => segment.to_string(),
                "venue" => venue.to_string()
            )
            .increment(1);
            tracing::warn!(
                segment,
                venue,
                symbol,
                last_seq = entry.last_seq,
                first_u,
                final_u,
                "Binance depth sequence gap detected; resync required"
            );
        }
        entry.last_seq = final_u;
        entry.last_rx_ms = now_ms;
        gap_detected
    }

    pub fn record_reconnect(&self, segment: &str, venue: &str) {
        metrics::counter!(
            "erandil_feed_reconnects_total",
            "segment" => segment.to_string(),
            "venue" => venue.to_string()
        )
        .increment(1);
    }

    fn update_segment_rx(&self, segment: &str, venue: &str, now_ms: i64) {
        if let Some(existing) = self.segment_last_rx.get(segment) {
            existing.store(now_ms, Ordering::Relaxed);
        } else {
            self.segment_last_rx
                .insert(segment.to_string(), AtomicI64::new(now_ms));
        }
        metrics::gauge!(
            "erandil_feed_stale_seconds",
            "segment" => segment.to_string(),
            "venue" => venue.to_string()
        )
        .set(0.0);
    }

    /// Returns milliseconds elapsed since the last packet for `segment` (or `i64::MAX` if never seen).
    pub fn age_ms(&self, segment: &str, now_ms: i64) -> i64 {
        let Some(ts) = self.segment_last_rx.get(segment) else {
            return i64::MAX;
        };
        let age = (now_ms - ts.load(Ordering::Relaxed)).max(0);
        metrics::gauge!(
            "erandil_feed_stale_seconds",
            "segment" => segment.to_string()
        )
        .set(age as f64 / 1000.0);
        age
    }

    pub fn is_stale(&self, segment: &str, now_ms: i64, max_stale_ms: i64) -> bool {
        self.age_ms(segment, now_ms) > max_stale_ms
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_binance_seq_gap_triggers_resync() {
        let tracker = FeedHealthTracker::new();
        // Normal contiguous update: U=95..=100
        let gap1 = tracker.record_binance_depth_update("CRYPTO", "BINANCE", "BTCUSDT", 95, 100, 1_000);
        assert!(!gap1);

        // Next contiguous update: U=101..=102
        let gap2 = tracker.record_binance_depth_update("CRYPTO", "BINANCE", "BTCUSDT", 101, 102, 1_050);
        assert!(!gap2);

        // Gap: U=105 > 102 + 1
        let gap3 = tracker.record_binance_depth_update("CRYPTO", "BINANCE", "BTCUSDT", 105, 108, 1_100);
        assert!(gap3, "U=105 after u=102 must trigger sequence gap resync");
    }

    #[test]
    fn test_stale_feed_pauses_strategy_runner() {
        let tracker = FeedHealthTracker::new();
        tracker.record_packet("FNO_IN", "ANGELONE", "NIFTY_FUT", Some(1), 10_000);

        assert!(!tracker.is_stale("FNO_IN", 12_000, DEFAULT_MAX_STALE_MS));
        // Advance mock clock by 6,000ms without ticks
        assert!(tracker.is_stale("FNO_IN", 16_000, DEFAULT_MAX_STALE_MS));
        assert_eq!(tracker.age_ms("FNO_IN", 16_000), 6_000);
    }
}
