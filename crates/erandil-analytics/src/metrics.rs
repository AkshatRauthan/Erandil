use crate::equity_curve::EquityPoint;
use crate::journal::ClosedTrade;
use erandil_domain::{MarketTick, Position, TradingAccount};
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde::Serialize;
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize)]
pub struct PerformanceSummary {
    pub account_id: uuid::Uuid,
    pub currency: String,
    pub initial_capital: Decimal,
    pub available_cash: Decimal,
    pub blocked_margin: Decimal,
    pub realized_pnl: Decimal,
    pub unrealized_pnl: Decimal,
    pub total_fees: Decimal,
    pub net_pnl: Decimal,
    pub current_equity: Decimal,
    pub roi_pct: f64,
    pub total_closed_trades: usize,
    pub winning_trades: usize,
    pub losing_trades: usize,
    pub win_rate_pct: f64,
    pub profit_factor: f64,
    pub avg_win: f64,
    pub avg_loss: f64,
    pub expectancy: f64,
    pub max_drawdown_pct: f64,
    pub sharpe_ratio: f64,
    pub sortino_ratio: f64,
    pub calmar_ratio: f64,
}

pub fn compute_performance_summary(
    account: &TradingAccount,
    positions: &[Position],
    quotes: &HashMap<u32, MarketTick>,
    closed_trades: &[ClosedTrade],
    equity_curve: &[EquityPoint],
) -> PerformanceSummary {
    let mut realized_pnl = Decimal::ZERO;
    let mut unrealized_pnl = Decimal::ZERO;

    for pos in positions {
        realized_pnl += pos.realized_pnl;
        if pos.net_qty != Decimal::ZERO
            && let Some(q) = quotes.get(&pos.symbol_id.0)
        {
            unrealized_pnl += ((q.ltp - pos.avg_entry_price) * pos.net_qty).round_dp(8);
        }
    }

    let total_fees: Decimal = closed_trades.iter().map(|t| t.fees).sum();
    let net_pnl = realized_pnl + unrealized_pnl - total_fees;
    let current_equity = account.initial_capital + net_pnl;

    let init_f = account.initial_capital.to_f64().unwrap_or(1.0).max(1e-8);
    let roi_pct = (net_pnl.to_f64().unwrap_or(0.0) / init_f) * 100.0;

    let total_closed = closed_trades.len();
    let mut winning = 0usize;
    let mut losing = 0usize;
    let mut gross_win = 0.0_f64;
    let mut gross_loss = 0.0_f64;
    let mut returns = Vec::with_capacity(total_closed);

    for t in closed_trades {
        let pnl = t.net_pnl.to_f64().unwrap_or(0.0);
        if pnl > 0.0 {
            winning += 1;
            gross_win += pnl;
        } else if pnl < 0.0 {
            losing += 1;
            gross_loss += pnl.abs();
        }
        returns.push(t.return_pct / 100.0);
    }

    let win_rate_pct = if total_closed > 0 {
        (winning as f64 / total_closed as f64) * 100.0
    } else {
        0.0
    };
    let profit_factor = if gross_loss > 0.0 {
        gross_win / gross_loss
    } else if gross_win > 0.0 {
        99.99
    } else {
        0.0
    };
    let avg_win = if winning > 0 {
        gross_win / winning as f64
    } else {
        0.0
    };
    let avg_loss = if losing > 0 {
        gross_loss / losing as f64
    } else {
        0.0
    };
    let expectancy = if total_closed > 0 {
        (gross_win - gross_loss) / total_closed as f64
    } else {
        0.0
    };

    let max_drawdown_pct = equity_curve
        .iter()
        .map(|p| p.drawdown_pct)
        .fold(0.0_f64, f64::max);

    let (sharpe_ratio, sortino_ratio) = compute_risk_ratios(&returns);
    let calmar_ratio = if max_drawdown_pct > 0.0 {
        roi_pct / max_drawdown_pct
    } else {
        0.0
    };

    PerformanceSummary {
        account_id: account.id,
        currency: account.currency.clone(),
        initial_capital: account.initial_capital,
        available_cash: account.available_cash,
        blocked_margin: account.blocked_margin,
        realized_pnl,
        unrealized_pnl,
        total_fees,
        net_pnl,
        current_equity,
        roi_pct: round2(roi_pct),
        total_closed_trades: total_closed,
        winning_trades: winning,
        losing_trades: losing,
        win_rate_pct: round2(win_rate_pct),
        profit_factor: round2(profit_factor),
        avg_win: round2(avg_win),
        avg_loss: round2(avg_loss),
        expectancy: round2(expectancy),
        max_drawdown_pct: round2(max_drawdown_pct),
        sharpe_ratio: round2(sharpe_ratio),
        sortino_ratio: round2(sortino_ratio),
        calmar_ratio: round2(calmar_ratio),
    }
}

fn compute_risk_ratios(returns: &[f64]) -> (f64, f64) {
    if returns.len() < 2 {
        return (0.0, 0.0);
    }
    let n = returns.len() as f64;
    let mean = returns.iter().sum::<f64>() / n;
    let var = returns.iter().map(|r| (r - mean).powi(2)).sum::<f64>() / (n - 1.0);
    let std_dev = var.sqrt();
    let ann = 252.0_f64.sqrt();

    let sharpe = if std_dev > 1e-12 {
        (mean / std_dev) * ann
    } else {
        0.0
    };

    let downside_var = returns
        .iter()
        .filter(|&&r| r < 0.0)
        .map(|r| r.powi(2))
        .sum::<f64>()
        / n;
    let downside_dev = downside_var.sqrt();
    let sortino = if downside_dev > 1e-12 {
        (mean / downside_dev) * ann
    } else {
        0.0
    };

    (sharpe, sortino)
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}
