pub mod gatekeeper;
pub mod prop_challenge;
pub mod sentinel;

use chrono::{DateTime, Utc};
use erandil_domain::{
    AssetClass, Exchange, Instrument, MarketTick, OrderType, PlaceOrderRequest, Position,
    ProductType, Side, TimeInForce,
};
use rust_decimal::Decimal;
use rust_decimal_macros::dec;
use thiserror::Error;

/// Maximum age of a quote before Market orders are rejected by the Stale-Feed Circuit Breaker.
pub const MAX_FEED_STALENESS_MS: i64 = 5_000;

/// Default Spot/Crypto taker/maker fee in basis points (10 bps = 0.10%).
pub const DEFAULT_FEE_BPS: Decimal = dec!(10);

#[derive(Debug, Error)]
pub enum RmsError {
    #[error("insufficient buying power: required {required}, available {available}")]
    InsufficientMargin { required: Decimal, available: Decimal },
    #[error("insufficient holdings to sell: requested {requested}, available {available}")]
    InsufficientHoldings { requested: Decimal, available: Decimal },
    #[error("invalid quantity {qty}: must be positive and a multiple of lot_size {lot_size}")]
    InvalidLotSize { qty: Decimal, lot_size: Decimal },
    #[error("price {price} is not aligned to tick_size {tick_size}")]
    InvalidTickSize { price: Decimal, tick_size: Decimal },
    #[error("missing required price field: {0}")]
    MissingPrice(&'static str),
    #[error("no live quote available for symbol")]
    NoQuoteAvailable,
    #[error("feed degraded: quote is stale by {staleness_ms}ms (max {MAX_FEED_STALENESS_MS}ms)")]
    StaleFeed { staleness_ms: i64 },
    #[error("reduce_only order rejected: requested {requested}, open opposite position {position_qty}")]
    ReduceOnlyViolation {
        requested: Decimal,
        position_qty: Decimal,
    },
    #[error("invalid order flags: {0}")]
    InvalidOrderFlags(&'static str),
    #[error("price {price} breaches circuit band [{lower}, {upper}]")]
    CircuitBreakerViolation {
        price: Decimal,
        lower: Decimal,
        upper: Decimal,
    },
    #[error("Kill-switch active for {segment} ({reason}) until {unlocks_at}. Only reduce_only orders permitted.")]
    KillSwitchLocked {
        segment: String,
        reason: String,
        unlocks_at: String,
    },
    #[error("Fat-finger notional breach: order notional {notional} exceeds {max_pct}% of equity ({limit})")]
    FatFingerNotional {
        notional: Decimal,
        max_pct: Decimal,
        limit: Decimal,
    },
    #[error("Price band breach: limit price {limit_price} deviates {dev_pct}% from mark {mark_price} (max {band_pct}%)")]
    PriceBandBreach {
        limit_price: Decimal,
        mark_price: Decimal,
        dev_pct: Decimal,
        band_pct: Decimal,
    },
    #[error("Portfolio Greek/Margin limit breached: {metric} projected {projected} > cap {cap}")]
    GreekOrMarginBreach {
        metric: String,
        projected: Decimal,
        cap: Decimal,
    },
}

pub fn compute_fee(notional: Decimal, fee_bps: Decimal) -> Decimal {
    (notional * fee_bps / dec!(10000)).round_dp(8)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FeeBreakdown {
    pub brokerage: Decimal,
    pub exchange_fee: Decimal,
    pub taxes: Decimal,
}

impl FeeBreakdown {
    pub fn total(&self) -> Decimal {
        self.brokerage + self.exchange_fee + self.taxes
    }
}

/// Segment-specific brokerage + exchange fee + statutory taxes (Indian NSE/BSE/NFO & Global).
pub fn compute_segment_fees(
    exchange: Exchange,
    asset_class: AssetClass,
    product_type: ProductType,
    side: Side,
    notional: Decimal,
) -> FeeBreakdown {
    if notional <= Decimal::ZERO {
        return FeeBreakdown {
            brokerage: Decimal::ZERO,
            exchange_fee: Decimal::ZERO,
            taxes: Decimal::ZERO,
        };
    }

    match exchange {
        Exchange::Nse | Exchange::Bse | Exchange::Nfo => {
            let brokerage = match (asset_class, product_type) {
                (AssetClass::Equity, ProductType::Cnc) => Decimal::ZERO,
                (AssetClass::Option, _) => dec!(20),
                _ => (notional * dec!(0.0003)).min(dec!(20)).round_dp(8),
            };
            let exchange_fee = match asset_class {
                AssetClass::Equity => (notional * dec!(0.0000297)).round_dp(8),
                AssetClass::Future => (notional * dec!(0.0000173)).round_dp(8),
                AssetClass::Option => (notional * dec!(0.0003503)).round_dp(8),
                AssetClass::Crypto => Decimal::ZERO,
            };
            let sebi = (notional * dec!(0.000001)).round_dp(8);
            let stt = match (asset_class, product_type, side) {
                (AssetClass::Equity, ProductType::Cnc, _) => (notional * dec!(0.001)).round_dp(8),
                (AssetClass::Equity, _, Side::Sell) => (notional * dec!(0.00025)).round_dp(8),
                (AssetClass::Future, _, Side::Sell) => (notional * dec!(0.0002)).round_dp(8),
                (AssetClass::Option, _, Side::Sell) => (notional * dec!(0.001)).round_dp(8),
                _ => Decimal::ZERO,
            };
            let stamp = match (asset_class, product_type, side) {
                (AssetClass::Equity, ProductType::Cnc, Side::Buy) => {
                    (notional * dec!(0.00015)).round_dp(8)
                }
                (AssetClass::Equity, _, Side::Buy) => (notional * dec!(0.00003)).round_dp(8),
                (AssetClass::Future, _, Side::Buy) => (notional * dec!(0.00002)).round_dp(8),
                (AssetClass::Option, _, Side::Buy) => (notional * dec!(0.00003)).round_dp(8),
                _ => Decimal::ZERO,
            };
            let gst = ((brokerage + exchange_fee + sebi) * dec!(0.18)).round_dp(8);
            FeeBreakdown {
                brokerage,
                exchange_fee,
                taxes: (stt + stamp + sebi + gst).round_dp(8),
            }
        }
        Exchange::Binance => {
            let bps = if product_type == ProductType::Perp {
                dec!(5)
            } else {
                DEFAULT_FEE_BPS
            };
            FeeBreakdown {
                brokerage: compute_fee(notional, bps),
                exchange_fee: Decimal::ZERO,
                taxes: Decimal::ZERO,
            }
        }
        Exchange::Nasdaq | Exchange::Nyse => {
            let sec_fee = if side == Side::Sell {
                (notional * dec!(0.0000278)).round_dp(8)
            } else {
                Decimal::ZERO
            };
            FeeBreakdown {
                brokerage: Decimal::ZERO,
                exchange_fee: Decimal::ZERO,
                taxes: sec_fee,
            }
        }
    }
}

/// Compute Option writer margin with hedged spread relief if a protective long exists on the same expiry & option_type.
pub fn compute_hedged_option_margin(
    req: &PlaceOrderRequest,
    instrument: &Instrument,
    tick: &MarketTick,
    open_option_positions: &[(Position, Instrument)],
) -> (Decimal, bool) {
    let short_strike = instrument.strike.unwrap_or(tick.bid);
    let premium_per_unit = req.limit_price.unwrap_or(tick.bid);

    // Look for protective long on same exchange, expiry, and option_type
    let mut best_hedge_qty = Decimal::ZERO;
    let mut best_spread_width = Decimal::ZERO;

    for (pos, pos_inst) in open_option_positions {
        if pos.net_qty <= Decimal::ZERO {
            continue;
        }
        if pos_inst.asset_class != AssetClass::Option
            || pos_inst.expiry != instrument.expiry
            || pos_inst.option_type != instrument.option_type
        {
            continue;
        }
        let long_strike = pos_inst.strike.unwrap_or(short_strike);
        let spread_width = (short_strike - long_strike).abs();
        let cover = req.qty.min(pos.net_qty);
        if cover > best_hedge_qty {
            best_hedge_qty = cover;
            best_spread_width = spread_width;
        }
    }

    let unhedged_qty = (req.qty - best_hedge_qty).max(Decimal::ZERO);
    let hedged_margin = if best_hedge_qty > Decimal::ZERO {
        let max_loss = (best_spread_width * best_hedge_qty).round_dp(8);
        let net_premium = (premium_per_unit * best_hedge_qty).round_dp(8);
        // Defined risk spread blocks max(max_loss - credit, 0) + min buffer (or max_loss)
        max_loss.max(net_premium)
    } else {
        Decimal::ZERO
    };

    let unhedged_margin = if unhedged_qty > Decimal::ZERO {
        let notional = (unhedged_qty * short_strike).round_dp(8);
        let prem = (unhedged_qty * tick.bid).round_dp(8);
        (notional * dec!(0.15)).round_dp(8) + prem
    } else {
        Decimal::ZERO
    };

    let est_fee = compute_segment_fees(
        instrument.exchange,
        instrument.asset_class,
        req.product_type,
        req.side,
        (req.qty * premium_per_unit).round_dp(8),
    )
    .total();

    (
        (hedged_margin + unhedged_margin + est_fee).round_dp(8),
        best_hedge_qty > Decimal::ZERO,
    )
}

/// Pre-trade check with optional hedged option spread margin relief.
pub fn pre_trade_check_with_hedges(
    req: &PlaceOrderRequest,
    instrument: &Instrument,
    latest_tick: Option<&MarketTick>,
    available_cash: Decimal,
    current_position_qty: Decimal,
    open_option_positions: &[(Position, Instrument)],
    now: DateTime<Utc>,
) -> Result<(Decimal, bool), RmsError> {
    if instrument.asset_class == AssetClass::Option && req.side == Side::Sell && !req.reduce_only {
        // Run validation with generous cash, then apply exact hedged margin check
        let _ = pre_trade_check(
            req,
            instrument,
            latest_tick,
            Decimal::from(1_000_000_000i64),
            current_position_qty,
            now,
        )?;
        let tick = latest_tick.ok_or(RmsError::NoQuoteAvailable)?;
        let (required, hedged) =
            compute_hedged_option_margin(req, instrument, tick, open_option_positions);
        if available_cash < required {
            return Err(RmsError::InsufficientMargin {
                required,
                available: available_cash,
            });
        }
        return Ok((required, hedged));
    }
    let req_margin = pre_trade_check(
        req,
        instrument,
        latest_tick,
        available_cash,
        current_position_qty,
        now,
    )?;
    Ok((req_margin, false))
}

pub fn validate_lot_size(qty: Decimal, lot_size: Decimal) -> Result<(), RmsError> {
    if lot_size <= Decimal::ZERO || qty <= Decimal::ZERO || (qty % lot_size) != Decimal::ZERO {
        return Err(RmsError::InvalidLotSize { qty, lot_size });
    }
    Ok(())
}

pub fn validate_tick_size(price: Decimal, tick_size: Decimal) -> Result<(), RmsError> {
    if price <= Decimal::ZERO || tick_size <= Decimal::ZERO || (price % tick_size) != Decimal::ZERO
    {
        return Err(RmsError::InvalidTickSize { price, tick_size });
    }
    Ok(())
}

/// Check feed freshness (Stale-Feed Circuit Breaker).
pub fn validate_feed_freshness(tick: &MarketTick, now: DateTime<Utc>) -> Result<(), RmsError> {
    let staleness_ms = (now - tick.timestamp).num_milliseconds();
    if staleness_ms > MAX_FEED_STALENESS_MS {
        return Err(RmsError::StaleFeed { staleness_ms });
    }
    Ok(())
}

/// Validate static order fields, lot/tick alignment, and compute required cash/margin to block.
pub fn pre_trade_check(
    req: &PlaceOrderRequest,
    instrument: &Instrument,
    latest_tick: Option<&MarketTick>,
    available_cash: Decimal,
    current_position_qty: Decimal,
    now: DateTime<Utc>,
) -> Result<Decimal, RmsError> {
    validate_lot_size(req.qty, instrument.lot_size)?;

    if req.post_only {
        if req.order_type != OrderType::Limit {
            return Err(RmsError::InvalidOrderFlags(
                "post_only is only supported for LIMIT orders",
            ));
        }
        if matches!(req.time_in_force, TimeInForce::Ioc | TimeInForce::Fok) {
            return Err(RmsError::InvalidOrderFlags(
                "post_only cannot be combined with IOC or FOK",
            ));
        }
    }

    if matches!(req.time_in_force, TimeInForce::Ioc | TimeInForce::Fok)
        && matches!(
            req.order_type,
            OrderType::Sl | OrderType::SlM | OrderType::TrailingSl
        )
    {
        return Err(RmsError::InvalidOrderFlags(
            "IOC/FOK time_in_force cannot be used with stop-loss orders",
        ));
    }

    if let Some(dq) = req.disclosed_qty
        && (dq <= Decimal::ZERO || dq > req.qty || (dq % instrument.lot_size) != Decimal::ZERO) {
            return Err(RmsError::InvalidOrderFlags(
                "disclosed_qty must be positive, <= qty, and a multiple of lot_size",
            ));
        }

    if let Some(lev) = req.leverage {
        if req.product_type != ProductType::Perp {
            return Err(RmsError::InvalidOrderFlags(
                "custom leverage is only supported for PERP orders",
            ));
        }
        if lev < Decimal::ONE || lev > dec!(20) {
            return Err(RmsError::InvalidOrderFlags(
                "leverage must be between 1x and 20x",
            ));
        }
    }

    if let (Some(lower), Some(upper), Some(lp)) = (
        instrument.circuit_lower,
        instrument.circuit_upper,
        req.limit_price,
    ) && (lp < lower || lp > upper)
    {
        return Err(RmsError::CircuitBreakerViolation {
            price: lp,
            lower,
            upper,
        });
    }

    if req.reduce_only {
        let valid_reduction = match req.side {
            Side::Buy => current_position_qty < Decimal::ZERO && req.qty <= current_position_qty.abs(),
            Side::Sell => current_position_qty > Decimal::ZERO && req.qty <= current_position_qty,
        };
        if !valid_reduction {
            return Err(RmsError::ReduceOnlyViolation {
                requested: req.qty,
                position_qty: current_position_qty,
            });
        }
        let tick = latest_tick.ok_or(RmsError::NoQuoteAvailable)?;
        if matches!(req.order_type, OrderType::Market) {
            validate_feed_freshness(tick, now)?;
        }
        return Ok(Decimal::ZERO);
    }

    match req.order_type {
        OrderType::Market => {}
        OrderType::Limit => {
            let lp = req
                .limit_price
                .ok_or(RmsError::MissingPrice("limit_price"))?;
            validate_tick_size(lp, instrument.tick_size)?;
        }
        OrderType::Sl => {
            let tp = req
                .trigger_price
                .ok_or(RmsError::MissingPrice("trigger_price"))?;
            let lp = req
                .limit_price
                .ok_or(RmsError::MissingPrice("limit_price"))?;
            validate_tick_size(tp, instrument.tick_size)?;
            validate_tick_size(lp, instrument.tick_size)?;
        }
        OrderType::SlM => {
            let tp = req
                .trigger_price
                .ok_or(RmsError::MissingPrice("trigger_price"))?;
            validate_tick_size(tp, instrument.tick_size)?;
        }
        OrderType::TrailingSl => {
            let offset = req
                .trail_offset
                .ok_or(RmsError::MissingPrice("trail_offset"))?;
            if offset <= Decimal::ZERO {
                return Err(RmsError::InvalidOrderFlags(
                    "trail_offset must be positive for TRAILING_SL",
                ));
            }
            if req.trail_is_percent && offset > dec!(50) {
                return Err(RmsError::InvalidOrderFlags(
                    "percentage trail_offset must be <= 50",
                ));
            }
        }
    }

    let tick = latest_tick.ok_or(RmsError::NoQuoteAvailable)?;
    if matches!(req.order_type, OrderType::Market) {
        validate_feed_freshness(tick, now)?;
    }

    // Segment-specific margin & holdings rules
    match (instrument.asset_class, req.product_type, req.side) {
        (AssetClass::Option, _, Side::Buy) => {
            // Option buyers pay 100% premium upfront
            let ref_price = match req.order_type {
                OrderType::Limit | OrderType::Sl => req.limit_price.unwrap_or(tick.ask),
                OrderType::Market | OrderType::SlM | OrderType::TrailingSl => {
                    (tick.ask * dec!(1.01)).round_dp(8)
                }
            };
            let notional = (req.qty * ref_price).round_dp(8);
            let est_fee = compute_fee(notional, DEFAULT_FEE_BPS);
            let required = notional + est_fee;
            if available_cash < required {
                return Err(RmsError::InsufficientMargin {
                    required,
                    available: available_cash,
                });
            }
            Ok(required)
        }
        (AssetClass::Option, _, Side::Sell) => {
            // Option writers block ~15% of strike notional + premium
            let strike_or_ref = instrument.strike.unwrap_or(tick.bid);
            let notional = (req.qty * strike_or_ref).round_dp(8);
            let premium = (req.qty * tick.bid).round_dp(8);
            let span_margin = (notional * dec!(0.15)).round_dp(8);
            let est_fee = compute_fee(premium, DEFAULT_FEE_BPS);
            let required = span_margin + premium + est_fee;
            if available_cash < required {
                return Err(RmsError::InsufficientMargin {
                    required,
                    available: available_cash,
                });
            }
            Ok(required)
        }
        (AssetClass::Future, prod, _) => {
            let ref_price = req.limit_price.unwrap_or(tick.ask);
            let notional = (req.qty * ref_price).round_dp(8);
            let margin_rate = if prod == ProductType::Mis {
                dec!(0.10)
            } else {
                dec!(0.15)
            };
            let est_fee = compute_fee(notional, DEFAULT_FEE_BPS);
            let required = (notional * margin_rate).round_dp(8) + est_fee;
            if available_cash < required {
                return Err(RmsError::InsufficientMargin {
                    required,
                    available: available_cash,
                });
            }
            Ok(required)
        }
        (_, ProductType::Spot | ProductType::Cnc, Side::Buy) => {
            let ref_price = match req.order_type {
                OrderType::Limit | OrderType::Sl => req.limit_price.unwrap_or(tick.ask),
                OrderType::Market | OrderType::SlM | OrderType::TrailingSl => {
                    (tick.ask * dec!(1.01)).round_dp(8)
                }
            };
            let notional = (req.qty * ref_price).round_dp(8);
            let est_fee = compute_fee(notional, DEFAULT_FEE_BPS);
            let required = notional + est_fee;
            if available_cash < required {
                return Err(RmsError::InsufficientMargin {
                    required,
                    available: available_cash,
                });
            }
            Ok(required)
        }
        (_, ProductType::Spot | ProductType::Cnc, Side::Sell) => {
            if current_position_qty < req.qty {
                return Err(RmsError::InsufficientHoldings {
                    requested: req.qty,
                    available: current_position_qty,
                });
            }
            Ok(Decimal::ZERO)
        }
        // Equity MIS (5x intraday) / Crypto Perp (configurable 1x-20x, 5x default)
        (_, _, _) => {
            let ref_price = req.limit_price.unwrap_or(tick.ask);
            let notional = (req.qty * ref_price).round_dp(8);
            let margin_rate = if req.product_type == ProductType::Perp {
                req.leverage
                    .map(|l| (Decimal::ONE / l).round_dp(8))
                    .unwrap_or(dec!(0.20))
            } else {
                dec!(0.20)
            };
            let est_margin = (notional * margin_rate).round_dp(8);
            let est_fee = compute_fee(notional, DEFAULT_FEE_BPS);
            let required = est_margin + est_fee;
            if available_cash < required {
                return Err(RmsError::InsufficientMargin {
                    required,
                    available: available_cash,
                });
            }
            Ok(required)
        }
    }
}

#[derive(Debug, Clone)]
pub struct LiquidationCheck {
    pub unrealized_mtm: Decimal,
    pub maintenance_margin: Decimal,
    pub equity: Decimal,
    pub should_liquidate: bool,
}

/// Evaluate whether an account's leveraged positions (PERP / FUTURE / MIS) breach maintenance margin.
pub fn evaluate_liquidation(
    available_cash: Decimal,
    blocked_margin: Decimal,
    positions: &[(&Position, Decimal)], // (position, current_mark_price)
    maint_margin_ratio: Decimal,       // e.g. 0.05 (5% of notional)
) -> LiquidationCheck {
    let mut unrealized_mtm = Decimal::ZERO;
    let mut maint_margin = Decimal::ZERO;

    for (pos, mark_price) in positions {
        if pos.net_qty == Decimal::ZERO {
            continue;
        }
        let mtm = ((mark_price - pos.avg_entry_price) * pos.net_qty).round_dp(8);
        unrealized_mtm += mtm;
        if matches!(
            pos.product_type,
            ProductType::Perp | ProductType::Mis | ProductType::Nrml
        ) {
            let notional = (pos.net_qty.abs() * mark_price).round_dp(8);
            maint_margin += (notional * maint_margin_ratio).round_dp(8);
        }
    }

    let equity = available_cash + blocked_margin + unrealized_mtm;
    let should_liquidate = maint_margin > Decimal::ZERO && equity < maint_margin;

    LiquidationCheck {
        unrealized_mtm,
        maintenance_margin: maint_margin,
        equity,
        should_liquidate,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use erandil_domain::{AssetClass, Exchange, SymbolId};
    use uuid::Uuid;

    fn sample_instrument() -> Instrument {
        Instrument {
            symbol_id: SymbolId(1),
            instrument_key: "BINANCE:BTCUSDT".to_string(),
            exchange: Exchange::Binance,
            symbol: "BTCUSDT".to_string(),
            asset_class: AssetClass::Crypto,
            lot_size: dec!(0.00001),
            tick_size: dec!(0.01),
            expiry: None,
            strike: None,
            option_type: None,
            circuit_lower: None,
            circuit_upper: None,
        }
    }

    fn sample_tick(now: DateTime<Utc>) -> MarketTick {
        MarketTick {
            symbol_id: SymbolId(1),
            ltp: dec!(45000.00),
            bid: dec!(44999.00),
            ask: dec!(45001.00),
            bid_qty: dec!(2.0),
            ask_qty: dec!(2.0),
            last_qty: dec!(0.1),
            volume_24h: None,
            open_interest: None,
            timestamp: now,
            ingest_ts_ns: 0,
        }
    }

    #[test]
    fn rejects_stale_feed_on_market_order() {
        let now = Utc::now();
        let stale_tick = sample_tick(now - chrono::TimeDelta::seconds(10));
        let req = PlaceOrderRequest {
            account_id: Uuid::new_v4(),
            symbol_id: SymbolId(1),
            idempotency_key: Uuid::new_v4(),
            side: Side::Buy,
            order_type: OrderType::Market,
            product_type: ProductType::Spot,
            qty: dec!(0.1),
            limit_price: None,
            trigger_price: None,
            time_in_force: TimeInForce::Day,
            post_only: false,
            reduce_only: false,
            trail_offset: None,
            trail_is_percent: false,
            disclosed_qty: None,
            leverage: None,
        };
        let res = pre_trade_check(
            &req,
            &sample_instrument(),
            Some(&stale_tick),
            dec!(100000),
            dec!(0),
            now,
        );
        assert!(matches!(res, Err(RmsError::StaleFeed { .. })));
    }

    #[test]
    fn rejects_spot_sell_without_holdings() {
        let now = Utc::now();
        let tick = sample_tick(now);
        let req = PlaceOrderRequest {
            account_id: Uuid::new_v4(),
            symbol_id: SymbolId(1),
            idempotency_key: Uuid::new_v4(),
            side: Side::Sell,
            order_type: OrderType::Market,
            product_type: ProductType::Spot,
            qty: dec!(0.5),
            limit_price: None,
            trigger_price: None,
            time_in_force: TimeInForce::Day,
            post_only: false,
            reduce_only: false,
            trail_offset: None,
            trail_is_percent: false,
            disclosed_qty: None,
            leverage: None,
        };
        let res = pre_trade_check(
            &req,
            &sample_instrument(),
            Some(&tick),
            dec!(100000),
            dec!(0.1),
            now,
        );
        assert!(matches!(res, Err(RmsError::InsufficientHoldings { .. })));
    }

    #[test]
    fn triggers_liquidation_when_equity_falls_below_maintenance_margin() {
        let pos = Position {
            account_id: Uuid::new_v4(),
            symbol_id: SymbolId(1),
            product_type: ProductType::Perp,
            net_qty: dec!(1),
            avg_entry_price: dec!(50000),
            realized_pnl: Decimal::ZERO,
            blocked_margin: dec!(10000),
            updated_at: Utc::now(),
        };
        // Price drops to 40,000 -> -10,000 MTM; equity = 500 + 10000 - 10000 = 500 < 2000 maint
        let check = evaluate_liquidation(dec!(500), dec!(10000), &[(&pos, dec!(40000))], dec!(0.05));
        assert!(check.should_liquidate);
    }

    #[test]
    fn rejects_reduce_only_without_opposite_position() {
        let now = Utc::now();
        let tick = sample_tick(now);
        let req = PlaceOrderRequest {
            account_id: Uuid::new_v4(),
            symbol_id: SymbolId(1),
            idempotency_key: Uuid::new_v4(),
            side: Side::Buy,
            order_type: OrderType::Market,
            product_type: ProductType::Perp,
            qty: dec!(1),
            limit_price: None,
            trigger_price: None,
            time_in_force: TimeInForce::Day,
            post_only: false,
            reduce_only: true,
            trail_offset: None,
            trail_is_percent: false,
            disclosed_qty: None,
            leverage: None,
        };
        let res = pre_trade_check(&req, &sample_instrument(), Some(&tick), dec!(100000), dec!(2), now);
        assert!(matches!(res, Err(RmsError::ReduceOnlyViolation { .. })));
    }

    #[test]
    fn indian_cnc_vs_mis_fees_and_bull_call_spread_margin_relief() {
        let cnc_buy = compute_segment_fees(
            Exchange::Nse,
            AssetClass::Equity,
            ProductType::Cnc,
            Side::Buy,
            dec!(100000),
        );
        assert_eq!(cnc_buy.brokerage, Decimal::ZERO);
        assert!(cnc_buy.taxes > Decimal::ZERO);

        let now = Utc::now();
        let long_call = Instrument {
            symbol_id: SymbolId(10),
            instrument_key: "NFO:NIFTY_24000CE".to_string(),
            exchange: Exchange::Nfo,
            symbol: "NIFTY24000CE".to_string(),
            asset_class: AssetClass::Option,
            lot_size: dec!(25),
            tick_size: dec!(0.05),
            expiry: None,
            strike: Some(dec!(24000)),
            option_type: Some(erandil_domain::OptionType::Ce),
            circuit_lower: None,
            circuit_upper: None,
        };
        let mut short_call = long_call.clone();
        short_call.symbol_id = SymbolId(11);
        short_call.strike = Some(dec!(24200));

        let tick = sample_tick(now);
        let req = PlaceOrderRequest {
            account_id: Uuid::new_v4(),
            symbol_id: SymbolId(11),
            idempotency_key: Uuid::new_v4(),
            side: Side::Sell,
            order_type: OrderType::Limit,
            product_type: ProductType::Nrml,
            qty: dec!(25),
            limit_price: Some(dec!(120)),
            trigger_price: None,
            time_in_force: TimeInForce::Day,
            post_only: false,
            reduce_only: false,
            trail_offset: None,
            trail_is_percent: false,
            disclosed_qty: None,
            leverage: None,
        };

        let (naked, is_hedged_naked) = compute_hedged_option_margin(&req, &short_call, &tick, &[]);
        assert!(!is_hedged_naked);

        let long_pos = Position {
            account_id: req.account_id,
            symbol_id: SymbolId(10),
            product_type: ProductType::Nrml,
            net_qty: dec!(25),
            avg_entry_price: dec!(200),
            realized_pnl: Decimal::ZERO,
            blocked_margin: Decimal::ZERO,
            updated_at: now,
        };
        let (hedged, is_hedged) =
            compute_hedged_option_margin(&req, &short_call, &tick, &[(long_pos, long_call)]);
        assert!(is_hedged);
        assert!(hedged < naked / dec!(5), "hedged={hedged} should be << naked={naked}");
    }

    #[test]
    fn enforces_perp_leverage_and_equity_circuit_bands() {
        let now = Utc::now();
        let tick = sample_tick(now);
        let mut inst = sample_instrument();
        inst.circuit_lower = Some(dec!(45000));
        inst.circuit_upper = Some(dec!(55000));

        // 1. Out-of-band limit price rejected
        let oob = PlaceOrderRequest {
            account_id: Uuid::new_v4(),
            symbol_id: SymbolId(1),
            idempotency_key: Uuid::new_v4(),
            side: Side::Buy,
            order_type: OrderType::Limit,
            product_type: ProductType::Perp,
            qty: dec!(1),
            limit_price: Some(dec!(60000)),
            trigger_price: None,
            time_in_force: TimeInForce::Day,
            post_only: false,
            reduce_only: false,
            trail_offset: None,
            trail_is_percent: false,
            disclosed_qty: None,
            leverage: Some(dec!(10)),
        };
        assert!(matches!(
            pre_trade_check(&oob, &inst, Some(&tick), dec!(100000), dec!(0), now),
            Err(RmsError::CircuitBreakerViolation { .. })
        ));

        // 2. 20x leverage uses 5% margin + fee instead of 20%
        let mut lev20 = oob;
        lev20.limit_price = Some(dec!(50000));
        lev20.leverage = Some(dec!(20));
        let margin20 = pre_trade_check(&lev20, &inst, Some(&tick), dec!(100000), dec!(0), now).unwrap();
        // 50000 * 0.05 + 50 fee = 2550
        assert_eq!(margin20, dec!(2550));
    }
}
