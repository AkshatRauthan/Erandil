use crate::middleware::auth::optional_bearer_user_id;
use crate::state::AppState;
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use chrono::{DateTime, Utc};
use erandil_analytics::{build_equity_curve, compute_performance_summary, pair_fifo_trades};
use erandil_domain::{Fill, LedgerEntry, Side, SymbolId, TradingAccount};
use erandil_storage::ledger_chain::{
    CanonicalLedgerRecord, ChainVerificationResult, verify_ledger_records,
};
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Deserialize)]
pub struct UpsertPublicProfileRequest {
    pub handle: String,
    pub display_name: String,
    pub bio: Option<String>,
    pub visible_segments: Vec<String>,
    pub shadow_sharing_enabled: Option<bool>,
}

#[derive(Serialize)]
pub struct PublicProfileDto {
    pub handle: String,
    pub display_name: String,
    pub bio: String,
    pub visible_segments: Vec<String>,
    pub shadow_sharing_enabled: bool,
}

pub async fn upsert_public_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<UpsertPublicProfileRequest>,
) -> Result<Json<PublicProfileDto>, (StatusCode, String)> {
    let user_id = optional_bearer_user_id(&headers, &state)?
        .ok_or((StatusCode::UNAUTHORIZED, "authentication required".to_string()))?;

    let bio = body.bio.unwrap_or_default();
    let shadow = body.shadow_sharing_enabled.unwrap_or(false);

    sqlx::query(
        r#"
        INSERT INTO public_profiles
            (user_id, handle, display_name, bio, visible_segments, shadow_sharing_enabled, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, NOW())
        ON CONFLICT (user_id) DO UPDATE SET
            handle = EXCLUDED.handle,
            display_name = EXCLUDED.display_name,
            bio = EXCLUDED.bio,
            visible_segments = EXCLUDED.visible_segments,
            shadow_sharing_enabled = EXCLUDED.shadow_sharing_enabled,
            updated_at = NOW()
        "#,
    )
    .bind(user_id)
    .bind(&body.handle)
    .bind(&body.display_name)
    .bind(&bio)
    .bind(&body.visible_segments)
    .bind(shadow)
    .execute(&state.pool)
    .await
    .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?;

    Ok(Json(PublicProfileDto {
        handle: body.handle,
        display_name: body.display_name,
        bio,
        visible_segments: body.visible_segments,
        shadow_sharing_enabled: shadow,
    }))
}

#[derive(Serialize)]
pub struct PublicTearsheetResponse {
    pub handle: String,
    pub display_name: String,
    pub bio: String,
    pub segment: String,
    pub chain_head_hash: String,
    pub total_entries_verified: usize,
    pub total_trades: usize,
    pub win_rate: f64,
    pub profit_factor: f64,
    pub sharpe_ratio: f64,
    pub sortino_ratio: f64,
    pub max_drawdown_pct: f64,
    pub net_pnl: Decimal,
    pub equity_curve: Vec<(DateTime<Utc>, f64)>,
    pub prop_badges: Vec<String>,
}

async fn load_public_profile_user(
    state: &AppState,
    handle: &str,
    segment: &str,
) -> Result<(Uuid, String, String), (StatusCode, String)> {
    let row = sqlx::query_as::<_, (Uuid, String, String, Vec<String>)>(
        r#"
        SELECT user_id, display_name, bio, visible_segments
        FROM public_profiles
        WHERE handle = $1
        "#,
    )
    .bind(handle)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or((StatusCode::NOT_FOUND, "public profile not found".to_string()))?;

    if !row.3.iter().any(|s| s.eq_ignore_ascii_case(segment)) {
        return Err((
            StatusCode::NOT_FOUND,
            "segment tearsheet is private or unavailable".to_string(),
        ));
    }

    Ok((row.0, row.1, row.2))
}

async fn verify_chain_for_user(
    state: &AppState,
    user_id: Uuid,
) -> Result<(ChainVerificationResult, Vec<LedgerEntry>, Vec<TradingAccount>), (StatusCode, String)> {
    let accounts = sqlx::query_as::<_, (Uuid, Uuid, String, String, Decimal, Decimal, Decimal, DateTime<Utc>)>(
        "SELECT id, user_id, mode, currency, initial_capital, available_cash, blocked_margin, updated_at FROM trading_accounts WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let trading_accounts: Vec<TradingAccount> = accounts
        .into_iter()
        .map(|a| TradingAccount {
            id: a.0,
            user_id: a.1,
            mode: a.2,
            currency: a.3,
            initial_capital: a.4,
            available_cash: a.5,
            blocked_margin: a.6,
            updated_at: a.7,
        })
        .collect();

    let acc_ids: Vec<Uuid> = trading_accounts.iter().map(|a| a.id).collect();
    if acc_ids.is_empty() {
        let empty = verify_ledger_records(&[]);
        return Ok((empty, Vec::new(), trading_accounts));
    }

    let rows = sqlx::query_as::<_, (i64, Uuid, Option<Uuid>, Option<Uuid>, String, Decimal, Decimal, DateTime<Utc>, Option<String>, Option<String>)>(
        r#"
        SELECT id, account_id, ref_order_id, ref_fill_id, entry_type, amount, balance_after, created_at, prev_hash, entry_hash
        FROM ledger_entries
        WHERE account_id = ANY($1)
        ORDER BY created_at ASC, id ASC
        "#,
    )
    .bind(&acc_ids)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut canonical = Vec::with_capacity(rows.len());
    let mut ledger_entries = Vec::with_capacity(rows.len());
    for r in rows {
        canonical.push(CanonicalLedgerRecord {
            id: r.0,
            account_id: r.1,
            entry_type: r.4.clone(),
            amount: r.5,
            balance_after: r.6,
            created_at: r.7,
            stored_prev_hash: r.8,
            stored_entry_hash: r.9,
        });
        ledger_entries.push(LedgerEntry {
            id: r.0,
            account_id: r.1,
            ref_order_id: r.2,
            ref_fill_id: r.3,
            entry_type: r.4,
            amount: r.5,
            balance_after: r.6,
            created_at: r.7,
        });
    }

    let res = verify_ledger_records(&canonical);
    Ok((res, ledger_entries, trading_accounts))
}

pub async fn get_public_tearsheet(
    State(state): State<AppState>,
    Path((handle, segment)): Path<(String, String)>,
) -> Result<Json<PublicTearsheetResponse>, (StatusCode, String)> {
    let (user_id, display_name, bio) = load_public_profile_user(&state, &handle, &segment).await?;
    let (ver, ledger_entries, accounts) = verify_chain_for_user(&state, user_id).await?;
    let acc_ids: Vec<Uuid> = accounts.iter().map(|a| a.id).collect();

    let fill_rows = if acc_ids.is_empty() {
        Vec::new()
    } else {
        sqlx::query_as::<_, (Uuid, Uuid, Uuid, i32, String, Decimal, Decimal, Decimal, Decimal, Decimal, DateTime<Utc>)>(
            r#"
            SELECT id, order_id, account_id, symbol_id, side, qty, price, brokerage, exchange_fee, taxes, executed_at
            FROM fills
            WHERE account_id = ANY($1)
            ORDER BY executed_at ASC
            "#,
        )
        .bind(&acc_ids)
        .fetch_all(&state.pool)
        .await
        .unwrap_or_default()
    };

    let fills: Vec<Fill> = fill_rows
        .into_iter()
        .map(|r| Fill {
            id: r.0,
            order_id: r.1,
            account_id: r.2,
            symbol_id: SymbolId(r.3 as u32),
            side: if r.4.eq_ignore_ascii_case("BUY") { Side::Buy } else { Side::Sell },
            qty: r.5,
            price: r.6,
            brokerage: r.7,
            exchange_fee: r.8,
            taxes: r.9,
            executed_at: r.10,
        })
        .collect();

    let closed = pair_fifo_trades(&fills);
    let init_cap = accounts.first().map(|a| a.initial_capital).unwrap_or(Decimal::from(100_000));
    let dummy_acc = accounts.first().cloned().unwrap_or(TradingAccount {
        id: Uuid::nil(),
        user_id,
        mode: "LIVE_PAPER".to_string(),
        currency: "INR".to_string(),
        initial_capital: init_cap,
        available_cash: init_cap,
        blocked_margin: Decimal::ZERO,
        updated_at: Utc::now(),
    });
    let eq_points = build_equity_curve(init_cap, &ledger_entries);
    let summary = compute_performance_summary(&dummy_acc, &[], &HashMap::new(), &closed, &eq_points);
    let curve: Vec<(DateTime<Utc>, f64)> = eq_points
        .into_iter()
        .map(|pt| (pt.timestamp, pt.cash_after.to_f64().unwrap_or(0.0)))
        .collect();

    let prop_badges = sqlx::query_scalar::<_, String>(
        "SELECT tier_name FROM prop_challenges WHERE user_id = $1 AND segment = $2 AND status = 'PASSED'",
    )
    .bind(user_id)
    .bind(&segment)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    Ok(Json(PublicTearsheetResponse {
        handle,
        display_name,
        bio,
        segment,
        chain_head_hash: ver.chain_head_hash,
        total_entries_verified: ver.total_entries_verified,
        total_trades: summary.total_closed_trades,
        win_rate: summary.win_rate_pct,
        profit_factor: summary.profit_factor,
        sharpe_ratio: summary.sharpe_ratio,
        sortino_ratio: summary.sortino_ratio,
        max_drawdown_pct: summary.max_drawdown_pct,
        net_pnl: summary.net_pnl,
        equity_curve: curve,
        prop_badges,
    }))
}

pub async fn verify_public_tearsheet(
    State(state): State<AppState>,
    Path((handle, segment)): Path<(String, String)>,
) -> Result<Json<ChainVerificationResult>, (StatusCode, String)> {
    let (user_id, _, _) = load_public_profile_user(&state, &handle, &segment).await?;
    let (ver, _, _) = verify_chain_for_user(&state, user_id).await?;
    Ok(Json(ver))
}

#[derive(Serialize)]
pub struct PropChallengeDto {
    pub challenge_id: Uuid,
    pub segment: String,
    pub tier_name: String,
    pub starting_capital: Decimal,
    pub current_equity: Decimal,
    pub high_water_mark: Decimal,
    pub day_start_equity: Decimal,
    pub max_daily_loss_pct: Decimal,
    pub max_total_drawdown_pct: Decimal,
    pub profit_target_pct: Decimal,
    pub min_trading_days: i32,
    pub trading_days_completed: i32,
    pub status: String,
    pub failure_reason: Option<String>,
    pub started_at: DateTime<Utc>,
    pub completed_at: Option<DateTime<Utc>>,
}

pub async fn list_prop_challenges(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<PropChallengeDto>>, (StatusCode, String)> {
    let user_id = optional_bearer_user_id(&headers, &state)?
        .ok_or((StatusCode::UNAUTHORIZED, "authentication required".to_string()))?;

    let rows = sqlx::query_as::<_, (Uuid, String, String, Decimal, Decimal, Decimal, Decimal, Decimal, Decimal, Decimal, i32, i32, String, Option<String>, DateTime<Utc>, Option<DateTime<Utc>>)>(
        r#"
        SELECT challenge_id, segment, tier_name, starting_capital, current_equity,
               high_water_mark, day_start_equity, max_daily_loss_pct,
               max_total_drawdown_pct, profit_target_pct, min_trading_days,
               trading_days_completed, status, failure_reason, started_at, completed_at
        FROM prop_challenges
        WHERE user_id = $1
        ORDER BY started_at DESC
        "#,
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(
        rows.into_iter()
            .map(|r| PropChallengeDto {
                challenge_id: r.0,
                segment: r.1,
                tier_name: r.2,
                starting_capital: r.3,
                current_equity: r.4,
                high_water_mark: r.5,
                day_start_equity: r.6,
                max_daily_loss_pct: r.7,
                max_total_drawdown_pct: r.8,
                profit_target_pct: r.9,
                min_trading_days: r.10,
                trading_days_completed: r.11,
                status: r.12,
                failure_reason: r.13,
                started_at: r.14,
                completed_at: r.15,
            })
            .collect(),
    ))
}

#[derive(Deserialize)]
pub struct StartPropChallengeRequest {
    pub segment: String,
    pub tier_name: String,
    pub starting_capital: Decimal,
}

pub async fn start_prop_challenge(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<StartPropChallengeRequest>,
) -> Result<(StatusCode, Json<PropChallengeDto>), (StatusCode, String)> {
    let user_id = optional_bearer_user_id(&headers, &state)?
        .ok_or((StatusCode::UNAUTHORIZED, "authentication required".to_string()))?;

    let existing = sqlx::query_scalar::<_, Uuid>(
        "SELECT challenge_id FROM prop_challenges WHERE user_id = $1 AND segment = $2 AND status = 'ACTIVE'",
    )
    .bind(user_id)
    .bind(&body.segment)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    if existing.is_some() {
        return Err((
            StatusCode::CONFLICT,
            format!("active prop challenge already exists for {}", body.segment),
        ));
    }

    let r = sqlx::query_as::<_, (Uuid, DateTime<Utc>)>(
        r#"
        INSERT INTO prop_challenges
            (user_id, segment, tier_name, starting_capital, current_equity, high_water_mark, day_start_equity, last_trade_date)
        VALUES ($1, $2, $3, $4, $4, $4, $4, $5)
        RETURNING challenge_id, started_at
        "#,
    )
    .bind(user_id)
    .bind(&body.segment)
    .bind(&body.tier_name)
    .bind(body.starting_capital)
    .bind(Utc::now().date_naive())
    .fetch_one(&state.pool)
    .await
    .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?;

    // Sync 5% daily loss cap into rms_segment_rules
    let _ = sqlx::query(
        r#"
        INSERT INTO rms_segment_rules (user_id, segment, max_daily_loss_pct)
        VALUES ($1, $2, 0.0500)
        ON CONFLICT (user_id, segment) DO UPDATE SET
            max_daily_loss_pct = 0.0500,
            updated_at = NOW()
        "#,
    )
    .bind(user_id)
    .bind(&body.segment)
    .execute(&state.pool)
    .await;

    Ok((
        StatusCode::CREATED,
        Json(PropChallengeDto {
            challenge_id: r.0,
            segment: body.segment,
            tier_name: body.tier_name,
            starting_capital: body.starting_capital,
            current_equity: body.starting_capital,
            high_water_mark: body.starting_capital,
            day_start_equity: body.starting_capital,
            max_daily_loss_pct: Decimal::new(5, 2),
            max_total_drawdown_pct: Decimal::new(10, 2),
            profit_target_pct: Decimal::new(8, 2),
            min_trading_days: 5,
            trading_days_completed: 0,
            status: "ACTIVE".to_string(),
            failure_reason: None,
            started_at: r.1,
            completed_at: None,
        }),
    ))
}

pub async fn get_prop_challenge(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<PropChallengeDto>, (StatusCode, String)> {
    let user_id = optional_bearer_user_id(&headers, &state)?
        .ok_or((StatusCode::UNAUTHORIZED, "authentication required".to_string()))?;

    let r = sqlx::query_as::<_, (Uuid, String, String, Decimal, Decimal, Decimal, Decimal, Decimal, Decimal, Decimal, i32, i32, String, Option<String>, DateTime<Utc>, Option<DateTime<Utc>>)>(
        r#"
        SELECT challenge_id, segment, tier_name, starting_capital, current_equity,
               high_water_mark, day_start_equity, max_daily_loss_pct,
               max_total_drawdown_pct, profit_target_pct, min_trading_days,
               trading_days_completed, status, failure_reason, started_at, completed_at
        FROM prop_challenges
        WHERE challenge_id = $1 AND user_id = $2
        "#,
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or((StatusCode::NOT_FOUND, "prop challenge not found".to_string()))?;

    Ok(Json(PropChallengeDto {
        challenge_id: r.0,
        segment: r.1,
        tier_name: r.2,
        starting_capital: r.3,
        current_equity: r.4,
        high_water_mark: r.5,
        day_start_equity: r.6,
        max_daily_loss_pct: r.7,
        max_total_drawdown_pct: r.8,
        profit_target_pct: r.9,
        min_trading_days: r.10,
        trading_days_completed: r.11,
        status: r.12,
        failure_reason: r.13,
        started_at: r.14,
        completed_at: r.15,
    }))
}

/// Evaluates any ACTIVE prop challenge for `(user_id, segment)` after a fill/settlement.
/// Automatically transitions `ACTIVE -> PASSED | FAILED` and locks `rms_kill_switch_state` on failure.
pub async fn sync_prop_challenge_on_fill(
    pool: &sqlx::PgPool,
    user_id: Uuid,
    segment: &str,
    current_equity: Decimal,
) {
    use erandil_rms::prop_challenge::{PropChallengeState, PropStatus, evaluate_prop_challenge};

    let row = sqlx::query_as::<_, (Uuid, Decimal, Decimal, Decimal, Decimal, Decimal, i32, i32, Option<chrono::NaiveDate>)>(
        r#"
        SELECT challenge_id, starting_capital, day_start_equity, max_daily_loss_pct,
               max_total_drawdown_pct, profit_target_pct, min_trading_days,
               trading_days_completed, last_trade_date
        FROM prop_challenges
        WHERE user_id = $1 AND segment = $2 AND status = 'ACTIVE'
        "#,
    )
    .bind(user_id)
    .bind(segment)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();

    let Some((cid, start_cap, day_start, max_dl, max_dd, target, min_days, days_done, last_date)) = row else {
        return;
    };

    let today = Utc::now().date_naive();
    let out = evaluate_prop_challenge(
        &PropChallengeState {
            starting_capital: start_cap,
            day_start_equity: day_start,
            max_daily_loss_pct: max_dl,
            max_total_drawdown_pct: max_dd,
            profit_target_pct: target,
            min_trading_days: min_days,
            trading_days_completed: days_done,
            last_trade_date: last_date,
            status: PropStatus::Active,
        },
        current_equity,
        today,
        true,
    );

    let new_status_str = match out.new_status {
        PropStatus::Active => "ACTIVE",
        PropStatus::Passed => "PASSED",
        PropStatus::Failed => "FAILED",
    };

    let _ = sqlx::query(
        r#"
        UPDATE prop_challenges
        SET current_equity = $2,
            high_water_mark = GREATEST(high_water_mark, $2),
            trading_days_completed = $3,
            last_trade_date = $4,
            status = $5,
            failure_reason = $6,
            completed_at = CASE WHEN $5 IN ('PASSED', 'FAILED') THEN NOW() ELSE NULL END
        WHERE challenge_id = $1
        "#,
    )
    .bind(cid)
    .bind(current_equity)
    .bind(out.trading_days_completed)
    .bind(today)
    .bind(new_status_str)
    .bind(&out.failure_reason)
    .execute(pool)
    .await;

    if out.new_status == PropStatus::Failed {
        let _ = sqlx::query(
            r#"
            INSERT INTO rms_kill_switch_state
                (user_id, segment, is_locked, reason, triggered_at, unlocks_at, consecutive_losses, updated_at)
            VALUES ($1, $2, TRUE, 'PROP_CHALLENGE_FAILED', NOW(), NULL, 0, NOW())
            ON CONFLICT (user_id, segment) DO UPDATE SET
                is_locked = TRUE,
                reason = 'PROP_CHALLENGE_FAILED',
                triggered_at = NOW(),
                unlocks_at = NULL,
                updated_at = NOW()
            "#,
        )
        .bind(user_id)
        .bind(segment)
        .execute(pool)
        .await;
    }
}
