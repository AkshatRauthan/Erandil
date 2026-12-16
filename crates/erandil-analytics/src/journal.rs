use chrono::{DateTime, Utc};
use erandil_domain::{Fill, Side, SymbolId};
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde::Serialize;
use std::collections::{HashMap, VecDeque};

#[derive(Debug, Clone, Serialize)]
pub struct ClosedTrade {
    pub symbol_id: u32,
    pub direction: &'static str, // "LONG" | "SHORT"
    pub qty: Decimal,
    pub entry_price: Decimal,
    pub exit_price: Decimal,
    pub gross_pnl: Decimal,
    pub fees: Decimal,
    pub net_pnl: Decimal,
    pub return_pct: f64,
    pub opened_at: DateTime<Utc>,
    pub closed_at: DateTime<Utc>,
    pub holding_secs: i64,
}

#[derive(Clone)]
struct OpenLot {
    side: Side,
    qty: Decimal,
    price: Decimal,
    fee_per_unit: Decimal,
    opened_at: DateTime<Utc>,
}

/// Pair chronological fills into FIFO roundtrip closed trades.
pub fn pair_fifo_trades(fills_asc: &[Fill]) -> Vec<ClosedTrade> {
    let mut queues: HashMap<SymbolId, VecDeque<OpenLot>> = HashMap::new();
    let mut closed = Vec::new();

    for f in fills_asc {
        if f.qty <= Decimal::ZERO {
            continue;
        }
        let total_fee = f.brokerage + f.exchange_fee + f.taxes;
        let fee_per_unit = (total_fee / f.qty).round_dp(8);
        let q = queues.entry(f.symbol_id).or_default();
        let mut rem = f.qty;

        while rem > Decimal::ZERO {
            let Some(front) = q.front_mut() else {
                break;
            };
            if front.side == f.side {
                break;
            }
            let matched = rem.min(front.qty);
            let entry_fee = (front.fee_per_unit * matched).round_dp(8);
            let exit_fee = (fee_per_unit * matched).round_dp(8);
            let fees = entry_fee + exit_fee;

            let (direction, gross_pnl) = match front.side {
                Side::Buy => ("LONG", ((f.price - front.price) * matched).round_dp(8)),
                Side::Sell => ("SHORT", ((front.price - f.price) * matched).round_dp(8)),
            };
            let net_pnl = gross_pnl - fees;
            let cost = (front.price * matched).to_f64().unwrap_or(0.0);
            let return_pct = if cost > 0.0 {
                (net_pnl.to_f64().unwrap_or(0.0) / cost) * 100.0
            } else {
                0.0
            };

            closed.push(ClosedTrade {
                symbol_id: f.symbol_id.0,
                direction,
                qty: matched,
                entry_price: front.price,
                exit_price: f.price,
                gross_pnl,
                fees,
                net_pnl,
                return_pct,
                opened_at: front.opened_at,
                closed_at: f.executed_at,
                holding_secs: (f.executed_at - front.opened_at).num_seconds().max(0),
            });

            rem -= matched;
            front.qty -= matched;
            if front.qty <= Decimal::ZERO {
                q.pop_front();
            }
        }

        if rem > Decimal::ZERO {
            q.push_back(OpenLot {
                side: f.side,
                qty: rem,
                price: f.price,
                fee_per_unit,
                opened_at: f.executed_at,
            });
        }
    }

    closed
}
