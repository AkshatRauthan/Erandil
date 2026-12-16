use crate::state::AppState;
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
};
use chrono::{Timelike, Utc};
use erandil_domain::{
    AssetClass, Exchange, Instrument, Order, OrderStatus, OrderType, Position, ProductType, Side,
    TimeInForce,
};
use erandil_engine::{ExecutionOutcome, MatchingEngine};
use erandil_rms::evaluate_liquidation;
use erandil_storage::{
    apply_cash_ledger_event, cancel_all_orders_db, cancel_day_orders_for_exchanges,
    cancel_order_db, get_account, list_accounts, list_positions, list_positions_with_instruments,
    reserve_order_margin, settle_expired_derivatives_db, settle_fill,
};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;
use tracing::warn;
use uuid::Uuid;

#[derive(Deserialize)]
pub struct LifecycleRunBody {
    pub task: String,
}

#[derive(Serialize)]
pub struct LifecycleRunResponse {
    pub task: String,
    pub affected: usize,
}

pub async fn square_off_single_position(
    pool: &PgPool,
    engine: &MatchingEngine,
    pos: &Position,
    inst: &Instrument,
    leg_role: &str,
) -> bool {
    if pos.net_qty == Decimal::ZERO {
        return false;
    }
    engine.register_instrument(pos.symbol_id, inst.exchange, inst.asset_class);
    if engine.latest_quote(pos.symbol_id).is_none() {
        return false;
    }
    let side = if pos.net_qty > Decimal::ZERO {
        Side::Sell
    } else {
        Side::Buy
    };
    let now = Utc::now();
    let order = Order {
        id: Uuid::new_v4(),
        account_id: pos.account_id,
        symbol_id: pos.symbol_id,
        idempotency_key: Uuid::new_v4(),
        side,
        order_type: OrderType::Market,
        product_type: pos.product_type,
        qty: pos.net_qty.abs(),
        filled_qty: Decimal::ZERO,
        limit_price: None,
        trigger_price: None,
        avg_fill_price: None,
        time_in_force: TimeInForce::Day,
        post_only: false,
        reduce_only: true,
        trail_offset: None,
        trail_is_percent: false,
        high_water_mark: None,
        disclosed_qty: None,
        parent_order_id: None,
        oco_group_id: None,
        leg_role: Some(leg_role.to_string()),
        leverage: None,
        status: OrderStatus::Open,
        reject_reason: None,
        created_at: now,
        updated_at: now,
    };
    if reserve_order_margin(pool, &order, Decimal::ZERO).await.is_err() {
        return false;
    }
    match engine.submit_order(order.clone()).await {
        Ok(ExecutionOutcome::Filled { order: filled, fill })
        | Ok(ExecutionOutcome::PartiallyFilled { order: filled, fill }) => {
            if settle_fill(pool, &filled, &fill).await.is_ok() {
                metrics::counter!("erandil_fills_executed_total").increment(1);
                return true;
            }
        }
        _ => {
            let _ = cancel_order_db(pool, order.id).await;
        }
    }
    false
}

pub async fn run_liquidation_sweep(pool: &PgPool, engine: &MatchingEngine) -> usize {
    let Ok(accounts) = list_accounts(pool).await else {
        return 0;
    };
    let maint_rate = Decimal::new(5, 2);
    let mut liquidated = 0usize;

    for acc in accounts {
        let Ok(pos_insts) = list_positions_with_instruments(pool, acc.id).await else {
            continue;
        };
        let mut leveraged: Vec<(&Position, Decimal, &Instrument)> = Vec::new();
        for (pos, inst) in &pos_insts {
            let is_leveraged = pos.product_type == ProductType::Perp
                || pos.product_type == ProductType::Mis
                || inst.asset_class == AssetClass::Future
                || (inst.asset_class == AssetClass::Option && pos.net_qty < Decimal::ZERO);
            if !is_leveraged {
                continue;
            }
            if let Some(q) = engine.latest_quote(pos.symbol_id) {
                leveraged.push((pos, q.ltp, inst));
            }
        }
        if leveraged.is_empty() {
            continue;
        }

        let pairs: Vec<(&Position, Decimal)> = leveraged.iter().map(|(p, px, _)| (*p, *px)).collect();
        let check = evaluate_liquidation(acc.available_cash, acc.blocked_margin, &pairs, maint_rate);
        if !check.should_liquidate {
            continue;
        }

        if let Ok(cancelled) = cancel_all_orders_db(pool, acc.id, None).await {
            for ord in cancelled {
                let _ = engine.cancel_order(ord.symbol_id, ord.id).await;
            }
        }

        let Ok(Some(refreshed)) = get_account(pool, acc.id).await else {
            continue;
        };
        let recheck = evaluate_liquidation(
            refreshed.available_cash,
            refreshed.blocked_margin,
            &pairs,
            maint_rate,
        );
        if !recheck.should_liquidate {
            continue;
        }

        let mut any_liq = false;
        for (pos, _, inst) in leveraged {
            if square_off_single_position(pool, engine, pos, inst, "LIQUIDATION").await {
                any_liq = true;
                liquidated += 1;
            }
        }
        if any_liq {
            let _ = apply_cash_ledger_event(pool, acc.id, "LIQUIDATION", Decimal::ZERO).await;
            warn!(account_id = %acc.id, equity = %recheck.equity, maint = %recheck.maintenance_margin, "account liquidated");
        }
    }

    liquidated
}

pub async fn run_mis_squareoff(
    pool: &PgPool,
    engine: &MatchingEngine,
    exchanges: &[Exchange],
) -> usize {
    let Ok(accounts) = list_accounts(pool).await else {
        return 0;
    };
    let mut squared_off = 0usize;
    for acc in accounts {
        let Ok(pos_insts) = list_positions_with_instruments(pool, acc.id).await else {
            continue;
        };
        for (pos, inst) in pos_insts {
            if pos.product_type == ProductType::Mis
                && exchanges.contains(&inst.exchange)
                && square_off_single_position(pool, engine, &pos, &inst, "MIS_AUTO_SQOFF").await
            {
                squared_off += 1;
            }
        }
    }
    squared_off
}

pub async fn run_day_expiry(pool: &PgPool, engine: &MatchingEngine, exchanges: &[&str]) -> usize {
    let Ok(cancelled) = cancel_day_orders_for_exchanges(pool, exchanges).await else {
        return 0;
    };
    let count = cancelled.len();
    for ord in cancelled {
        let _ = engine.cancel_order(ord.symbol_id, ord.id).await;
    }
    count
}

pub async fn run_derivatives_expiry(pool: &PgPool, engine: &MatchingEngine) -> usize {
    let spots: HashMap<u32, Decimal> = engine
        .all_quotes()
        .into_iter()
        .map(|q| (q.symbol_id.0, q.ltp))
        .collect();
    settle_expired_derivatives_db(pool, &spots)
        .await
        .unwrap_or(0)
}

pub async fn run_perp_funding(pool: &PgPool, engine: &MatchingEngine) -> usize {
    let Ok(accounts) = list_accounts(pool).await else {
        return 0;
    };
    let funding_rate = Decimal::new(1, 4);
    let mut count = 0usize;
    for acc in accounts {
        let Ok(positions) = list_positions(pool, Some(acc.id)).await else {
            continue;
        };
        for pos in positions {
            if pos.product_type != ProductType::Perp || pos.net_qty == Decimal::ZERO {
                continue;
            }
            let Some(q) = engine.latest_quote(pos.symbol_id) else {
                continue;
            };
            let delta = -(pos.net_qty * q.ltp * funding_rate).round_dp(8);
            if delta != Decimal::ZERO
                && apply_cash_ledger_event(pool, acc.id, "FUNDING_RATE", delta)
                    .await
                    .is_ok()
            {
                count += 1;
            }
        }
    }
    count
}

pub async fn admin_run_lifecycle(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<LifecycleRunBody>,
) -> Result<Json<LifecycleRunResponse>, (StatusCode, String)> {
    let provided = headers
        .get("X-Admin-Key")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if provided != state.config.admin_api_key {
        return Err((
            StatusCode::FORBIDDEN,
            "invalid or missing X-Admin-Key".to_string(),
        ));
    }
    let affected = match body.task.as_str() {
        "liquidation" => run_liquidation_sweep(&state.pool, &state.engine).await,
        "mis_squareoff" => {
            run_mis_squareoff(
                &state.pool,
                &state.engine,
                &[
                    Exchange::Nse,
                    Exchange::Bse,
                    Exchange::Nfo,
                    Exchange::Nasdaq,
                    Exchange::Nyse,
                ],
            )
            .await
        }
        "day_expiry" => {
            run_day_expiry(
                &state.pool,
                &state.engine,
                &["NSE", "BSE", "NFO", "NASDAQ", "NYSE"],
            )
            .await
        }
        "derivatives_expiry" => run_derivatives_expiry(&state.pool, &state.engine).await,
        "perp_funding" => run_perp_funding(&state.pool, &state.engine).await,
        other => {
            return Err((
                StatusCode::BAD_REQUEST,
                format!("unknown lifecycle task: {other}"),
            ));
        }
    };
    Ok(Json(LifecycleRunResponse {
        task: body.task,
        affected,
    }))
}

pub fn spawn_lifecycle_daemons(pool: PgPool, engine: Arc<MatchingEngine>) {
    // Live Liquidation Daemon (2s)
    {
        let pool_liq = pool.clone();
        let engine_liq = engine.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(2));
            loop {
                ticker.tick().await;
                let _ = run_liquidation_sweep(&pool_liq, &engine_liq).await;
            }
        });
    }

    // Market Schedule & 8h Perp Funding Daemon (30s)
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(30));
        let mut fired_keys: HashSet<String> = HashSet::new();
        loop {
            ticker.tick().await;
            let now_utc = Utc::now();
            let ist = now_utc + chrono::TimeDelta::minutes(330);
            let est = now_utc - chrono::TimeDelta::hours(5);

            if ist.hour() == 15 && ist.minute() == 15 {
                let key = format!("MIS_IN_{}", ist.format("%Y-%m-%d"));
                if fired_keys.insert(key) {
                    let _ = run_mis_squareoff(
                        &pool,
                        &engine,
                        &[Exchange::Nse, Exchange::Bse, Exchange::Nfo],
                    )
                    .await;
                }
            }

            if ist.hour() == 15 && ist.minute() == 30 {
                let key = format!("EXP_IN_{}", ist.format("%Y-%m-%d"));
                if fired_keys.insert(key) {
                    let _ = run_day_expiry(&pool, &engine, &["NSE", "BSE", "NFO"]).await;
                    let _ = run_derivatives_expiry(&pool, &engine).await;
                }
            }

            if est.hour() == 15 && est.minute() == 45 {
                let key = format!("MIS_US_{}", est.format("%Y-%m-%d"));
                if fired_keys.insert(key) {
                    let _ = run_mis_squareoff(&pool, &engine, &[Exchange::Nasdaq, Exchange::Nyse])
                        .await;
                }
            }

            if est.hour() == 16 && est.minute() == 0 {
                let key = format!("EXP_US_{}", est.format("%Y-%m-%d"));
                if fired_keys.insert(key) {
                    let _ = run_day_expiry(&pool, &engine, &["NASDAQ", "NYSE"]).await;
                }
            }

            if matches!(now_utc.hour(), 0 | 8 | 16) && now_utc.minute() == 0 {
                let key = format!("FUND_{}_{}", now_utc.format("%Y-%m-%d"), now_utc.hour());
                if fired_keys.insert(key) {
                    let _ = run_perp_funding(&pool, &engine).await;
                }
            }
        }
    });
}
