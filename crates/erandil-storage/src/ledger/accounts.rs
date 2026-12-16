use erandil_domain::{LedgerEntry, TradingAccount};
use rust_decimal::Decimal;
use rust_decimal_macros::dec;
use sqlx::{PgPool, Row};
use uuid::Uuid;

fn row_to_account(row: &sqlx::postgres::PgRow) -> TradingAccount {
    TradingAccount {
        id: row.get("id"),
        user_id: row.get("user_id"),
        mode: row.get("mode"),
        currency: row.get("currency"),
        initial_capital: row.get("initial_capital"),
        available_cash: row.get("available_cash"),
        blocked_margin: row.get("blocked_margin"),
        updated_at: row.get("updated_at"),
    }
}

/// Ensure default paper trading accounts (USDT + INR + USD) exist for Stage 2 & Stage 3 testing.
pub async fn ensure_demo_account(pool: &PgPool) -> anyhow::Result<TradingAccount> {
    let mut tx = pool.begin().await?;
    let user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO users (email, password_hash) VALUES ('trader@erandil.local', 'demo-hash') ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id",
    )
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;

    for mode in ["LIVE_PAPER", "REPLAY_SANDBOX"] {
        for (currency, initial) in [
            ("USDT", dec!(100000.00000000)),
            ("INR", dec!(1000000.00000000)),
            ("USD", dec!(100000.00000000)),
        ] {
            let exists: Option<Uuid> = sqlx::query_scalar(
                "SELECT id FROM trading_accounts WHERE user_id = $1 AND mode = $2 AND currency = $3 LIMIT 1",
            )
            .bind(user_id)
            .bind(mode)
            .bind(currency)
            .fetch_optional(pool)
            .await?;

            if exists.is_none() {
                let mut tx = pool.begin().await?;
                let acc_id: Uuid = sqlx::query_scalar(
                    r#"
                    INSERT INTO trading_accounts (user_id, mode, currency, initial_capital, available_cash, blocked_margin)
                    VALUES ($1, $2, $3, $4, $4, 0)
                    RETURNING id
                    "#,
                )
                .bind(user_id)
                .bind(mode)
                .bind(currency)
                .bind(initial)
                .fetch_one(&mut *tx)
                .await?;

                sqlx::query(
                    "INSERT INTO ledger_entries (account_id, entry_type, amount, balance_after) VALUES ($1, 'DEPOSIT', $2, $2)",
                )
                .bind(acc_id)
                .bind(initial)
                .execute(&mut *tx)
                .await?;
                tx.commit().await?;
            }
        }
    }

    let row = sqlx::query(
        "SELECT id, user_id, mode, currency, initial_capital, available_cash, blocked_margin, updated_at FROM trading_accounts WHERE user_id = $1 ORDER BY currency ASC LIMIT 1",
    )
    .bind(user_id)
    .fetch_one(pool)
    .await?;

    Ok(row_to_account(&row))
}

pub async fn list_accounts(pool: &PgPool) -> anyhow::Result<Vec<TradingAccount>> {
    let rows = sqlx::query(
        "SELECT id, user_id, mode, currency, initial_capital, available_cash, blocked_margin, updated_at FROM trading_accounts ORDER BY updated_at DESC",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.iter().map(row_to_account).collect())
}

pub async fn list_accounts_for_user(
    pool: &PgPool,
    user_id: Uuid,
) -> anyhow::Result<Vec<TradingAccount>> {
    let rows = sqlx::query(
        "SELECT id, user_id, mode, currency, initial_capital, available_cash, blocked_margin, updated_at FROM trading_accounts WHERE user_id = $1 ORDER BY mode ASC, currency ASC",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    Ok(rows.iter().map(row_to_account).collect())
}

pub async fn get_account(pool: &PgPool, account_id: Uuid) -> anyhow::Result<Option<TradingAccount>> {
    let row = sqlx::query(
        "SELECT id, user_id, mode, currency, initial_capital, available_cash, blocked_margin, updated_at FROM trading_accounts WHERE id = $1",
    )
    .bind(account_id)
    .fetch_optional(pool)
    .await?;
    Ok(row.as_ref().map(row_to_account))
}

pub async fn list_ledger(pool: &PgPool, account_id: Uuid) -> anyhow::Result<Vec<LedgerEntry>> {
    let rows = sqlx::query(
        "SELECT id, account_id, ref_order_id, ref_fill_id, entry_type, amount, balance_after, created_at FROM ledger_entries WHERE account_id = $1 ORDER BY id DESC LIMIT 200",
    )
    .bind(account_id)
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| LedgerEntry {
            id: r.get("id"),
            account_id: r.get("account_id"),
            ref_order_id: r.get("ref_order_id"),
            ref_fill_id: r.get("ref_fill_id"),
            entry_type: r.get("entry_type"),
            amount: r.get("amount"),
            balance_after: r.get("balance_after"),
            created_at: r.get("created_at"),
        })
        .collect())
}

pub async fn list_ledger_chronological(
    pool: &PgPool,
    account_id: Uuid,
) -> anyhow::Result<Vec<LedgerEntry>> {
    let rows = sqlx::query(
        "SELECT id, account_id, ref_order_id, ref_fill_id, entry_type, amount, balance_after, created_at FROM ledger_entries WHERE account_id = $1 ORDER BY id ASC LIMIT 5000",
    )
    .bind(account_id)
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| LedgerEntry {
            id: r.get("id"),
            account_id: r.get("account_id"),
            ref_order_id: r.get("ref_order_id"),
            ref_fill_id: r.get("ref_fill_id"),
            entry_type: r.get("entry_type"),
            amount: r.get("amount"),
            balance_after: r.get("balance_after"),
            created_at: r.get("created_at"),
        })
        .collect())
}

/// Ledger Invariant Auditor: verifies `Initial + RealizedPnL - Fees == Cash + BlockedMargin + OpenCostBasis`.
pub async fn audit_account_invariant(pool: &PgPool, account_id: Uuid) -> anyhow::Result<Decimal> {
    let acc = get_account(pool, account_id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("account not found"))?;

    let realized_pnl: Decimal = sqlx::query_scalar(
        "SELECT COALESCE(SUM(realized_pnl), 0) FROM positions WHERE account_id = $1",
    )
    .bind(account_id)
    .fetch_one(pool)
    .await?;

    let open_cost_basis: Decimal = sqlx::query_scalar(
        "SELECT COALESCE(SUM(net_qty * avg_entry_price), 0) FROM positions WHERE account_id = $1",
    )
    .bind(account_id)
    .fetch_one(pool)
    .await?;

    let last_reset: chrono::DateTime<chrono::Utc> = sqlx::query_scalar(
        "SELECT COALESCE(MAX(created_at), '1970-01-01T00:00:00Z'::timestamptz) FROM ledger_entries WHERE account_id = $1 AND entry_type = 'RESET'",
    )
    .bind(account_id)
    .fetch_one(pool)
    .await?;

    let total_fees: Decimal = sqlx::query_scalar(
        "SELECT COALESCE(SUM(brokerage + exchange_fee + taxes), 0) FROM fills WHERE account_id = $1 AND executed_at > $2",
    )
    .bind(account_id)
    .bind(last_reset)
    .fetch_one(pool)
    .await?;

    let net_funding: Decimal = sqlx::query_scalar(
        "SELECT COALESCE(SUM(amount), 0) FROM ledger_entries WHERE account_id = $1 AND entry_type = 'FUNDING_RATE' AND created_at > $2",
    )
    .bind(account_id)
    .bind(last_reset)
    .fetch_one(pool)
    .await?;

    let lhs = acc.initial_capital + realized_pnl + net_funding - total_fees;
    let rhs = acc.available_cash + acc.blocked_margin + open_cost_basis;
    Ok((lhs - rhs).abs().round_dp(6))
}

/// Reset a virtual paper or replay sandbox account back to its initial capital.
pub async fn reset_account(pool: &PgPool, account_id: Uuid) -> anyhow::Result<Option<TradingAccount>> {
    let mut tx = pool.begin().await?;
    let Some(row) = sqlx::query(
        "SELECT id, user_id, mode, currency, initial_capital FROM trading_accounts WHERE id = $1 FOR UPDATE",
    )
    .bind(account_id)
    .fetch_optional(&mut *tx)
    .await?
    else {
        return Ok(None);
    };

    let initial: Decimal = row.get("initial_capital");

    sqlx::query(
        "UPDATE orders SET status = 'CANCELLED', reserved_margin = 0, updated_at = NOW() WHERE account_id = $1 AND status IN ('OPEN', 'PARTIALLY_FILLED')",
    )
    .bind(account_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query("DELETE FROM positions WHERE account_id = $1")
        .bind(account_id)
        .execute(&mut *tx)
        .await?;

    sqlx::query(
        "UPDATE trading_accounts SET available_cash = $1, blocked_margin = 0, updated_at = NOW() WHERE id = $2",
    )
    .bind(initial)
    .bind(account_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "INSERT INTO ledger_entries (account_id, entry_type, amount, balance_after) VALUES ($1, 'RESET', $2, $2)",
    )
    .bind(account_id)
    .bind(initial)
    .execute(&mut *tx)
    .await?;

    let updated = sqlx::query(
        "SELECT id, user_id, mode, currency, initial_capital, available_cash, blocked_margin, updated_at FROM trading_accounts WHERE id = $1",
    )
    .bind(account_id)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Some(row_to_account(&updated)))
}

/// Atomically adjust available_cash and append a ledger entry (used for FUNDING_RATE / LIQUIDATION).
pub async fn apply_cash_ledger_event(
    pool: &PgPool,
    account_id: Uuid,
    entry_type: &str,
    amount: Decimal,
) -> anyhow::Result<()> {
    let mut tx = pool.begin().await?;
    let row = sqlx::query("SELECT available_cash FROM trading_accounts WHERE id = $1 FOR UPDATE")
        .bind(account_id)
        .fetch_one(&mut *tx)
        .await?;
    let cash: Decimal = row.get("available_cash");
    let new_cash = cash + amount;
    sqlx::query("UPDATE trading_accounts SET available_cash = $1, updated_at = NOW() WHERE id = $2")
        .bind(new_cash)
        .bind(account_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO ledger_entries (account_id, entry_type, amount, balance_after) VALUES ($1, $2, $3, $4)",
    )
    .bind(account_id)
    .bind(entry_type)
    .bind(amount)
    .bind(new_cash)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}
