use chrono::{DateTime, Utc};
use erandil_domain::LedgerEntry;
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct EquityPoint {
    pub timestamp: DateTime<Utc>,
    pub entry_type: String,
    pub cash_after: Decimal,
    pub realized_delta: Decimal,
    pub drawdown_pct: f64,
}

/// Build chronological equity/balance curve from ledger entries (excluding temporary margin blocks).
pub fn build_equity_curve(
    initial_capital: Decimal,
    entries_asc: &[LedgerEntry],
) -> Vec<EquityPoint> {
    let mut curve = Vec::new();
    let mut running = initial_capital.to_f64().unwrap_or(0.0);
    let mut peak = running.max(0.0001);

    for e in entries_asc {
        match e.entry_type.as_str() {
            "MARGIN_BLOCK" | "MARGIN_RELEASE" => continue,
            "RESET" => {
                running = e.balance_after.to_f64().unwrap_or(running);
                peak = running.max(0.0001);
            }
            "DEPOSIT" => {
                // Initial deposit is already reflected in initial_capital if it's the first entry
                if curve.is_empty() {
                    continue;
                }
                running += e.amount.to_f64().unwrap_or(0.0);
                peak = peak.max(running);
            }
            _ => {
                running += e.amount.to_f64().unwrap_or(0.0);
                peak = peak.max(running);
            }
        }
        let dd = if peak > 0.0 {
            ((peak - running) / peak * 100.0).max(0.0)
        } else {
            0.0
        };
        curve.push(EquityPoint {
            timestamp: e.created_at,
            entry_type: e.entry_type.clone(),
            cash_after: e.balance_after,
            realized_delta: e.amount,
            drawdown_pct: (dd * 100.0).round() / 100.0,
        });
    }

    curve
}
