pub mod accounts;
pub mod fills;
pub mod gtt;
pub mod instruments;
pub mod orders;

pub use accounts::*;
pub use fills::*;
pub use gtt::*;
pub use instruments::*;
pub use orders::*;

use erandil_domain::{
    AssetClass, Exchange, OrderStatus, OrderType, ProductType, Side, TimeInForce,
};

pub(crate) fn parse_exchange(s: &str) -> Exchange {
    match s {
        "NSE" => Exchange::Nse,
        "NFO" => Exchange::Nfo,
        "BSE" => Exchange::Bse,
        "NASDAQ" => Exchange::Nasdaq,
        "NYSE" => Exchange::Nyse,
        _ => Exchange::Binance,
    }
}

pub(crate) fn parse_asset_class(s: &str) -> AssetClass {
    match s {
        "EQUITY" => AssetClass::Equity,
        "FUTURE" => AssetClass::Future,
        "OPTION" => AssetClass::Option,
        _ => AssetClass::Crypto,
    }
}

pub(crate) fn parse_side(s: &str) -> Side {
    if s == "SELL" { Side::Sell } else { Side::Buy }
}

pub(crate) fn side_str(s: Side) -> &'static str {
    match s {
        Side::Buy => "BUY",
        Side::Sell => "SELL",
    }
}

pub(crate) fn order_type_str(t: OrderType) -> &'static str {
    match t {
        OrderType::Market => "MARKET",
        OrderType::Limit => "LIMIT",
        OrderType::Sl => "SL",
        OrderType::SlM => "SL_M",
        OrderType::TrailingSl => "TRAILING_SL",
    }
}

pub(crate) fn parse_order_type(s: &str) -> OrderType {
    match s {
        "LIMIT" => OrderType::Limit,
        "SL" => OrderType::Sl,
        "SL_M" => OrderType::SlM,
        "TRAILING_SL" => OrderType::TrailingSl,
        _ => OrderType::Market,
    }
}

pub(crate) fn product_type_str(p: ProductType) -> &'static str {
    match p {
        ProductType::Cnc => "CNC",
        ProductType::Mis => "MIS",
        ProductType::Nrml => "NRML",
        ProductType::Spot => "SPOT",
        ProductType::Perp => "PERP",
    }
}

pub(crate) fn parse_product_type(s: &str) -> ProductType {
    match s {
        "CNC" => ProductType::Cnc,
        "MIS" => ProductType::Mis,
        "NRML" => ProductType::Nrml,
        "PERP" => ProductType::Perp,
        _ => ProductType::Spot,
    }
}

pub(crate) fn status_str(st: OrderStatus) -> &'static str {
    match st {
        OrderStatus::PendingRms => "PENDING_RMS",
        OrderStatus::Open => "OPEN",
        OrderStatus::PartiallyFilled => "PARTIALLY_FILLED",
        OrderStatus::Filled => "FILLED",
        OrderStatus::Cancelled => "CANCELLED",
        OrderStatus::Rejected => "REJECTED",
    }
}

pub(crate) fn parse_status(s: &str) -> OrderStatus {
    match s {
        "PENDING_RMS" => OrderStatus::PendingRms,
        "OPEN" => OrderStatus::Open,
        "PARTIALLY_FILLED" => OrderStatus::PartiallyFilled,
        "FILLED" => OrderStatus::Filled,
        "CANCELLED" => OrderStatus::Cancelled,
        _ => OrderStatus::Rejected,
    }
}

pub(crate) fn tif_str(t: TimeInForce) -> &'static str {
    match t {
        TimeInForce::Day => "DAY",
        TimeInForce::Ioc => "IOC",
        TimeInForce::Fok => "FOK",
        TimeInForce::Gtc => "GTC",
    }
}

pub(crate) fn parse_tif(s: &str) -> TimeInForce {
    match s {
        "IOC" => TimeInForce::Ioc,
        "FOK" => TimeInForce::Fok,
        "GTC" => TimeInForce::Gtc,
        _ => TimeInForce::Day,
    }
}
