use chrono::{DateTime, Utc};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const GENESIS_HASH: &str =
    "0000000000000000000000000000000000000000000000000000000000000000";

#[derive(Debug, Clone)]
pub struct CanonicalLedgerRecord {
    pub id: i64,
    pub account_id: uuid::Uuid,
    pub entry_type: String,
    pub amount: Decimal,
    pub balance_after: Decimal,
    pub created_at: DateTime<Utc>,
    pub stored_prev_hash: Option<String>,
    pub stored_entry_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChainVerificationResult {
    pub is_valid: bool,
    pub total_entries_verified: usize,
    pub chain_head_hash: String,
    pub broken_at_entry_id: Option<i64>,
    pub verified_at: DateTime<Utc>,
}

/// Computes deterministic SHA-256 hash:
/// `H_n = SHA256(prev_hash || "|" || id || "|" || account_id || "|" || entry_type || "|" || amount.round_dp(8) || "|" || balance_after.round_dp(8) || "|" || ts_nanos)`
pub fn compute_entry_hash(prev_hash: &str, rec: &CanonicalLedgerRecord) -> String {
    let ts_nanos = rec.created_at.timestamp_nanos_opt().unwrap_or(0);
    let payload = format!(
        "{}|{}|{}|{}|{}|{}|{}",
        prev_hash,
        rec.id,
        rec.account_id,
        rec.entry_type,
        rec.amount.round_dp(8),
        rec.balance_after.round_dp(8),
        ts_nanos
    );
    let mut hasher = Sha256::new();
    hasher.update(payload.as_bytes());
    hex::encode(hasher.finalize())
}

/// Pure deterministic verifier over an ordered slice of `CanonicalLedgerRecord`.
pub fn verify_ledger_records(records: &[CanonicalLedgerRecord]) -> ChainVerificationResult {
    let mut expected_prev = GENESIS_HASH.to_string();
    for rec in records {
        if rec.stored_entry_hash.is_none() {
            continue;
        }
        let computed = compute_entry_hash(&expected_prev, rec);
        if let Some(ref prev) = rec.stored_prev_hash
            && prev != &expected_prev
        {
            return ChainVerificationResult {
                is_valid: false,
                total_entries_verified: records.len(),
                chain_head_hash: expected_prev,
                broken_at_entry_id: Some(rec.id),
                verified_at: Utc::now(),
            };
        }
        if let Some(ref stored) = rec.stored_entry_hash
            && stored != &computed
        {
            return ChainVerificationResult {
                is_valid: false,
                total_entries_verified: records.len(),
                chain_head_hash: expected_prev,
                broken_at_entry_id: Some(rec.id),
                verified_at: Utc::now(),
            };
        }
        expected_prev = computed;
    }

    ChainVerificationResult {
        is_valid: true,
        total_entries_verified: records.len(),
        chain_head_hash: expected_prev,
        broken_at_entry_id: None,
        verified_at: Utc::now(),
    }
}

/// Inserts a hash-chained row into `ledger_entries` inside an active PostgreSQL transaction,
/// acquiring a per-account advisory lock to guarantee sequential chain ordering.
pub async fn insert_chained_ledger_entry(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    account_id: uuid::Uuid,
    ref_order_id: Option<uuid::Uuid>,
    ref_fill_id: Option<uuid::Uuid>,
    entry_type: &str,
    amount: Decimal,
    balance_after: Decimal,
) -> anyhow::Result<i64> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(account_id.to_string())
        .execute(&mut **tx)
        .await?;

    let prev_hash = sqlx::query_scalar::<_, Option<String>>(
        "SELECT entry_hash FROM ledger_entries WHERE account_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1",
    )
    .bind(account_id)
    .fetch_optional(&mut **tx)
    .await?
    .flatten()
    .unwrap_or_else(|| GENESIS_HASH.to_string());

    let (id, created_at) = sqlx::query_as::<_, (i64, DateTime<Utc>)>(
        r#"
        INSERT INTO ledger_entries
            (account_id, ref_order_id, ref_fill_id, entry_type, amount, balance_after, prev_hash)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, created_at
        "#,
    )
    .bind(account_id)
    .bind(ref_order_id)
    .bind(ref_fill_id)
    .bind(entry_type)
    .bind(amount)
    .bind(balance_after)
    .bind(&prev_hash)
    .fetch_one(&mut **tx)
    .await?;

    let rec = CanonicalLedgerRecord {
        id,
        account_id,
        entry_type: entry_type.to_string(),
        amount,
        balance_after,
        created_at,
        stored_prev_hash: Some(prev_hash.clone()),
        stored_entry_hash: None,
    };
    let entry_hash = compute_entry_hash(&prev_hash, &rec);

    sqlx::query("UPDATE ledger_entries SET entry_hash = $1 WHERE id = $2")
        .bind(&entry_hash)
        .bind(id)
        .execute(&mut **tx)
        .await?;

    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeDelta;
    use rust_decimal_macros::dec;

    fn build_valid_chain(count: usize) -> Vec<CanonicalLedgerRecord> {
        let acct = uuid::Uuid::new_v4();
        let t0 = Utc::now();
        let mut prev = GENESIS_HASH.to_string();
        let mut bal = dec!(100000);
        let mut out = Vec::with_capacity(count);

        for i in 1..=count {
            let amt = dec!(250.50);
            bal += amt;
            let mut rec = CanonicalLedgerRecord {
                id: i as i64,
                account_id: acct,
                entry_type: "FILL".to_string(),
                amount: amt,
                balance_after: bal,
                created_at: t0 + TimeDelta::seconds(i as i64),
                stored_prev_hash: Some(prev.clone()),
                stored_entry_hash: None,
            };
            let h = compute_entry_hash(&prev, &rec);
            rec.stored_entry_hash = Some(h.clone());
            prev = h;
            out.push(rec);
        }
        out
    }

    #[test]
    fn test_ledger_chain_valid_sequence() {
        let chain = build_valid_chain(5);
        let res = verify_ledger_records(&chain);
        assert!(res.is_valid);
        assert_eq!(res.total_entries_verified, 5);
        assert!(res.broken_at_entry_id.is_none());
    }

    #[test]
    fn test_ledger_chain_detects_tamper() {
        let mut chain = build_valid_chain(5);
        // Tamper amount by +0.01 on entry #3
        chain[2].amount += dec!(0.01);
        let res = verify_ledger_records(&chain);
        assert!(!res.is_valid);
        assert_eq!(res.broken_at_entry_id, Some(3));
    }
}
