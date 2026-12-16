use erandil_domain::{
    AssetClass, Instrument, MarketTick, OptionType, Position, black_scholes_greeks,
    implied_volatility,
};
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde::Serialize;
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize)]
pub struct AssetClassExposure {
    pub asset_class: String,
    pub gross_notional: Decimal,
    pub net_notional: Decimal,
    pub position_count: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExchangeExposure {
    pub exchange: String,
    pub gross_notional: Decimal,
}

#[derive(Debug, Clone, Serialize)]
pub struct PortfolioGreeksExposure {
    pub net_delta: f64,
    pub net_gamma: f64,
    pub net_theta: f64,
    pub net_vega: f64,
    pub total_gross_notional: Decimal,
    pub by_asset_class: Vec<AssetClassExposure>,
    pub by_exchange: Vec<ExchangeExposure>,
}

pub fn compute_portfolio_exposure(
    positions: &[(Position, Instrument)],
    quotes: &HashMap<u32, MarketTick>,
    nifty_spot: Option<f64>,
) -> PortfolioGreeksExposure {
    let mut net_delta = 0.0;
    let mut net_gamma = 0.0;
    let mut net_theta = 0.0;
    let mut net_vega = 0.0;
    let mut total_gross = Decimal::ZERO;

    let mut by_ac: HashMap<String, (Decimal, Decimal, usize)> = HashMap::new();
    let mut by_ex: HashMap<String, Decimal> = HashMap::new();

    for (pos, inst) in positions {
        if pos.net_qty == Decimal::ZERO {
            continue;
        }
        let price = quotes
            .get(&pos.symbol_id.0)
            .map(|q| q.ltp)
            .unwrap_or(pos.avg_entry_price);
        let signed_notional = (pos.net_qty * price).round_dp(4);
        let gross = signed_notional.abs();
        total_gross += gross;

        let ac_key = format!("{:?}", inst.asset_class).to_uppercase();
        let ac_entry = by_ac
            .entry(ac_key)
            .or_insert((Decimal::ZERO, Decimal::ZERO, 0));
        ac_entry.0 += gross;
        ac_entry.1 += signed_notional;
        ac_entry.2 += 1;

        let ex_key = inst.exchange.to_string();
        *by_ex.entry(ex_key).or_insert(Decimal::ZERO) += gross;

        if inst.asset_class == AssetClass::Option {
            let qty_f = pos.net_qty.to_f64().unwrap_or(0.0);
            let strike_f = inst.strike.and_then(|d| d.to_f64()).unwrap_or(24500.0);
            let spot_f = nifty_spot.unwrap_or(strike_f);
            let mkt_f = price.to_f64().unwrap_or(100.0);
            let is_call = inst.option_type != Some(OptionType::Pe);
            let iv = implied_volatility(mkt_f, spot_f, strike_f, 7.0 / 365.0, 0.065, is_call);
            let g = black_scholes_greeks(spot_f, strike_f, 7.0 / 365.0, 0.065, iv, is_call);
            net_delta += g.delta * qty_f;
            net_gamma += g.gamma * qty_f;
            net_theta += g.theta * qty_f;
            net_vega += g.vega * qty_f;
        }
    }

    let by_asset_class = by_ac
        .into_iter()
        .map(|(asset_class, (gross_notional, net_notional, position_count))| AssetClassExposure {
            asset_class,
            gross_notional,
            net_notional,
            position_count,
        })
        .collect();

    let by_exchange = by_ex
        .into_iter()
        .map(|(exchange, gross_notional)| ExchangeExposure {
            exchange,
            gross_notional,
        })
        .collect();

    PortfolioGreeksExposure {
        net_delta: (net_delta * 100.0).round() / 100.0,
        net_gamma: (net_gamma * 10000.0).round() / 10000.0,
        net_theta: (net_theta * 100.0).round() / 100.0,
        net_vega: (net_vega * 100.0).round() / 100.0,
        total_gross_notional: total_gross,
        by_asset_class,
        by_exchange,
    }
}
