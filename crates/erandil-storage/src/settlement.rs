use chrono::{DateTime, Utc};
use erandil_domain::{AssetClass, Exchange, ProductType, Side};
use erandil_rms::{FeeBreakdown, compute_segment_fees};
use rust_decimal::Decimal;
use sqlx::PgPool;
use std::collections::HashSet;
use uuid::Uuid;

/// Positive return value means the trader **pays** this fee (debit from cash);
/// negative return value means the trader **receives** this funding (credit to cash).
pub fn compute_crypto_funding_cashflow(
    position_qty: Decimal,
    mark_price: Decimal,
    funding_rate: Decimal,
) -> Decimal {
    // Long (+qty) pays when funding_rate > 0 -> debit (+fee); Short (-qty) receives -> credit (-fee)
    (position_qty * mark_price * funding_rate).round_dp(8)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExpirySettlementResult {
    pub settlement_price: Decimal,
    pub gross_pnl: Decimal,
    pub fees: FeeBreakdown,
    pub net_pnl: Decimal,
}

/// Computes NFO option expiry settlement at 15:30 IST.
/// - ITM options settle at intrinsic value (`max(0, S - K)` for CE, `max(0, K - S)` for PE) with exercise STT.
/// - OTM options expire worthless (`0.00` settlement price, zero exercise fee).
pub fn compute_nfo_expiry_settlement(
    is_call: bool,
    strike: Decimal,
    spot_close: Decimal,
    net_qty: Decimal,
    avg_entry_price: Decimal,
) -> ExpirySettlementResult {
    let intrinsic = if is_call {
        (spot_close - strike).max(Decimal::ZERO)
    } else {
        (strike - spot_close).max(Decimal::ZERO)
    }
    .round_dp(8);

    let abs_qty = net_qty.abs();
    let gross_pnl = ((intrinsic - avg_entry_price) * net_qty).round_dp(8);

    // STT on exercised ITM option intrinsic notional (long ITM exercise)
    let fees = if intrinsic > Decimal::ZERO && abs_qty > Decimal::ZERO {
        let side = if net_qty > Decimal::ZERO {
            Side::Sell
        } else {
            Side::Buy
        };
        compute_segment_fees(
            Exchange::Nfo,
            AssetClass::Option,
            ProductType::Nrml,
            side,
            intrinsic * abs_qty,
        )
    } else {
        FeeBreakdown {
            brokerage: Decimal::ZERO,
            exchange_fee: Decimal::ZERO,
            taxes: Decimal::ZERO,
        }
    };

    let net_pnl = (gross_pnl - fees.total()).round_dp(8);
    ExpirySettlementResult {
        settlement_price: intrinsic,
        gross_pnl,
        fees,
        net_pnl,
    }
}

/// Idempotently applies a Crypto 8h funding settlement in PostgreSQL (`ON CONFLICT DO NOTHING`).
/// Returns `Ok(true)` if inserted and ledger updated, `Ok(false)` if already settled for `settlement_ts`.
pub async fn apply_crypto_funding_settlement(
    pool: &PgPool,
    account_id: Uuid,
    symbol_id: i32,
    settlement_ts: DateTime<Utc>,
    position_qty: Decimal,
    mark_price: Decimal,
    funding_rate: Decimal,
) -> anyhow::Result<bool> {
    if position_qty == Decimal::ZERO || funding_rate == Decimal::ZERO {
        return Ok(false);
    }

    let fee = compute_crypto_funding_cashflow(position_qty, mark_price, funding_rate);
    let cash_delta = -fee; // Paying fee reduces cash; receiving fee increases cash

    let mut tx = pool.begin().await?;
    let inserted = sqlx::query_scalar::<_, i64>(
        r#"
        INSERT INTO funding_settlements
            (account_id, symbol_id, settlement_ts, position_qty, mark_price, funding_rate, funding_fee)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (account_id, symbol_id, settlement_ts) DO NOTHING
        RETURNING id
        "#,
    )
    .bind(account_id)
    .bind(symbol_id)
    .bind(settlement_ts)
    .bind(position_qty)
    .bind(mark_price)
    .bind(funding_rate)
    .bind(fee)
    .fetch_optional(&mut *tx)
    .await?;

    if inserted.is_none() {
        tx.rollback().await?;
        return Ok(false);
    }

    let new_balance = sqlx::query_scalar::<_, Decimal>(
        r#"
        UPDATE trading_accounts
        SET available_cash = available_cash + $1, updated_at = NOW()
        WHERE id = $2
        RETURNING available_cash
        "#,
    )
    .bind(cash_delta)
    .bind(account_id)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO ledger_entries (account_id, entry_type, amount, balance_after)
        VALUES ($1, 'FUNDING_SETTLEMENT', $2, $3)
        "#,
    )
    .bind(account_id)
    .bind(cash_delta)
    .bind(new_balance)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(true)
}

/// In-memory idempotency guard for unit testing & scheduled batch deduplication.
#[derive(Default)]
pub struct FundingDeduplicator {
    seen: HashSet<(Uuid, i32, i64)>,
}

impl FundingDeduplicator {
    pub fn apply_once(
        &mut self,
        account_id: Uuid,
        symbol_id: i32,
        settlement_ts: DateTime<Utc>,
        position_qty: Decimal,
        mark_price: Decimal,
        funding_rate: Decimal,
        cash_balance: &mut Decimal,
    ) -> bool {
        let key = (account_id, symbol_id, settlement_ts.timestamp());
        if !self.seen.insert(key) {
            return false;
        }
        let fee = compute_crypto_funding_cashflow(position_qty, mark_price, funding_rate);
        *cash_balance = (*cash_balance - fee).round_dp(8);
        true
    }
}

/// Upserts a `StrategyRunner` checkpoint for durable recovery across daemon restarts.
pub async fn upsert_strategy_checkpoint(
    pool: &PgPool,
    strategy_id: Uuid,
    user_id: Uuid,
    segment: &str,
    status: &str,
    state_json: &serde_json::Value,
    last_processed_ts: DateTime<Utc>,
) -> anyhow::Result<()> {
    sqlx::query(
        r#"
        INSERT INTO strategy_runner_checkpoints
            (strategy_id, user_id, segment, status, state_json, last_processed_ts, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, NOW())
        ON CONFLICT (strategy_id) DO UPDATE SET
            status = EXCLUDED.status,
            state_json = EXCLUDED.state_json,
            last_processed_ts = EXCLUDED.last_processed_ts,
            updated_at = NOW()
        "#,
    )
    .bind(strategy_id)
    .bind(user_id)
    .bind(segment)
    .bind(status)
    .bind(state_json)
    .bind(last_processed_ts)
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;
    use rust_decimal_macros::dec;

    #[test]
    fn test_crypto_funding_idempotency() {
        let mut dedup = FundingDeduplicator::default();
        let acct = Uuid::new_v4();
        let ts = Utc.with_ymd_and_hms(2026, 12, 17, 8, 0, 0).unwrap();
        let mut balance = dec!(10000);

        // Long 1.0 BTC @ 90,000 with +0.01% (0.0001) funding -> pays $9.00
        let first = dedup.apply_once(acct, 1, ts, dec!(1.0), dec!(90000), dec!(0.0001), &mut balance);
        assert!(first);
        assert_eq!(balance, dec!(9991));

        // Second run for exact same 08:00 UTC window -> idempotent no-op
        let second = dedup.apply_once(acct, 1, ts, dec!(1.0), dec!(90000), dec!(0.0001), &mut balance);
        assert!(!second);
        assert_eq!(balance, dec!(9991));
    }

    #[test]
    fn test_nfo_expiry_itm_otm() {
        // 1. ITM CE: Strike 24500, Spot Close 24650 -> intrinsic = 150, entry = 100, qty = 75
        let itm = compute_nfo_expiry_settlement(true, dec!(24500), dec!(24650), dec!(75), dec!(100));
        assert_eq!(itm.settlement_price, dec!(150));
        assert_eq!(itm.gross_pnl, dec!(3750)); // (150 - 100) * 75
        assert!(itm.fees.total() > Decimal::ZERO);
        assert!(itm.net_pnl < itm.gross_pnl);

        // 2. OTM PE: Strike 24500, Spot Close 24650 -> intrinsic = 0, entry = 80, qty = 75
        let otm = compute_nfo_expiry_settlement(false, dec!(24500), dec!(24650), dec!(75), dec!(80));
        assert_eq!(otm.settlement_price, dec!(0));
        assert_eq!(otm.gross_pnl, dec!(-6000));
        assert_eq!(otm.fees.total(), Decimal::ZERO);
        assert_eq!(otm.net_pnl, dec!(-6000));
    }
}
