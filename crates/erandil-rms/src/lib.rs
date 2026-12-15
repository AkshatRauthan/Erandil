use chrono::{DateTime, Utc};
use erandil_domain::{
    AssetClass, Instrument, MarketTick, OrderType, PlaceOrderRequest, ProductType, Side,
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
                OrderType::Market | OrderType::SlM => (tick.ask * dec!(1.01)).round_dp(8),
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
                OrderType::Market | OrderType::SlM => (tick.ask * dec!(1.01)).round_dp(8),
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
}
