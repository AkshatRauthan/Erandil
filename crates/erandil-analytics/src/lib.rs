pub mod coach_export;
pub mod equity_curve;
pub mod greeks_exposure;
pub mod journal;
pub mod metrics;
pub mod portfolio_backtest;
pub mod risk_free;
pub mod tax_estimator;
pub mod wfa;

pub use equity_curve::{EquityPoint, build_equity_curve};
pub use greeks_exposure::{
    AssetClassExposure, ExchangeExposure, PortfolioGreeksExposure, compute_portfolio_exposure,
};
pub use journal::{ClosedTrade, pair_fifo_trades};
pub use metrics::{PerformanceSummary, compute_performance_summary};

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;
    use erandil_domain::{Fill, LedgerEntry, Side, SymbolId, TradingAccount};
    use rust_decimal_macros::dec;
    use std::collections::HashMap;
    use uuid::Uuid;

    #[test]
    fn pairs_fifo_trades_and_computes_sharpe_sortino_drawdown() {
        let acc_id = Uuid::new_v4();
        let now = Utc::now();
        let mk_fill = |side: Side, qty, price, mins: i64| Fill {
            id: Uuid::new_v4(),
            order_id: Uuid::new_v4(),
            account_id: acc_id,
            symbol_id: SymbolId(1),
            side,
            qty,
            price,
            brokerage: dec!(1),
            exchange_fee: dec!(0),
            taxes: dec!(0),
            executed_at: now + chrono::TimeDelta::minutes(mins),
        };

        let fills = vec![
            mk_fill(Side::Buy, dec!(2), dec!(100), 1),
            mk_fill(Side::Sell, dec!(2), dec!(120), 2), // +40 gross - 2 fee = +38
            mk_fill(Side::Buy, dec!(1), dec!(120), 3),
            mk_fill(Side::Sell, dec!(1), dec!(110), 4), // -10 gross - 2 fee = -12
            mk_fill(Side::Buy, dec!(1), dec!(100), 5),
            mk_fill(Side::Sell, dec!(1), dec!(115), 6), // +15 gross - 2 fee = +13
        ];

        let trades = pair_fifo_trades(&fills);
        assert_eq!(trades.len(), 3);
        assert_eq!(trades[0].net_pnl, dec!(38));
        assert_eq!(trades[1].net_pnl, dec!(-12));
        assert_eq!(trades[2].net_pnl, dec!(13));

        let entries = vec![
            LedgerEntry {
                id: 1,
                account_id: acc_id,
                ref_order_id: None,
                ref_fill_id: None,
                entry_type: "FILL_CREDIT".to_string(),
                amount: dec!(38),
                balance_after: dec!(1038),
                created_at: now + chrono::TimeDelta::minutes(2),
            },
            LedgerEntry {
                id: 2,
                account_id: acc_id,
                ref_order_id: None,
                ref_fill_id: None,
                entry_type: "FILL_DEBIT".to_string(),
                amount: dec!(-12),
                balance_after: dec!(1026),
                created_at: now + chrono::TimeDelta::minutes(4),
            },
        ];
        let curve = build_equity_curve(dec!(1000), &entries);
        assert_eq!(curve.len(), 2);
        assert!(curve[1].drawdown_pct > 0.0);

        let acc = TradingAccount {
            id: acc_id,
            user_id: Uuid::new_v4(),
            mode: "LIVE_PAPER".to_string(),
            currency: "USD".to_string(),
            initial_capital: dec!(1000),
            available_cash: dec!(1039),
            blocked_margin: dec!(0),
            updated_at: now,
        };
        let summary = compute_performance_summary(&acc, &[], &HashMap::new(), &trades, &curve);
        assert_eq!(summary.total_closed_trades, 3);
        assert_eq!(summary.winning_trades, 2);
        assert_eq!(summary.losing_trades, 1);
        assert!((summary.win_rate_pct - 66.67).abs() < 0.02);
        assert!(summary.profit_factor > 4.0);
        assert!(summary.sharpe_ratio > 0.0);
    }
}
