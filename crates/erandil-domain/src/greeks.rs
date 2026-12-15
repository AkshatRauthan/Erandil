use serde::{Deserialize, Serialize};
use std::f64::consts::PI;

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct OptionGreeks {
    pub theoretical_price: f64,
    pub iv: f64,
    pub delta: f64,
    pub gamma: f64,
    pub theta: f64,
    pub vega: f64,
}

/// Abramowitz & Stegun error function approximation (max error ~1.5e-7).
fn erf(x: f64) -> f64 {
    let sign = if x < 0.0 { -1.0 } else { 1.0 };
    let x = x.abs();
    let t = 1.0 / (1.0 + 0.3275911 * x);
    let y = 1.0
        - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t
            + 0.254829592)
            * t
            * (-x * x).exp();
    sign * y
}

fn norm_cdf(x: f64) -> f64 {
    0.5 * (1.0 + erf(x / std::f64::consts::SQRT_2))
}

fn norm_pdf(x: f64) -> f64 {
    (-0.5 * x * x).exp() / (2.0 * PI).sqrt()
}

/// Compute Black-Scholes theoretical price and Greeks.
/// `t_years`: time to expiry in years; `r`: risk-free rate (e.g. 0.065 for India); `sigma`: volatility (e.g. 0.15).
pub fn black_scholes_greeks(
    spot: f64,
    strike: f64,
    t_years: f64,
    r: f64,
    sigma: f64,
    is_call: bool,
) -> OptionGreeks {
    let t = t_years.max(1e-5);
    let sig = sigma.max(1e-4);
    let sqrt_t = t.sqrt();

    let d1 = ((spot / strike).ln() + (r + 0.5 * sig * sig) * t) / (sig * sqrt_t);
    let d2 = d1 - sig * sqrt_t;

    let pdf_d1 = norm_pdf(d1);
    let discount = (-r * t).exp();

    let (price, delta, theta) = if is_call {
        let p = spot * norm_cdf(d1) - strike * discount * norm_cdf(d2);
        let d = norm_cdf(d1);
        let th = (-(spot * pdf_d1 * sig) / (2.0 * sqrt_t) - r * strike * discount * norm_cdf(d2))
            / 365.0;
        (p, d, th)
    } else {
        let p = strike * discount * norm_cdf(-d2) - spot * norm_cdf(-d1);
        let d = norm_cdf(d1) - 1.0;
        let th = (-(spot * pdf_d1 * sig) / (2.0 * sqrt_t) + r * strike * discount * norm_cdf(-d2))
            / 365.0;
        (p, d, th)
    };

    let gamma = pdf_d1 / (spot * sig * sqrt_t);
    let vega = (spot * pdf_d1 * sqrt_t) / 100.0; // per 1% IV move

    OptionGreeks {
        theoretical_price: price.max(0.0),
        iv: sig,
        delta,
        gamma,
        theta,
        vega,
    }
}

/// Solve Implied Volatility via bisection + Newton-Raphson fallback from market option price.
pub fn implied_volatility(
    market_price: f64,
    spot: f64,
    strike: f64,
    t_years: f64,
    r: f64,
    is_call: bool,
) -> f64 {
    let intrinsic = if is_call {
        (spot - strike).max(0.0)
    } else {
        (strike - spot).max(0.0)
    };
    if market_price <= intrinsic + 1e-4 {
        return 0.05;
    }

    let mut low = 0.01_f64;
    let mut high = 3.0_f64;
    for _ in 0..40 {
        let mid = 0.5 * (low + high);
        let price = black_scholes_greeks(spot, strike, t_years, r, mid, is_call).theoretical_price;
        if price > market_price {
            high = mid;
        } else {
            low = mid;
        }
    }
    0.5 * (low + high)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn black_scholes_matches_textbook_call() {
        let g = black_scholes_greeks(100.0, 100.0, 1.0, 0.05, 0.20, true);
        assert!((g.theoretical_price - 10.4506).abs() < 0.02);
        assert!((g.delta - 0.6368).abs() < 0.005);
    }

    #[test]
    fn iv_solver_recovers_sigma() {
        let target = black_scholes_greeks(24650.0, 24600.0, 7.0 / 365.0, 0.065, 0.16, true);
        let iv = implied_volatility(
            target.theoretical_price,
            24650.0,
            24600.0,
            7.0 / 365.0,
            0.065,
            true,
        );
        assert!((iv - 0.16).abs() < 0.001);
    }
}
