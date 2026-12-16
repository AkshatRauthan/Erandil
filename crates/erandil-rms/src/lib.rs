use chrono::{DateTime, Utc};
use erandil_domain::{
    AssetClass, Instrument, MarketTick, OrderType, PlaceOrderRequest, Position, ProductType, Side,
    TimeInForce,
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
}

pub fn compute_fee(notional: Decimal, fee_bps: Decimal) -> Decimal {
    (notional * fee_bps / dec!(10000)).round_dp(8)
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

    if let Some(dq) = req.disclosed_qty {
        if dq <= Decimal::ZERO || dq > req.qty || (dq % instrument.lot_size) != Decimal::ZERO {
            return Err(RmsError::InvalidOrderFlags(
                "disclosed_qty must be positive, <= qty, and a multiple of lot_size",
            ));
        }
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
        // Equity MIS (5x intraday) / Crypto Perp (5x default)
        (_, _, _) => {
            let ref_price = req.limit_price.unwrap_or(tick.ask);
            let notional = (req.qty * ref_price).round_dp(8);
            let est_margin = (notional * dec!(0.20)).round_dp(8);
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
        };
        let res = pre_trade_check(&req, &sample_instrument(), Some(&tick), dec!(100000), dec!(2), now);
        assert!(matches!(res, Err(RmsError::ReduceOnlyViolation { .. })));
    }
}
