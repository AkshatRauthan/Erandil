use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct RiskFreeContext {
    pub annual_rate_pct: f64,
    pub benchmark_label: &'static str,
    pub excess_return_pct: f64,
    pub cash_opportunity_cost: f64,
}

pub fn annual_risk_free_rate(currency: &str) -> f64 {
    match currency.trim().to_uppercase().as_str() {
        "INR" => 0.0610,          // India 91-day T-Bill (~6.1%)
        "USD" | "USDT" => 0.0445, // US 3-Month T-Bill (~4.45%)
        "GBP" => 0.0450,
        "AED" => 0.0445, // USD-pegged
        "SGD" => 0.0320,
        "EUR" => 0.0250,
        "JPY" => 0.0050,
        _ => 0.0400,
    }
}

pub fn benchmark_label(currency: &str) -> &'static str {
    match currency.trim().to_uppercase().as_str() {
        "INR" => "India 91D T-Bill",
        "USD" | "USDT" => "US 3M T-Bill",
        "GBP" => "UK 3M Gilt",
        "AED" => "USD-Peg 3M T-Bill",
        "SGD" => "MAS 3M T-Bill",
        "EUR" => "EUR 3M ESTR",
        "JPY" => "BoJ Call Rate",
        _ => "Global 3M Cash",
    }
}

pub fn daily_risk_free_rate(currency: &str, is_crypto: bool) -> f64 {
    let periods = if is_crypto { 365.0 } else { 252.0 };
    (1.0 + annual_risk_free_rate(currency)).powf(1.0 / periods) - 1.0
}

pub fn compute_risk_free_context(
    currency: &str,
    initial_capital: f64,
    actual_return_pct: f64,
    holding_days: f64,
) -> RiskFreeContext {
    let rf_annual = annual_risk_free_rate(currency);
    let years = (holding_days.max(1.0)) / 365.0;
    let rf_period_pct = ((1.0 + rf_annual).powf(years) - 1.0) * 100.0;
    let cash_opportunity_cost = initial_capital * (rf_period_pct / 100.0);
    RiskFreeContext {
        annual_rate_pct: rf_annual * 100.0,
        benchmark_label: benchmark_label(currency),
        excess_return_pct: actual_return_pct - rf_period_pct,
        cash_opportunity_cost,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inr_hurdle_higher_than_usd_and_jpy() {
        assert!(annual_risk_free_rate("INR") > annual_risk_free_rate("USD"));
        assert!(annual_risk_free_rate("USD") > annual_risk_free_rate("JPY"));
        let ctx_in = compute_risk_free_context("INR", 1_000_000.0, 5.0, 365.0);
        assert!(ctx_in.excess_return_pct < 0.0); // +5% INR return trails 6.1% T-Bill
        let ctx_jp = compute_risk_free_context("JPY", 1_000_000.0, 5.0, 365.0);
        assert!(ctx_jp.excess_return_pct > 4.0);
    }
}
