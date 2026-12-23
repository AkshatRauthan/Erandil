mod config;
mod daemons;
mod middleware;
mod modules;
mod openapi;
mod routes;
mod services;
mod state;
mod ws;
mod ws_dev;

use config::AppConfig;
use daemons::{
    feeds::{spawn_catalog_and_backfill, spawn_market_feeds, spawn_tick_dispatchers},
    lifecycle::spawn_lifecycle_daemons,
    settlement::spawn_settlement_and_audit,
};
use dashmap::DashMap;
use erandil_domain::{MarketTick, OrderBookSnapshot, SymbolId, SymbolInterner};
use erandil_engine::MatchingEngine;
use erandil_feed::DynamicFeedCmd;
use erandil_storage::{
    CandleAggregator, connect_postgres, connect_redis, ensure_demo_account, get_instrument,
    list_all_open_orders, seed_crypto_instruments, seed_indian_instruments,
    seed_us_and_perp_instruments, sync_interner_from_db,
};
use routes::build_router;
use state::AppState;
use std::sync::Arc;
use tokio::sync::{RwLock, broadcast};
use tracing::info;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let _ = dotenvy::dotenv();

    let config = Arc::new(AppConfig::from_env()?);
    let metrics_handle = erandil_telemetry::init_telemetry()?;

    let pool = connect_postgres(&config.database_url).await?;
    sqlx::raw_sql(include_str!("../../../migrations/0008_journal_backtest_alerts_challenges.sql"))
        .execute(&pool)
        .await?;
    sqlx::raw_sql(include_str!("../../../migrations/0009_strategy_runner_dev_api_webhooks.sql"))
        .execute(&pool)
        .await?;
    sqlx::raw_sql(include_str!("../../../migrations/0010_rms_rules_and_kill_switch.sql"))
        .execute(&pool)
        .await?;
    sqlx::raw_sql(include_str!("../../../migrations/0011_timescale_opt_and_durable_state.sql"))
        .execute(&pool)
        .await?;
    sqlx::raw_sql(include_str!("../../../migrations/0012_ai_coaching_reports.sql"))
        .execute(&pool)
        .await?;
    sqlx::raw_sql(include_str!("../../../migrations/0013_dev_api_rbac_hardening.sql"))
        .execute(&pool)
        .await?;
    sqlx::raw_sql(include_str!("../../../migrations/0014_verified_track_records.sql"))
        .execute(&pool)
        .await?;
    sqlx::raw_sql(include_str!("../../../migrations/0015_prop_challenges.sql"))
        .execute(&pool)
        .await?;
    let redis_conn = connect_redis(&config.redis_url).await?;
    info!("connected to native PostgreSQL/TimescaleDB and Redis");

    let demo_acc = ensure_demo_account(&pool).await?;
    info!(account_id = %demo_acc.id, cash = %demo_acc.available_cash, "paper trading account ready");

    let interner = Arc::new(SymbolInterner::new());
    let synced_count = sync_interner_from_db(&pool, &interner).await?;
    info!(count = synced_count, "synced SymbolInterner from Postgres");

    let engine = Arc::new(MatchingEngine::new());
    let replay_engine = Arc::new(MatchingEngine::new());

    if let Ok(open_orders) = list_all_open_orders(&pool).await {
        let mut restored = 0usize;
        for ord in open_orders {
            if let Ok(Some(inst)) = get_instrument(&pool, ord.symbol_id).await {
                engine.register_instrument(ord.symbol_id, inst.exchange, inst.asset_class);
            }
            if engine.rehydrate_resting_order(ord).await.is_ok() {
                restored += 1;
            }
        }
        if restored > 0 {
            info!(count = restored, "rehydrated resting open orders from PostgreSQL");
        }
    }

    let default_symbols = ["btcusdt", "ethusdt", "solusdt", "bnbusdt"];
    let seeded = seed_crypto_instruments(&pool, &interner, &default_symbols).await?;
    info!(count = seeded.len(), "seeded Binance Spot instruments");
    let india_count = seed_indian_instruments(&pool, &interner).await?;
    info!(count = india_count, "seeded Indian NSE/NFO instruments & option chain");
    let us_perp_count = seed_us_and_perp_instruments(&pool, &interner).await?;
    info!(count = us_perp_count, "seeded US Equities & Crypto Perpetuals");

    let candle_agg = Arc::new(CandleAggregator::new());
    let (tick_tx, _) = broadcast::channel::<MarketTick>(4096);
    let (depth_tx, _) = broadcast::channel::<OrderBookSnapshot>(2048);
    let (replay_tick_tx, _) = broadcast::channel::<MarketTick>(4096);
    let (feed_cmd_tx, _) = broadcast::channel::<DynamicFeedCmd>(512);
    let yahoo_watched = Arc::new(RwLock::new(Vec::<(SymbolId, String)>::new()));
    let pending_brackets = Arc::new(DashMap::new());

    spawn_catalog_and_backfill(pool.clone(), interner.clone(), seeded);
    spawn_market_feeds(
        pool.clone(),
        interner.clone(),
        &default_symbols,
        tick_tx.clone(),
        depth_tx.clone(),
        feed_cmd_tx.clone(),
        yahoo_watched.clone(),
    );
    spawn_tick_dispatchers(
        engine.clone(),
        candle_agg.clone(),
        tick_tx.clone(),
        depth_tx,
        redis_conn.clone(),
    );
    spawn_settlement_and_audit(
        pool.clone(),
        engine.clone(),
        replay_engine.clone(),
        replay_tick_tx.clone(),
        pending_brackets.clone(),
        candle_agg,
        redis_conn.clone(),
    );
    spawn_lifecycle_daemons(pool.clone(), engine.clone());

    let (webhook_tx, webhook_rx) = tokio::sync::broadcast::channel::<services::webhook_dispatcher::WebhookEvent>(512);
    let (dev_ws_tx, _) = tokio::sync::broadcast::channel::<services::order_queue::DevStreamEvent>(1024);
    services::webhook_dispatcher::spawn_webhook_dispatcher(pool.clone(), webhook_rx);
    let order_queue_tx = services::order_queue::spawn_order_queue_worker(
        pool.clone(),
        engine.clone(),
        replay_engine.clone(),
        webhook_tx.clone(),
        dev_ws_tx.clone(),
    );
    services::strategy_runner::spawn_strategy_runner(
        pool.clone(),
        interner.clone(),
        tick_tx.subscribe(),
        order_queue_tx.clone(),
        webhook_tx.clone(),
        dev_ws_tx.clone(),
    );

    let state = AppState {
        config: config.clone(),
        metrics_handle: Arc::new(metrics_handle),
        pool,
        redis: redis_conn,
        interner,
        engine,
        replay_engine,
        tick_tx,
        replay_tick_tx,
        replay_sessions: Arc::new(DashMap::new()),
        order_rate_limits: Arc::new(DashMap::new()),
        auth_rate_limits: Arc::new(DashMap::new()),
        pending_brackets,
        feed_cmd_tx,
        yahoo_watched,
        order_queue_tx,
        webhook_tx,
        dev_ws_tx,
    };

    crate::daemons::fx::spawn_fx_daemon(state.pool.clone(), state.redis.clone());
    crate::modules::markets_intel::handlers::spawn_markets_cache_warmer(state.clone());

    let listener = tokio::net::TcpListener::bind(&config.bind_addr).await?;
    info!(bind_addr = %config.bind_addr, "erandil-api listening");
    axum::serve(listener, build_router(state)).await?;
    Ok(())
}
