use chrono::{DateTime, Duration, Utc};
use rust_decimal::Decimal;
use rust_decimal_macros::dec;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TiltSignalKind {
    RevengeSizingSpike,
    OvertradingVelocity,
    PostLossChasing,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TiltAlertEvent {
    pub alert_id: Uuid,
    pub user_id: Uuid,
    pub segment: String,
    pub kind: TiltSignalKind,
    pub severity: String,
    pub headline: String,
    pub historical_evidence: String,
    pub suggested_cooldown_mins: u32,
    pub triggered_at: DateTime<Utc>,
}

pub struct TiltEvaluatorState {
    pub user_id: Uuid,
    pub segment: String,
    /// `(closed_or_opened_at, qty, realized_pnl)`
    pub recent_fills: Vec<(DateTime<Utc>, Decimal, Decimal)>,
    pub median_qty_20: Decimal,
    pub historical_tilt_pnl: Decimal,
}

pub fn evaluate_tilt_signals(
    state: &TiltEvaluatorState,
    incoming_qty: Decimal,
    now: DateTime<Utc>,
) -> Option<TiltAlertEvent> {
    let cutoff_120s = now - Duration::seconds(120);
    let cutoff_5m = now - Duration::minutes(5);
    let cutoff_60s = now - Duration::seconds(60);

    let recent_loss_within_120s = state
        .recent_fills
        .iter()
        .any(|(ts, _, pnl)| *ts >= cutoff_120s && *pnl < Decimal::ZERO);

    let evidence = if state.historical_tilt_pnl < Decimal::ZERO {
        format!(
            "Your journal shows {} net PnL on Revenge/Tilt-tagged trades.",
            state.historical_tilt_pnl.round_dp(2)
        )
    } else {
        "Protect your edge: sizing up or rapid-firing after losses degrades Sharpe.".to_string()
    };

    // 1. Revenge Sizing Spike: >= 1.8x median_qty_20 within 120s of a losing trade
    if recent_loss_within_120s
        && state.median_qty_20 > Decimal::ZERO
        && incoming_qty >= (state.median_qty_20 * dec!(1.8))
    {
        let ratio = (incoming_qty / state.median_qty_20).round_dp(1);
        return Some(TiltAlertEvent {
            alert_id: Uuid::new_v4(),
            user_id: state.user_id,
            segment: state.segment.clone(),
            kind: TiltSignalKind::RevengeSizingSpike,
            severity: "HIGH".to_string(),
            headline: format!("Revenge Sizing Spike Detected ({ratio}x Normal Size)"),
            historical_evidence: evidence,
            suggested_cooldown_mins: 15,
            triggered_at: now,
        });
    }

    // 2. Post-Loss Chasing: >= 2 consecutive recent losses and new order within 60s
    let mut consecutive_losses = 0usize;
    let mut latest_loss_ts: Option<DateTime<Utc>> = None;
    for (ts, _, pnl) in state.recent_fills.iter().rev() {
        if *pnl < Decimal::ZERO {
            consecutive_losses += 1;
            if latest_loss_ts.is_none() {
                latest_loss_ts = Some(*ts);
            }
        } else {
            break;
        }
    }
    if consecutive_losses >= 2
        && let Some(ts) = latest_loss_ts
        && ts >= cutoff_60s
    {
        return Some(TiltAlertEvent {
            alert_id: Uuid::new_v4(),
            user_id: state.user_id,
            segment: state.segment.clone(),
            kind: TiltSignalKind::PostLossChasing,
            severity: "HIGH".to_string(),
            headline: format!("Post-Loss Chasing Alert ({consecutive_losses} consecutive losses)"),
            historical_evidence: evidence,
            suggested_cooldown_mins: 15,
            triggered_at: now,
        });
    }

    // 3. Overtrading Velocity: >= 4 trades within 5 minutes
    let trades_5m = state
        .recent_fills
        .iter()
        .filter(|(ts, _, _)| *ts >= cutoff_5m)
        .count();
    if trades_5m >= 4 {
        return Some(TiltAlertEvent {
            alert_id: Uuid::new_v4(),
            user_id: state.user_id,
            segment: state.segment.clone(),
            kind: TiltSignalKind::OvertradingVelocity,
            severity: "WARN".to_string(),
            headline: format!("Overtrading Velocity ({trades_5m} trades in 5m)"),
            historical_evidence: evidence,
            suggested_cooldown_mins: 15,
            triggered_at: now,
        });
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_revenge_sizing_spike_triggers_alert() {
        let now = Utc::now();
        let state = TiltEvaluatorState {
            user_id: Uuid::new_v4(),
            segment: "FNO_IN".to_string(),
            recent_fills: vec![
                (now - Duration::seconds(90), dec!(50), dec!(-1200)),
                (now - Duration::seconds(30), dec!(50), dec!(-1500)),
            ],
            median_qty_20: dec!(50),
            historical_tilt_pnl: dec!(-42300),
        };

        let alert = evaluate_tilt_signals(&state, dec!(100), now)
            .expect("2x size after consecutive losses must trigger RevengeSizingSpike");
        assert_eq!(alert.kind, TiltSignalKind::RevengeSizingSpike);
        assert!(alert.historical_evidence.contains("-42300"));
        assert_eq!(alert.suggested_cooldown_mins, 15);
    }
}
