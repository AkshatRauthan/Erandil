use crate::wfa::BarPoint;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortfolioStrategyLeg {
    pub leg_id: String,
    pub strategy_name: String,
    pub symbol: String,
    pub weight_pct: f64,
    #[serde(default)]
    pub params: BTreeMap<String, f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortfolioBacktestRequest {
    pub segment: String,
    pub initial_capital: f64,
    pub max_portfolio_drawdown_pct: f64,
    pub legs: Vec<PortfolioStrategyLeg>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RmsHaltEvent {
    pub timestamp: DateTime<Utc>,
    pub drawdown_pct: f64,
    pub equity_at_halt: f64,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortfolioBacktestResult {
    pub combined_equity_curve: Vec<(DateTime<Utc>, f64)>,
    pub capital_utilization_pct: Vec<(DateTime<Utc>, f64)>,
    pub per_leg_equity: BTreeMap<String, Vec<(DateTime<Utc>, f64)>>,
    pub leg_ids: Vec<String>,
    pub correlation_matrix: Vec<Vec<f64>>,
    pub portfolio_sharpe: f64,
    pub portfolio_max_drawdown_pct: f64,
    pub portfolio_var_95_pct: f64,
    pub portfolio_cvar_95_pct: f64,
    pub diversification_ratio: f64,
    pub rms_halt_event: Option<RmsHaltEvent>,
}

fn sanitize(v: f64) -> f64 {
    if v.is_finite() { v } else { 0.0 }
}

fn pearson_corr(a: &[f64], b: &[f64]) -> f64 {
    let n = a.len().min(b.len());
    if n < 2 {
        return 0.0;
    }
    let ma = a[..n].iter().sum::<f64>() / n as f64;
    let mb = b[..n].iter().sum::<f64>() / n as f64;
    let mut cov = 0.0;
    let mut va = 0.0;
    let mut vb = 0.0;
    for i in 0..n {
        let da = a[i] - ma;
        let db = b[i] - mb;
        cov += da * db;
        va += da * da;
        vb += db * db;
    }
    let denom = (va * vb).sqrt();
    if denom <= 1e-12 {
        return 0.0;
    }
    sanitize((cov / denom).clamp(-1.0, 1.0))
}

fn std_dev(xs: &[f64]) -> f64 {
    if xs.len() < 2 {
        return 0.0;
    }
    let mean = xs.iter().sum::<f64>() / xs.len() as f64;
    let var = xs.iter().map(|x| (x - mean) * (x - mean)).sum::<f64>() / (xs.len() - 1) as f64;
    var.sqrt()
}

fn var_cvar_95(returns: &[f64]) -> (f64, f64) {
    if returns.is_empty() {
        return (0.0, 0.0);
    }
    let mut sorted = returns.to_vec();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let idx = ((sorted.len() as f64) * 0.05).floor() as usize;
    let var_val = -sorted[idx.min(sorted.len() - 1)] * 100.0;
    let tail_cnt = (idx + 1).min(sorted.len());
    let cvar_val = -(sorted[..tail_cnt].iter().sum::<f64>() / tail_cnt as f64) * 100.0;
    (sanitize(var_val.max(0.0)), sanitize(cvar_val.max(0.0)))
}

/// Simulates a multi-asset portfolio basket from aligned leg bar series, enforcing
/// shared capital weights and a hard `erandil-rms` portfolio drawdown circuit breaker.
pub fn run_portfolio_backtest(
    req: &PortfolioBacktestRequest,
    leg_bars: &BTreeMap<String, Vec<BarPoint>>,
) -> Result<PortfolioBacktestResult, String> {
    if req.legs.is_empty() {
        return Err("portfolio requires at least one strategy leg".to_string());
    }
    let total_weight: f64 = req.legs.iter().map(|l| l.weight_pct.max(0.0)).sum();
    let max_weight = if matches!(req.segment.as_str(), "FNO_IN" | "CRYPTO") {
        3.0
    } else {
        1.0 + 1e-6
    };
    if total_weight > max_weight {
        return Err(format!(
            "WEIGHT_SUM_EXCEEDED: total weight {:.1}% exceeds limit {:.1}% for {}",
            total_weight * 100.0,
            max_weight * 100.0,
            req.segment
        ));
    }

    // Build sorted union timeline
    let mut timeline_set = BTreeSet::new();
    for leg in &req.legs {
        if let Some(bars) = leg_bars.get(&leg.leg_id) {
            for b in bars {
                timeline_set.insert(b.time);
            }
        }
    }
    let timeline: Vec<DateTime<Utc>> = timeline_set.into_iter().collect();
    if timeline.is_empty() {
        return Err("no market bars provided for any leg".to_string());
    }

    // Pre-index each leg's price series with forward-fill on missing bars
    let mut leg_price_maps: Vec<BTreeMap<DateTime<Utc>, f64>> = Vec::with_capacity(req.legs.len());
    for leg in &req.legs {
        let mut m = BTreeMap::new();
        if let Some(bars) = leg_bars.get(&leg.leg_id) {
            for b in bars {
                m.insert(b.time, b.close);
            }
        }
        leg_price_maps.push(m);
    }

    let n_legs = req.legs.len();
    let mut leg_equity: Vec<f64> = req
        .legs
        .iter()
        .map(|l| req.initial_capital * l.weight_pct.max(0.0))
        .collect();
    let mut prev_prices: Vec<Option<f64>> = vec![None; n_legs];
    let mut per_leg_equity: BTreeMap<String, Vec<(DateTime<Utc>, f64)>> = BTreeMap::new();
    let mut per_leg_returns: Vec<Vec<f64>> = vec![Vec::with_capacity(timeline.len()); n_legs];
    for leg in &req.legs {
        per_leg_equity.insert(leg.leg_id.clone(), Vec::with_capacity(timeline.len()));
    }

    let unallocated_cash = (req.initial_capital * (1.0 - total_weight)).max(0.0);
    let mut combined_equity_curve = Vec::with_capacity(timeline.len());
    let mut capital_utilization_pct = Vec::with_capacity(timeline.len());
    let mut portfolio_returns = Vec::with_capacity(timeline.len());

    let mut peak_eq = req.initial_capital;
    let mut max_dd_pct = 0.0;
    let mut prev_total_eq = req.initial_capital;
    let mut rms_halt_event: Option<RmsHaltEvent> = None;

    for &ts in &timeline {
        let halted = rms_halt_event.is_some();
        let mut active_notional = 0.0;

        for idx in 0..n_legs {
            let cur_px = leg_price_maps[idx].get(&ts).copied().or(prev_prices[idx]);
            if !halted
                && let (Some(p0), Some(p1)) = (prev_prices[idx], cur_px)
                && p0 > 0.0
            {
                let direction = req.legs[idx].params.get("direction").copied().unwrap_or(1.0);
                let ret = ((p1 - p0) / p0) * direction;
                let prev_leg_eq = leg_equity[idx];
                leg_equity[idx] = (prev_leg_eq * (1.0 + ret)).max(0.0);
                per_leg_returns[idx].push(ret);
            } else {
                per_leg_returns[idx].push(0.0);
            }
            if cur_px.is_some() {
                prev_prices[idx] = cur_px;
            }
            if !halted {
                active_notional += leg_equity[idx];
            }
            per_leg_equity
                .get_mut(&req.legs[idx].leg_id)
                .unwrap()
                .push((ts, sanitize(leg_equity[idx])));
        }

        let total_eq = unallocated_cash + leg_equity.iter().sum::<f64>();
        if total_eq > peak_eq {
            peak_eq = total_eq;
        }
        let dd_pct = if peak_eq > 0.0 {
            ((peak_eq - total_eq) / peak_eq) * 100.0
        } else {
            0.0
        };
        if dd_pct > max_dd_pct {
            max_dd_pct = dd_pct;
        }

        if rms_halt_event.is_none()
            && req.max_portfolio_drawdown_pct > 0.0
            && (dd_pct / 100.0) >= req.max_portfolio_drawdown_pct
        {
            rms_halt_event = Some(RmsHaltEvent {
                timestamp: ts,
                drawdown_pct: sanitize(dd_pct),
                equity_at_halt: sanitize(total_eq),
                reason: "PORTFOLIO_MAX_DRAWDOWN_BREACHED".to_string(),
            });
        }

        if prev_total_eq > 0.0 {
            portfolio_returns.push((total_eq - prev_total_eq) / prev_total_eq);
        }
        prev_total_eq = total_eq;
        combined_equity_curve.push((ts, sanitize(total_eq)));
        let util = if total_eq > 0.0 {
            (active_notional / total_eq) * 100.0
        } else {
            0.0
        };
        capital_utilization_pct.push((ts, sanitize(util)));
    }

    // N x N Pearson correlation matrix
    let mut correlation_matrix = vec![vec![0.0; n_legs]; n_legs];
    for i in 0..n_legs {
        for j in 0..n_legs {
            correlation_matrix[i][j] = if i == j {
                1.0
            } else {
                pearson_corr(&per_leg_returns[i], &per_leg_returns[j])
            };
        }
    }

    let port_std = std_dev(&portfolio_returns);
    let port_mean = if portfolio_returns.is_empty() {
        0.0
    } else {
        portfolio_returns.iter().sum::<f64>() / portfolio_returns.len() as f64
    };
    let portfolio_sharpe = if port_std > 1e-12 {
        sanitize((port_mean / port_std) * (252.0_f64).sqrt())
    } else {
        0.0
    };
    let (portfolio_var_95_pct, portfolio_cvar_95_pct) = var_cvar_95(&portfolio_returns);

    let weighted_leg_vol: f64 = (0..n_legs)
        .map(|i| req.legs[i].weight_pct.max(0.0) * std_dev(&per_leg_returns[i]))
        .sum();
    let diversification_ratio = if port_std > 1e-12 {
        sanitize(weighted_leg_vol / port_std)
    } else {
        1.0
    };

    Ok(PortfolioBacktestResult {
        combined_equity_curve,
        capital_utilization_pct,
        per_leg_equity,
        leg_ids: req.legs.iter().map(|l| l.leg_id.clone()).collect(),
        correlation_matrix,
        portfolio_sharpe,
        portfolio_max_drawdown_pct: sanitize(max_dd_pct),
        portfolio_var_95_pct,
        portfolio_cvar_95_pct,
        diversification_ratio,
        rms_halt_event,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeDelta;

    #[test]
    fn test_portfolio_rms_drawdown_halts_all_legs() {
        let t0 = Utc::now();
        let bars: Vec<BarPoint> = (0..10)
            .map(|i| BarPoint {
                time: t0 + TimeDelta::days(i),
                close: 100.0 - (i as f64 * 4.0), // steady drawdown
            })
            .collect();
        let mut map = BTreeMap::new();
        map.insert("leg-1".to_string(), bars);

        let req = PortfolioBacktestRequest {
            segment: "EQUITY_IN".to_string(),
            initial_capital: 100_000.0,
            max_portfolio_drawdown_pct: 0.05,
            legs: vec![PortfolioStrategyLeg {
                leg_id: "leg-1".into(),
                strategy_name: "LosingLeg".into(),
                symbol: "INFY".into(),
                weight_pct: 1.0,
                params: BTreeMap::new(),
            }],
        };

        let res = run_portfolio_backtest(&req, &map).unwrap();
        let halt = res.rms_halt_event.expect("must trigger RMS halt");
        let halt_idx = res
            .combined_equity_curve
            .iter()
            .position(|(ts, _)| *ts == halt.timestamp)
            .unwrap();
        let eq_at_halt = res.combined_equity_curve[halt_idx].1;
        for &(_, eq) in &res.combined_equity_curve[halt_idx + 1..] {
            assert!((eq - eq_at_halt).abs() < 1e-6, "equity must stay flat after RMS halt");
        }
    }

    #[test]
    fn test_correlation_matrix_symmetry_and_bounds() {
        let t0 = Utc::now();
        let bars: Vec<BarPoint> = (0..20)
            .map(|i| BarPoint {
                time: t0 + TimeDelta::days(i),
                close: 100.0 + ((i % 3) as f64 - 1.0) * 5.0 + i as f64,
            })
            .collect();
        let mut map = BTreeMap::new();
        map.insert("a".to_string(), bars.clone());
        map.insert("b".to_string(), bars.clone());
        map.insert("c".to_string(), bars);

        let mut inv_params = BTreeMap::new();
        inv_params.insert("direction".to_string(), -1.0);

        let req = PortfolioBacktestRequest {
            segment: "EQUITY_IN".to_string(),
            initial_capital: 100_000.0,
            max_portfolio_drawdown_pct: 0.50,
            legs: vec![
                PortfolioStrategyLeg { leg_id: "a".into(), strategy_name: "A".into(), symbol: "S1".into(), weight_pct: 0.3, params: BTreeMap::new() },
                PortfolioStrategyLeg { leg_id: "b".into(), strategy_name: "B".into(), symbol: "S2".into(), weight_pct: 0.3, params: BTreeMap::new() },
                PortfolioStrategyLeg { leg_id: "c".into(), strategy_name: "C".into(), symbol: "S3".into(), weight_pct: 0.3, params: inv_params },
            ],
        };

        let res = run_portfolio_backtest(&req, &map).unwrap();
        assert!((res.correlation_matrix[0][0] - 1.0).abs() < 1e-6);
        assert!((res.correlation_matrix[0][1] - 1.0).abs() < 1e-6);
        assert!((res.correlation_matrix[0][2] + 1.0).abs() < 1e-6);
        assert!((res.correlation_matrix[0][2] - res.correlation_matrix[2][0]).abs() < 1e-6);
    }

    #[test]
    fn test_diversification_ratio_gt_one() {
        let t0 = Utc::now();
        let bars1: Vec<BarPoint> = (0..30)
            .map(|i| BarPoint {
                time: t0 + TimeDelta::days(i),
                close: 100.0 + (i as f64 * 0.7).sin() * 5.0 + i as f64 * 0.5,
            })
            .collect();
        let bars2: Vec<BarPoint> = (0..30)
            .map(|i| BarPoint {
                time: t0 + TimeDelta::days(i),
                close: 100.0 + (i as f64 * 0.7 + 1.57).sin() * 5.0 + i as f64 * 0.5,
            })
            .collect();
        let mut map = BTreeMap::new();
        map.insert("l1".to_string(), bars1);
        map.insert("l2".to_string(), bars2);

        let req = PortfolioBacktestRequest {
            segment: "EQUITY_IN".to_string(),
            initial_capital: 100_000.0,
            max_portfolio_drawdown_pct: 0.50,
            legs: vec![
                PortfolioStrategyLeg { leg_id: "l1".into(), strategy_name: "L1".into(), symbol: "A".into(), weight_pct: 0.5, params: BTreeMap::new() },
                PortfolioStrategyLeg { leg_id: "l2".into(), strategy_name: "L2".into(), symbol: "B".into(), weight_pct: 0.5, params: BTreeMap::new() },
            ],
        };

        let res = run_portfolio_backtest(&req, &map).unwrap();
        assert!(res.diversification_ratio > 1.0);
    }
}
