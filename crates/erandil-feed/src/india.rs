use crate::{FeedError, MarketFeed};
use async_trait::async_trait;
use chrono::Utc;
use erandil_domain::{MarketTick, SymbolInterner, black_scholes_greeks};
use rust_decimal::Decimal;
use rust_decimal::prelude::FromPrimitive;
use rust_decimal_macros::dec;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::broadcast;
use tracing::info;

/// Configuration for Upstox V3 Protobuf WS & Historical/Expired F&O REST APIs.
#[derive(Debug, Clone)]
pub struct UpstoxConfig {
    pub access_token: String,
}

impl UpstoxConfig {
    pub fn from_env() -> Option<Self> {
        std::env::var("UPSTOX_ACCESS_TOKEN")
            .ok()
            .filter(|s| !s.is_empty())
            .map(|access_token| Self { access_token })
    }

    pub fn historical_candle_url(
        instrument_key: &str,
        interval: &str,
        to_date: &str,
        from_date: &str,
        expired: bool,
    ) -> String {
        if expired {
            format!(
                "https://api.upstox.com/v2/expired-instruments/historical-candle/{instrument_key}/{interval}/{to_date}/{from_date}"
            )
        } else {
            format!(
                "https://api.upstox.com/v2/historical-candle/{instrument_key}/{interval}/{to_date}/{from_date}"
            )
        }
    }
}

/// Configuration for Angel One SmartAPI (unattended TOTP auto-login + WS v2.0).
#[derive(Debug, Clone)]
pub struct AngelOneConfig {
    pub api_key: String,
    pub client_id: String,
    pub pin: String,
    pub totp_secret: String,
}

impl AngelOneConfig {
    pub fn from_env() -> Option<Self> {
        Some(Self {
            api_key: std::env::var("ANGELONE_API_KEY").ok().filter(|s| !s.is_empty())?,
            client_id: std::env::var("ANGELONE_CLIENT_ID").ok().filter(|s| !s.is_empty())?,
            pin: std::env::var("ANGELONE_PIN").ok().filter(|s| !s.is_empty())?,
            totp_secret: std::env::var("ANGELONE_TOTP_SECRET").ok().filter(|s| !s.is_empty())?,
        })
    }
}

/// 24/7 Realistic Indian Market Simulator (NSE Equity + NIFTY Futures + ATM±5 Option Chain)
/// driven by Black-Scholes pricing when live Upstox/Angel One tokens are not active or market is closed.
pub struct SimulatedNseFeed {
    interner: Arc<SymbolInterner>,
}

impl SimulatedNseFeed {
    pub fn new(interner: Arc<SymbolInterner>) -> Self {
        Self { interner }
    }
}

#[async_trait]
impl MarketFeed for SimulatedNseFeed {
    fn name(&self) -> &'static str {
        "simulated-nse-nfo-feed"
    }

    async fn run(&self, tx: broadcast::Sender<MarketTick>) -> Result<(), FeedError> {
        info!(
            feed = self.name(),
            "starting simulated NSE Equity + NIFTY Futures + Option Chain feed"
        );

        let mut equities = [("NSE:RELIANCE", 2950.0_f64, 0.50_f64),
            ("NSE:TCS", 4120.0_f64, 1.00_f64),
            ("NSE:HDFCBANK", 1740.0_f64, 0.25_f64)];
        let mut nifty_spot = 24650.0_f64;
        let mut nifty_momentum = 0.0_f64;
        let strikes: Vec<i32> = (24400..=24900).step_by(50).collect();
        let mut step: u64 = 0;
        let mut rng_state: u64 = (Utc::now().timestamp_nanos_opt().unwrap_or(123456789) as u64) | 1;

        let mut next_unit = || -> f64 {
            rng_state ^= rng_state << 13;
            rng_state ^= rng_state >> 7;
            rng_state ^= rng_state << 17;
            // [-1.0, 1.0]
            ((rng_state as f64) / (u64::MAX as f64)) * 2.0 - 1.0
        };

        loop {
            tokio::time::sleep(Duration::from_millis(500)).await;
            step = step.wrapping_add(1);
            let now = Utc::now();
            let ingest_ts_ns = now.timestamp_nanos_opt().unwrap_or(0);

            // 1. Equities (organic random walk with tick rounding)
            for (_idx, (key, price, tick_step)) in equities.iter_mut().enumerate() {
                let shock = next_unit() * (*tick_step) * 2.5;
                *price = (*price + shock).max(1.0);
                let ltp = Decimal::from_f64((*price / 0.05).round() * 0.05)
                    .unwrap_or(dec!(100))
                    .round_dp(2);
                let spread = Decimal::from_f64(*tick_step).unwrap_or(dec!(0.05));
                let _ = tx.send(MarketTick {
                    symbol_id: self.interner.intern(key),
                    ltp,
                    bid: ltp - spread,
                    ask: ltp + spread,
                    bid_qty: dec!(250),
                    ask_qty: dec!(250),
                    last_qty: Decimal::from_u64(10 + (((shock.abs() * 1000.0) as u64) % 90))
                        .unwrap_or(dec!(25)),
                    volume_24h: Some(dec!(1500000)),
                    open_interest: None,
                    timestamp: now,
                    ingest_ts_ns,
                });
            }

            // 2. NIFTY50 Spot & NIFTY Future (momentum + mean-reverting random walk)
            let mean_reversion = (24650.0 - nifty_spot) * 0.002;
            nifty_momentum = nifty_momentum * 0.65 + next_unit() * 4.5 + mean_reversion;
            nifty_spot = (nifty_spot + nifty_momentum).max(20000.0);
            let spot_rounded = (nifty_spot / 0.05).round() * 0.05;
            let spot_dec = Decimal::from_f64(spot_rounded).unwrap_or(dec!(24650)).round_dp(2);
            let _ = tx.send(MarketTick {
                symbol_id: self.interner.intern("NSE:NIFTY50"),
                ltp: spot_dec,
                bid: spot_dec - dec!(0.25),
                ask: spot_dec + dec!(0.25),
                bid_qty: dec!(0),
                ask_qty: dec!(0),
                last_qty: dec!(0),
                volume_24h: None,
                open_interest: None,
                timestamp: now,
                ingest_ts_ns,
            });

            let fut_dec = (spot_dec + dec!(42.50)).round_dp(2);
            let _ = tx.send(MarketTick {
                symbol_id: self.interner.intern("NFO:NIFTY_FUT"),
                ltp: fut_dec,
                bid: fut_dec - dec!(0.50),
                ask: fut_dec + dec!(0.50),
                bid_qty: dec!(750),
                ask_qty: dec!(750),
                last_qty: dec!(75),
                volume_24h: Some(dec!(3200000)),
                open_interest: Some(12_400_000 + step * 75),
                timestamp: now,
                ingest_ts_ns,
            });

            // 3. NIFTY Option Chain (ATM ± 5 strikes, Black-Scholes priced)
            let t_years = 7.0 / 365.0;
            let r = 0.065;
            let iv = 0.145;
            for (s_idx, strike) in strikes.iter().enumerate() {
                for is_call in [true, false] {
                    let g = black_scholes_greeks(nifty_spot, *strike as f64, t_years, r, iv, is_call);
                    let raw = (g.theoretical_price * 20.0).round() / 20.0; // align to 0.05 tick
                    let ltp = Decimal::from_f64(raw.max(0.05))
                        .unwrap_or(dec!(1.00))
                        .round_dp(2);
                    let opt_suffix = if is_call { "CE" } else { "PE" };
                    let key = format!("NFO:NIFTY26DEC{strike}{opt_suffix}");

                    let _ = tx.send(MarketTick {
                        symbol_id: self.interner.intern(&key),
                        ltp,
                        bid: (ltp - dec!(0.10)).max(dec!(0.05)),
                        ask: ltp + dec!(0.10),
                        bid_qty: dec!(1500),
                        ask_qty: dec!(1500),
                        last_qty: dec!(75),
                        volume_24h: Some(dec!(850000)),
                        open_interest: Some(2_500_000 + (s_idx as u64 * 150_000) + step * 75),
                        timestamp: now,
                        ingest_ts_ns,
                    });
                }
            }
        }
    }
}
