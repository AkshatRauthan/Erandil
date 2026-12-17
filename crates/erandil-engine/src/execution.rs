use erandil_domain::{AssetClass, Exchange, MarketTick, OrderBookSnapshot, Side};
use rust_decimal::prelude::ToPrimitive;
use rust_decimal::Decimal;
use std::collections::VecDeque;

/// Maximum slippage cap in basis points (5.00%) to prevent runaway fills on illiquid strikes.
pub const MAX_SLIPPAGE_BPS: f64 = 500.0;

#[derive(Debug, Clone)]
pub struct ExecutionConfig {
    /// Market-impact coefficient `k` in `k * sigma * sqrt(Q / V_1m)`.
    pub impact_coeff_k: f64,
    /// Fallback spread (in bps) when `latest_depth` is unavailable.
    pub fallback_spread_bps: f64,
    /// Minimum simulated round-trip network/exchange latency (ms).
    pub min_latency_ms: u64,
    /// Maximum simulated round-trip network/exchange latency (ms).
    pub max_latency_ms: u64,
    /// Whether market orders stop at available L2 depth (`true`) or walk into modeled impact (`false`).
    pub enable_partial_fills: bool,
    /// Hard cap on modeled slippage in bps (defaults to `MAX_SLIPPAGE_BPS`).
    pub max_slippage_bps: f64,
}

impl Default for ExecutionConfig {
    fn default() -> Self {
        Self {
            impact_coeff_k: 0.08,
            fallback_spread_bps: 5.0,
            min_latency_ms: 0,
            max_latency_ms: 0,
            enable_partial_fills: false,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
        }
    }
}

impl ExecutionConfig {
    /// Segment-calibrated realistic execution parameters.
    pub fn for_segment(exchange: Exchange, asset_class: AssetClass) -> Self {
        match (exchange, asset_class) {
            (Exchange::Nfo, _) | (_, AssetClass::Option) | (_, AssetClass::Future) => Self {
                impact_coeff_k: 0.15,
                fallback_spread_bps: 8.0,
                min_latency_ms: 18,
                max_latency_ms: 45,
                enable_partial_fills: false,
                max_slippage_bps: MAX_SLIPPAGE_BPS,
            },
            (Exchange::Nse | Exchange::Bse, AssetClass::Equity) => Self {
                impact_coeff_k: 0.08,
                fallback_spread_bps: 5.0,
                min_latency_ms: 18,
                max_latency_ms: 45,
                enable_partial_fills: false,
                max_slippage_bps: MAX_SLIPPAGE_BPS,
            },
            (Exchange::Nasdaq | Exchange::Nyse, _) => Self {
                impact_coeff_k: 0.08,
                fallback_spread_bps: 4.0,
                min_latency_ms: 8,
                max_latency_ms: 25,
                enable_partial_fills: false,
                max_slippage_bps: MAX_SLIPPAGE_BPS,
            },
            (Exchange::Binance, _) | (_, AssetClass::Crypto) => Self {
                impact_coeff_k: 0.05,
                fallback_spread_bps: 3.0,
                min_latency_ms: 25,
                max_latency_ms: 65,
                enable_partial_fills: false,
                max_slippage_bps: MAX_SLIPPAGE_BPS,
            },
        }
    }
}

#[derive(Debug, Clone)]
pub struct FillSimulation {
    pub vwap_fill_price: Decimal,
    pub filled_qty: Decimal,
    pub unfilled_qty: Decimal,
    pub spread_cost_bps: f64,
    pub market_impact_bps: f64,
    pub total_slippage_bps: f64,
    pub levels_consumed: usize,
    pub slippage_cap_hit: bool,
}

pub trait ExecutionModel: Send + Sync {
    fn simulate_market_fill(
        &self,
        side: Side,
        qty: Decimal,
        tick: &MarketTick,
        depth: Option<&OrderBookSnapshot>,
        rolling_1m_vol: f64,
        rolling_1m_volume: f64,
        cfg: &ExecutionConfig,
    ) -> FillSimulation;
}

/// Tracks rolling 1-minute realized volatility (bps) and 1-minute traded volume per symbol.
#[derive(Debug, Default)]
pub struct RollingVolTracker {
    samples: VecDeque<(i64, f64, f64)>, // (ts_ms, ltp, qty)
}

impl RollingVolTracker {
    pub fn record_tick(&mut self, ts_ms: i64, ltp: Decimal, last_qty: Decimal) {
        let px = ltp.to_f64().unwrap_or(0.0);
        let qty = last_qty.to_f64().unwrap_or(0.0).max(0.0);
        if px <= 0.0 {
            return;
        }
        self.samples.push_back((ts_ms, px, qty));
        let cutoff = ts_ms - 60_000;
        while let Some(&(t, _, _)) = self.samples.front() {
            if t < cutoff {
                self.samples.pop_front();
            } else {
                break;
            }
        }
    }

    /// Returns `(rolling_1m_vol_bps, rolling_1m_volume)`.
    pub fn stats(&self) -> (f64, f64) {
        if self.samples.len() < 2 {
            let vol_sum: f64 = self.samples.iter().map(|s| s.2).sum();
            return (10.0, vol_sum.max(1.0));
        }
        let mut sq_ret_sum = 0.0;
        let mut vol_sum = 0.0;
        let mut prev_px = self.samples[0].1;
        vol_sum += self.samples[0].2;

        for &(_, px, qty) in self.samples.iter().skip(1) {
            vol_sum += qty;
            if prev_px > 0.0 && px > 0.0 {
                let r = (px / prev_px).ln() * 10_000.0; // return in bps
                sq_ret_sum += r * r;
            }
            prev_px = px;
        }

        let sigma_bps = sq_ret_sum.sqrt().max(1.0);
        (sigma_bps, vol_sum.max(1.0))
    }
}

#[derive(Debug, Default, Clone, Copy)]
pub struct RealisticExecutionModel;

impl ExecutionModel for RealisticExecutionModel {
    fn simulate_market_fill(
        &self,
        side: Side,
        qty: Decimal,
        tick: &MarketTick,
        depth: Option<&OrderBookSnapshot>,
        rolling_1m_vol: f64,
        rolling_1m_volume: f64,
        cfg: &ExecutionConfig,
    ) -> FillSimulation {
        if qty <= Decimal::ZERO {
            return FillSimulation {
                vwap_fill_price: tick.ltp,
                filled_qty: Decimal::ZERO,
                unfilled_qty: Decimal::ZERO,
                spread_cost_bps: 0.0,
                market_impact_bps: 0.0,
                total_slippage_bps: 0.0,
                levels_consumed: 0,
                slippage_cap_hit: false,
            };
        }

        let ref_mid = if tick.bid > Decimal::ZERO && tick.ask > Decimal::ZERO {
            (tick.bid + tick.ask) / Decimal::from(2)
        } else {
            tick.ltp
        };
        let ref_mid_f64 = ref_mid.to_f64().unwrap_or(1.0).max(1e-8);

        let spread_bps = if tick.bid > Decimal::ZERO && tick.ask > tick.bid {
            ((tick.ask - tick.bid).to_f64().unwrap_or(0.0) / ref_mid_f64) * 10_000.0
        } else {
            cfg.fallback_spread_bps
        };

        let qty_f64 = qty.to_f64().unwrap_or(0.0).max(0.0);
        let vol_1m = rolling_1m_volume.max(1.0);
        let raw_impact_bps = cfg.impact_coeff_k * rolling_1m_vol.max(1.0) * (qty_f64 / vol_1m).sqrt();

        // 1. Walk L2 orderbook if present and non-empty
        if let Some(book) = depth {
            let levels = match side {
                Side::Buy => &book.asks,
                Side::Sell => &book.bids,
            };
            if !levels.is_empty() {
                let mut filled = Decimal::ZERO;
                let mut notional = Decimal::ZERO;
                let mut levels_consumed = 0usize;
                let mut worst_level_px = levels[0].price;

                for lvl in levels {
                    if lvl.qty <= Decimal::ZERO || lvl.price <= Decimal::ZERO {
                        continue;
                    }
                    let take = (qty - filled).min(lvl.qty);
                    if take > Decimal::ZERO {
                        filled += take;
                        notional += take * lvl.price;
                        levels_consumed += 1;
                        worst_level_px = lvl.price;
                    }
                    if filled >= qty {
                        break;
                    }
                }

                let remaining = qty - filled;
                if remaining > Decimal::ZERO && !cfg.enable_partial_fills && filled > Decimal::ZERO {
                    // Price overflow remainder at worst_level_px + square-root market impact
                    let raw_slip_bps = 0.5 * spread_bps + raw_impact_bps;
                    let capped_slip_bps = raw_slip_bps.min(cfg.max_slippage_bps);
                    let slippage_cap_hit = raw_slip_bps > cfg.max_slippage_bps;
                    if slippage_cap_hit {
                        tracing::warn!(
                            symbol_id = tick.symbol_id.0,
                            raw_slip_bps,
                            cap_bps = cfg.max_slippage_bps,
                            "SlippageCapHit on illiquid L2 overflow"
                        );
                    }
                    let mult = match side {
                        Side::Buy => 1.0 + capped_slip_bps / 10_000.0,
                        Side::Sell => (1.0 - capped_slip_bps / 10_000.0).max(0.0001),
                    };
                    let overflow_px = Decimal::from_f64_retain(
                        worst_level_px.to_f64().unwrap_or(ref_mid_f64) * mult,
                    )
                    .unwrap_or(worst_level_px)
                    .round_dp(8);

                    notional += remaining * overflow_px;
                    filled = qty;

                    let vwap = (notional / filled).round_dp(8);
                    let total_slip = compute_signed_slippage_bps(side, vwap, ref_mid, cfg.max_slippage_bps);
                    return FillSimulation {
                        vwap_fill_price: vwap,
                        filled_qty: filled,
                        unfilled_qty: Decimal::ZERO,
                        spread_cost_bps: 0.5 * spread_bps,
                        market_impact_bps: raw_impact_bps.min(cfg.max_slippage_bps),
                        total_slippage_bps: total_slip,
                        levels_consumed,
                        slippage_cap_hit,
                    };
                }

                if filled > Decimal::ZERO {
                    let vwap = (notional / filled).round_dp(8);
                    let total_slip = compute_signed_slippage_bps(side, vwap, ref_mid, cfg.max_slippage_bps);
                    return FillSimulation {
                        vwap_fill_price: vwap,
                        filled_qty: filled,
                        unfilled_qty: qty - filled,
                        spread_cost_bps: 0.5 * spread_bps,
                        market_impact_bps: (total_slip - 0.5 * spread_bps).max(0.0),
                        total_slippage_bps: total_slip,
                        levels_consumed,
                        slippage_cap_hit: false,
                    };
                }
            }
        }

        // 2. Fallback when L2 depth is absent or empty
        let base_px = match side {
            Side::Buy if tick.ask > Decimal::ZERO => tick.ask,
            Side::Sell if tick.bid > Decimal::ZERO => tick.bid,
            _ => tick.ltp,
        };
        let raw_slip_bps = 0.5 * spread_bps + raw_impact_bps;
        let slippage_cap_hit = raw_slip_bps > cfg.max_slippage_bps;
        let capped_slip_bps = raw_slip_bps.min(cfg.max_slippage_bps);
        if slippage_cap_hit {
            tracing::warn!(
                symbol_id = tick.symbol_id.0,
                raw_slip_bps,
                cap_bps = cfg.max_slippage_bps,
                "SlippageCapHit on L1 fallback fill"
            );
        }

        let impact_only_bps = (capped_slip_bps - 0.5 * spread_bps).max(0.0);
        let mult = match side {
            Side::Buy => 1.0 + impact_only_bps / 10_000.0,
            Side::Sell => (1.0 - impact_only_bps / 10_000.0).max(0.0001),
        };
        let fill_px = Decimal::from_f64_retain(base_px.to_f64().unwrap_or(ref_mid_f64) * mult)
            .unwrap_or(base_px)
            .round_dp(8);

        FillSimulation {
            vwap_fill_price: fill_px,
            filled_qty: qty,
            unfilled_qty: Decimal::ZERO,
            spread_cost_bps: 0.5 * spread_bps,
            market_impact_bps: impact_only_bps,
            total_slippage_bps: capped_slip_bps,
            levels_consumed: 0,
            slippage_cap_hit,
        }
    }
}

fn compute_signed_slippage_bps(side: Side, vwap: Decimal, ref_mid: Decimal, cap_bps: f64) -> f64 {
    let mid_f = ref_mid.to_f64().unwrap_or(0.0);
    let vwap_f = vwap.to_f64().unwrap_or(0.0);
    if mid_f <= 0.0 {
        return 0.0;
    }
    let raw = match side {
        Side::Buy => ((vwap_f - mid_f) / mid_f) * 10_000.0,
        Side::Sell => ((mid_f - vwap_f) / mid_f) * 10_000.0,
    };
    raw.max(0.0).min(cap_bps)
}
