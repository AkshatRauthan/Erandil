use chrono::NaiveDate;
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PropStatus {
    Active,
    Passed,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PropChallengeState {
    pub starting_capital: Decimal,
    pub day_start_equity: Decimal,
    pub max_daily_loss_pct: Decimal,     // e.g., 0.05
    pub max_total_drawdown_pct: Decimal, // e.g., 0.10
    pub profit_target_pct: Decimal,      // e.g., 0.08
    pub min_trading_days: i32,
    pub trading_days_completed: i32,
    pub last_trade_date: Option<NaiveDate>,
    pub status: PropStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PropEvaluationOutcome {
    pub new_status: PropStatus,
    pub failure_reason: Option<String>,
    pub daily_loss_used_pct: f64,
    pub total_dd_used_pct: f64,
    pub profit_progress_pct: f64,
    pub trading_days_completed: i32,
}

/// Deterministic Prop-Firm Challenge evaluator:
/// 1. Failure checks (Daily Loss >= 5%, Total Drawdown >= 10%) take priority.
/// 2. Pass check: Profit >= 8% AND trading_days_completed >= min_trading_days.
pub fn evaluate_prop_challenge(
    challenge: &PropChallengeState,
    current_equity: Decimal,
    today: NaiveDate,
    traded_today: bool,
) -> PropEvaluationOutcome {
    let mut days = challenge.trading_days_completed;
    if traded_today && challenge.last_trade_date != Some(today) {
        days += 1;
    }

    let daily_loss_frac = if challenge.day_start_equity > Decimal::ZERO {
        ((challenge.day_start_equity - current_equity) / challenge.day_start_equity)
            .max(Decimal::ZERO)
    } else {
        Decimal::ZERO
    };
    let total_dd_frac = if challenge.starting_capital > Decimal::ZERO {
        ((challenge.starting_capital - current_equity) / challenge.starting_capital)
            .max(Decimal::ZERO)
    } else {
        Decimal::ZERO
    };
    let profit_frac = if challenge.starting_capital > Decimal::ZERO {
        ((current_equity - challenge.starting_capital) / challenge.starting_capital)
            .max(Decimal::ZERO)
    } else {
        Decimal::ZERO
    };

    let daily_loss_used_pct = daily_loss_frac.to_f64().unwrap_or(0.0);
    let total_dd_used_pct = total_dd_frac.to_f64().unwrap_or(0.0);
    let profit_progress_pct = profit_frac.to_f64().unwrap_or(0.0);

    if challenge.status != PropStatus::Active {
        return PropEvaluationOutcome {
            new_status: challenge.status,
            failure_reason: None,
            daily_loss_used_pct,
            total_dd_used_pct,
            profit_progress_pct,
            trading_days_completed: days,
        };
    }

    if daily_loss_frac >= challenge.max_daily_loss_pct {
        return PropEvaluationOutcome {
            new_status: PropStatus::Failed,
            failure_reason: Some("DAILY_LOSS_BREACH".to_string()),
            daily_loss_used_pct,
            total_dd_used_pct,
            profit_progress_pct,
            trading_days_completed: days,
        };
    }

    if total_dd_frac >= challenge.max_total_drawdown_pct {
        return PropEvaluationOutcome {
            new_status: PropStatus::Failed,
            failure_reason: Some("MAX_DRAWDOWN_BREACH".to_string()),
            daily_loss_used_pct,
            total_dd_used_pct,
            profit_progress_pct,
            trading_days_completed: days,
        };
    }

    if profit_frac >= challenge.profit_target_pct && days >= challenge.min_trading_days {
        return PropEvaluationOutcome {
            new_status: PropStatus::Passed,
            failure_reason: None,
            daily_loss_used_pct,
            total_dd_used_pct,
            profit_progress_pct,
            trading_days_completed: days,
        };
    }

    PropEvaluationOutcome {
        new_status: PropStatus::Active,
        failure_reason: None,
        daily_loss_used_pct,
        total_dd_used_pct,
        profit_progress_pct,
        trading_days_completed: days,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rust_decimal_macros::dec;

    fn mk_challenge(days: i32) -> PropChallengeState {
        PropChallengeState {
            starting_capital: dec!(100_000),
            day_start_equity: dec!(100_000),
            max_daily_loss_pct: dec!(0.05),
            max_total_drawdown_pct: dec!(0.10),
            profit_target_pct: dec!(0.08),
            min_trading_days: 5,
            trading_days_completed: days,
            last_trade_date: None,
            status: PropStatus::Active,
        }
    }

    #[test]
    fn test_prop_fails_on_5pct_daily_loss() {
        let ch = mk_challenge(1);
        let d = NaiveDate::from_ymd_opt(2026, 12, 17).unwrap();
        let out = evaluate_prop_challenge(&ch, dec!(94_999), d, true);
        assert_eq!(out.new_status, PropStatus::Failed);
        assert_eq!(out.failure_reason.as_deref(), Some("DAILY_LOSS_BREACH"));
    }

    #[test]
    fn test_prop_requires_min_5_trading_days() {
        let d = NaiveDate::from_ymd_opt(2026, 12, 17).unwrap();
        // +10% profit on Day 3 (2 completed + 1 today = 3 < 5) -> still ACTIVE
        let ch_day3 = mk_challenge(2);
        let out3 = evaluate_prop_challenge(&ch_day3, dec!(110_000), d, true);
        assert_eq!(out3.new_status, PropStatus::Active);
        assert_eq!(out3.trading_days_completed, 3);

        // +8.2% profit on Day 5 (4 completed + 1 today = 5 >= 5) -> PASSED
        let ch_day5 = mk_challenge(4);
        let out5 = evaluate_prop_challenge(&ch_day5, dec!(108_200), d, true);
        assert_eq!(out5.new_status, PropStatus::Passed);
        assert_eq!(out5.trading_days_completed, 5);
    }
}
