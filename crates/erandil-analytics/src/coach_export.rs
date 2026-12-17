use chrono::{DateTime, Timelike, Utc};
use rust_decimal::prelude::ToPrimitive;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoachTradeInput {
    pub trade_id: String,
    pub symbol: String,
    pub is_long: bool,
    pub entry_price: Decimal,
    pub exit_price: Decimal,
    pub qty: Decimal,
    pub net_pnl: Decimal,
    pub fees_and_slippage: Decimal,
    pub opened_at: DateTime<Utc>,
    pub closed_at: DateTime<Utc>,
    pub setup_tags: Vec<String>,
    pub emotion_tags: Vec<String>,
    pub execution_rating: Option<i32>,
    pub mfe_pct: Option<f64>,
    pub mae_pct: Option<f64>,
    pub post_exit_15m_favorable_pct: Option<f64>,
    pub slippage_bps: f64,
    pub risk_fraction: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExcursionAudit {
    pub avg_mfe_pct: f64,
    pub avg_mae_pct: f64,
    pub avg_capture_ratio: f64,
    pub premature_exit_count: usize,
    pub premature_exit_left_on_table: Decimal,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KellyEfficiencyAudit {
    pub full_kelly_fraction: f64,
    pub recommended_quarter_kelly: f64,
    pub actual_avg_risk_fraction: f64,
    pub oversized_trade_count: usize,
    pub sizing_drag_pnl: Decimal,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AttributionBucket {
    pub dimension: String,
    pub key: String,
    pub trade_count: usize,
    pub win_rate: f64,
    pub net_pnl: Decimal,
    pub expectancy: Decimal,
    pub avg_slippage_bps: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CostOfMistakes {
    pub low_discipline_pnl: Decimal,
    pub negative_emotion_pnl: Decimal,
    pub counterfactual_net_pnl: Decimal,
    pub actual_sharpe: f64,
    pub counterfactual_sharpe: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoachSnapshot {
    pub user_id: Uuid,
    pub segment: String,
    pub period_start: DateTime<Utc>,
    pub period_end: DateTime<Utc>,
    pub total_trades: usize,
    pub net_pnl: Decimal,
    pub total_fees_and_slippage: Decimal,
    pub expectancy_per_trade: Decimal,
    pub profit_factor: f64,
    pub excursion_audit: ExcursionAudit,
    pub kelly_efficiency: KellyEfficiencyAudit,
    pub attribution_matrix: Vec<AttributionBucket>,
    pub cost_of_mistakes: CostOfMistakes,
}

const NEGATIVE_EMOTIONS: &[&str] = &[
    "FOMO",
    "Revenge",
    "Revenge Trade",
    "Tilt",
    "Boredom",
    "Over-sized",
    "Early Exit",
    "No SL",
    "Moved SL",
];

fn sanitize_f64(v: f64) -> f64 {
    if v.is_finite() { v } else { 0.0 }
}

fn compute_sharpe_from_pnls(pnls: &[f64]) -> f64 {
    if pnls.len() < 2 {
        return 0.0;
    }
    let n = pnls.len() as f64;
    let mean = pnls.iter().sum::<f64>() / n;
    let var = pnls.iter().map(|x| (x - mean) * (x - mean)).sum::<f64>() / (n - 1.0);
    let std = var.sqrt();
    if std <= 1e-12 {
        return if mean > 0.0 { 3.0 } else { 0.0 };
    }
    sanitize_f64((mean / std) * (252.0_f64).sqrt())
}

pub fn is_negative_emotion(tag: &str) -> bool {
    NEGATIVE_EMOTIONS
        .iter()
        .any(|neg| neg.eq_ignore_ascii_case(tag.trim()))
}

pub fn compute_coach_snapshot(
    user_id: Uuid,
    segment: &str,
    period_start: DateTime<Utc>,
    period_end: DateTime<Utc>,
    trades: &[CoachTradeInput],
) -> CoachSnapshot {
    let total_trades = trades.len();
    if total_trades == 0 {
        return CoachSnapshot {
            user_id,
            segment: segment.to_string(),
            period_start,
            period_end,
            total_trades: 0,
            net_pnl: Decimal::ZERO,
            total_fees_and_slippage: Decimal::ZERO,
            expectancy_per_trade: Decimal::ZERO,
            profit_factor: 0.0,
            excursion_audit: ExcursionAudit {
                avg_mfe_pct: 0.0,
                avg_mae_pct: 0.0,
                avg_capture_ratio: 0.0,
                premature_exit_count: 0,
                premature_exit_left_on_table: Decimal::ZERO,
            },
            kelly_efficiency: KellyEfficiencyAudit {
                full_kelly_fraction: 0.0,
                recommended_quarter_kelly: 0.0,
                actual_avg_risk_fraction: 0.0,
                oversized_trade_count: 0,
                sizing_drag_pnl: Decimal::ZERO,
            },
            attribution_matrix: Vec::new(),
            cost_of_mistakes: CostOfMistakes {
                low_discipline_pnl: Decimal::ZERO,
                negative_emotion_pnl: Decimal::ZERO,
                counterfactual_net_pnl: Decimal::ZERO,
                actual_sharpe: 0.0,
                counterfactual_sharpe: 0.0,
            },
        };
    }

    let mut net_pnl = Decimal::ZERO;
    let mut total_fees_and_slippage = Decimal::ZERO;
    let mut gross_wins = Decimal::ZERO;
    let mut gross_losses = Decimal::ZERO;
    let mut win_count = 0usize;
    let mut loss_count = 0usize;

    let mut mfe_sum = 0.0;
    let mut mfe_cnt = 0usize;
    let mut mae_sum = 0.0;
    let mut mae_cnt = 0usize;
    let mut capture_sum = 0.0;
    let mut capture_cnt = 0usize;
    let mut premature_exit_count = 0usize;
    let mut premature_exit_left_on_table = Decimal::ZERO;

    let mut risk_frac_sum = 0.0;
    let mut low_discipline_pnl = Decimal::ZERO;
    let mut negative_emotion_pnl = Decimal::ZERO;
    let mut all_pnls_f64 = Vec::with_capacity(total_trades);
    let mut clean_pnls_f64 = Vec::with_capacity(total_trades);

    // Dimension -> Key -> (count, wins, net_pnl, slippage_sum)
    let mut buckets: HashMap<(String, String), (usize, usize, Decimal, f64)> = HashMap::new();

    for t in trades {
        net_pnl += t.net_pnl;
        total_fees_and_slippage += t.fees_and_slippage;
        risk_frac_sum += sanitize_f64(t.risk_fraction);

        let pnl_f64 = t.net_pnl.to_f64().unwrap_or(0.0);
        all_pnls_f64.push(pnl_f64);

        let is_win = t.net_pnl > Decimal::ZERO;
        if is_win {
            win_count += 1;
            gross_wins += t.net_pnl;
        } else if t.net_pnl < Decimal::ZERO {
            loss_count += 1;
            gross_losses += t.net_pnl.abs();
        }

        if let Some(mfe) = t.mfe_pct {
            mfe_sum += sanitize_f64(mfe);
            mfe_cnt += 1;
            if is_win && mfe > 0.0 && t.entry_price > Decimal::ZERO {
                let realized_pct = ((t.exit_price - t.entry_price).abs() / t.entry_price)
                    .to_f64()
                    .unwrap_or(0.0)
                    * 100.0;
                capture_sum += (realized_pct / mfe).clamp(0.0, 1.0);
                capture_cnt += 1;

                if let Some(post_15m) = t.post_exit_15m_favorable_pct
                    && post_15m > realized_pct * 1.5
                {
                    premature_exit_count += 1;
                    let extra_pct = Decimal::from_f64_retain((post_15m - realized_pct) / 100.0)
                        .unwrap_or(Decimal::ZERO);
                    premature_exit_left_on_table +=
                        (t.entry_price * t.qty.abs() * extra_pct).round_dp(2);
                }
            }
        }
        if let Some(mae) = t.mae_pct {
            mae_sum += sanitize_f64(mae);
            mae_cnt += 1;
        }

        if let Some(rating) = t.execution_rating
            && rating <= 2
        {
            low_discipline_pnl += t.net_pnl;
        }

        let has_neg_emotion = t.emotion_tags.iter().any(|e| is_negative_emotion(e));
        if has_neg_emotion {
            negative_emotion_pnl += t.net_pnl;
        } else {
            clean_pnls_f64.push(pnl_f64);
        }

        // Populate attribution buckets
        let setups: Vec<String> = if t.setup_tags.is_empty() {
            vec!["UNLABELED".to_string()]
        } else {
            t.setup_tags.clone()
        };
        let emotions: Vec<String> = if t.emotion_tags.is_empty() {
            vec!["UNLABELED".to_string()]
        } else {
            t.emotion_tags.clone()
        };

        for s in &setups {
            record_bucket(&mut buckets, "setup", s, is_win, t.net_pnl, t.slippage_bps);
        }
        for e in &emotions {
            record_bucket(&mut buckets, "emotion", e, is_win, t.net_pnl, t.slippage_bps);
        }
        for s in &setups {
            for e in &emotions {
                record_bucket(
                    &mut buckets,
                    "setup_x_emotion",
                    &format!("{s}|{e}"),
                    is_win,
                    t.net_pnl,
                    t.slippage_bps,
                );
            }
        }
        let ist_hour = (t.opened_at.hour() + 5 + u32::from(t.opened_at.minute() >= 30)) % 24;
        record_bucket(
            &mut buckets,
            "hour_ist",
            &format!("{ist_hour:02}:00-{:02}:00", (ist_hour + 1) % 24),
            is_win,
            t.net_pnl,
            t.slippage_bps,
        );
        let rating_key = t
            .execution_rating
            .map(|r| format!("{r}★"))
            .unwrap_or_else(|| "UNRATED".to_string());
        record_bucket(
            &mut buckets,
            "rating",
            &rating_key,
            is_win,
            t.net_pnl,
            t.slippage_bps,
        );
    }

    let expectancy_per_trade = (net_pnl / Decimal::from(total_trades)).round_dp(4);
    let profit_factor = if gross_losses > Decimal::ZERO {
        sanitize_f64((gross_wins / gross_losses).to_f64().unwrap_or(0.0))
    } else if gross_wins > Decimal::ZERO {
        99.99
    } else {
        0.0
    };

    // Kelly Calculation: f* = W - (1 - W) / R
    let win_rate = win_count as f64 / total_trades as f64;
    let avg_win = if win_count > 0 {
        gross_wins.to_f64().unwrap_or(0.0) / win_count as f64
    } else {
        0.0
    };
    let avg_loss = if loss_count > 0 {
        gross_losses.to_f64().unwrap_or(0.0) / loss_count as f64
    } else {
        0.0
    };
    let payoff_r = if avg_loss > 0.0 { avg_win / avg_loss } else { 1.0 };
    let full_kelly = if payoff_r > 0.0 {
        sanitize_f64((win_rate - (1.0 - win_rate) / payoff_r).clamp(0.0, 1.0))
    } else {
        0.0
    };
    let quarter_kelly = sanitize_f64(full_kelly * 0.25);
    let half_kelly = full_kelly * 0.5;
    let mut oversized_trade_count = 0usize;
    let mut sizing_drag_pnl = Decimal::ZERO;
    for t in trades {
        if half_kelly > 0.0 && t.risk_fraction > half_kelly {
            oversized_trade_count += 1;
            if t.net_pnl < Decimal::ZERO {
                sizing_drag_pnl += t.net_pnl;
            }
        }
    }

    let actual_sharpe = compute_sharpe_from_pnls(&all_pnls_f64);
    let counterfactual_sharpe = compute_sharpe_from_pnls(&clean_pnls_f64);
    let counterfactual_net_pnl = if negative_emotion_pnl < Decimal::ZERO {
        net_pnl - negative_emotion_pnl
    } else {
        net_pnl
    };

    let mut attribution_matrix: Vec<AttributionBucket> = buckets
        .into_iter()
        .map(|((dimension, key), (cnt, wins, pnl, slip_sum))| AttributionBucket {
            dimension,
            key,
            trade_count: cnt,
            win_rate: sanitize_f64(wins as f64 / cnt as f64),
            net_pnl: pnl.round_dp(2),
            expectancy: (pnl / Decimal::from(cnt)).round_dp(2),
            avg_slippage_bps: sanitize_f64(slip_sum / cnt as f64),
        })
        .collect();
    attribution_matrix.sort_by(|a, b| b.net_pnl.cmp(&a.net_pnl));

    CoachSnapshot {
        user_id,
        segment: segment.to_string(),
        period_start,
        period_end,
        total_trades,
        net_pnl: net_pnl.round_dp(2),
        total_fees_and_slippage: total_fees_and_slippage.round_dp(2),
        expectancy_per_trade,
        profit_factor,
        excursion_audit: ExcursionAudit {
            avg_mfe_pct: if mfe_cnt > 0 { sanitize_f64(mfe_sum / mfe_cnt as f64) } else { 0.0 },
            avg_mae_pct: if mae_cnt > 0 { sanitize_f64(mae_sum / mae_cnt as f64) } else { 0.0 },
            avg_capture_ratio: if capture_cnt > 0 { sanitize_f64(capture_sum / capture_cnt as f64) } else { 0.0 },
            premature_exit_count,
            premature_exit_left_on_table: premature_exit_left_on_table.round_dp(2),
        },
        kelly_efficiency: KellyEfficiencyAudit {
            full_kelly_fraction: full_kelly,
            recommended_quarter_kelly: quarter_kelly,
            actual_avg_risk_fraction: sanitize_f64(risk_frac_sum / total_trades as f64),
            oversized_trade_count,
            sizing_drag_pnl: sizing_drag_pnl.round_dp(2),
        },
        attribution_matrix,
        cost_of_mistakes: CostOfMistakes {
            low_discipline_pnl: low_discipline_pnl.round_dp(2),
            negative_emotion_pnl: negative_emotion_pnl.round_dp(2),
            counterfactual_net_pnl: counterfactual_net_pnl.round_dp(2),
            actual_sharpe,
            counterfactual_sharpe,
        },
    }
}

fn record_bucket(
    map: &mut HashMap<(String, String), (usize, usize, Decimal, f64)>,
    dimension: &str,
    key: &str,
    is_win: bool,
    pnl: Decimal,
    slippage_bps: f64,
) {
    let entry = map
        .entry((dimension.to_string(), key.to_string()))
        .or_insert((0, 0, Decimal::ZERO, 0.0));
    entry.0 += 1;
    if is_win {
        entry.1 += 1;
    }
    entry.2 += pnl;
    entry.3 += sanitize_f64(slippage_bps);
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeDelta;
    use rust_decimal_macros::dec;

    fn mk_trade(
        pnl: Decimal,
        entry: Decimal,
        exit: Decimal,
        emotion: Option<&str>,
        mfe: Option<f64>,
    ) -> CoachTradeInput {
        let now = Utc::now();
        CoachTradeInput {
            trade_id: Uuid::new_v4().to_string(),
            symbol: "NIFTY_FUT".to_string(),
            is_long: true,
            entry_price: entry,
            exit_price: exit,
            qty: dec!(50),
            net_pnl: pnl,
            fees_and_slippage: dec!(40),
            opened_at: now - TimeDelta::minutes(15),
            closed_at: now,
            setup_tags: vec!["ORB".to_string()],
            emotion_tags: emotion.map(|e| vec![e.to_string()]).unwrap_or_default(),
            execution_rating: Some(if emotion.is_some() { 2 } else { 5 }),
            mfe_pct: mfe,
            mae_pct: Some(0.4),
            post_exit_15m_favorable_pct: None,
            slippage_bps: 1.5,
            risk_fraction: 0.01,
        }
    }

    #[test]
    fn test_coach_snapshot_cost_of_mistakes() {
        let now = Utc::now();
        let mut trades = Vec::new();
        for i in 0..7 {
            trades.push(mk_trade(dec!(3000) + Decimal::from(i * 100), dec!(100), dec!(106), None, Some(8.0)));
        }
        for _ in 0..3 {
            trades.push(mk_trade(dec!(-5000), dec!(100), dec!(90), Some("Revenge"), Some(1.0)));
        }

        let snap = compute_coach_snapshot(Uuid::new_v4(), "FNO_IN", now - TimeDelta::days(7), now, &trades);
        assert_eq!(snap.cost_of_mistakes.negative_emotion_pnl, dec!(-15000));
        assert!(snap.cost_of_mistakes.counterfactual_sharpe > snap.cost_of_mistakes.actual_sharpe);
    }

    #[test]
    fn test_mfe_mae_capture_ratio() {
        let now = Utc::now();
        let trades = vec![mk_trade(dec!(250), dec!(100), dec!(105), None, Some(10.0))];
        let snap = compute_coach_snapshot(Uuid::new_v4(), "EQUITY_IN", now - TimeDelta::days(1), now, &trades);
        assert!((snap.excursion_audit.avg_mfe_pct - 10.0).abs() < 1e-6);
        assert!((snap.excursion_audit.avg_capture_ratio - 0.50).abs() < 1e-6);
    }

    #[test]
    fn test_zero_trades_no_nan() {
        let now = Utc::now();
        let snap = compute_coach_snapshot(Uuid::new_v4(), "CRYPTO", now - TimeDelta::days(1), now, &[]);
        let json = serde_json::to_string(&snap).expect("CoachSnapshot must serialize cleanly");
        assert!(!json.contains("NaN"));
        assert!(!json.contains("null") || json.contains("\"total_trades\":0"));
    }
}
