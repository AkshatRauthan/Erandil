mod daemons;
mod routes;
mod state;
mod ws;

use axum::{
    Router,
    routing::{delete, get, patch, post},
};
use chrono::Utc;
use dashmap::DashMap;
use erandil_domain::{
    MarketTick, Order, OrderStatus, PlaceOrderRequest, SymbolId, SymbolInterner, TimeInForce,
};
use erandil_engine::{EngineEvent, ExecutionOutcome, MatchingEngine};
use erandil_feed::{
    DynamicFeedCmd, MarketFeed,
    binance::{BinanceFeed, fetch_recent_1m_klines},
    catalog::{fetch_alpaca_us_catalog, fetch_binance_spot_catalog},
    india::SimulatedNseFeed,
    us::{AlpacaConfig, AlpacaFeed, SimulatedUsFeed, fetch_alpaca_1m_bars},
    yahoo::run_yahoo_poller,
};
use erandil_rms::pre_trade_check;
use erandil_storage::{
    CandleAggregator, audit_account_invariant, bulk_upsert_catalog, cache_quote_redis,
    cancel_oco_siblings_db, cancel_order_db, connect_postgres, connect_redis, ensure_demo_account,
    get_account, get_instrument, get_position_qty, list_accounts, list_active_gtt_rules,
    list_all_open_orders, mark_gtt_triggered, reserve_order_margin, seed_crypto_instruments,
    seed_indian_instruments, seed_us_and_perp_instruments, settle_fill, sync_interner_from_db,
    upsert_candles_1m,
};
use rust_decimal::Decimal;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{RwLock, broadcast};
use tower_http::cors::CorsLayer;
use tracing::{error, info, warn};
use uuid::Uuid;

use crate::daemons::lifecycle::{admin_run_lifecycle, spawn_lifecycle_daemons};
use crate::routes::{
    auth::{
        auth_login, auth_logout, auth_me, auth_refresh, auth_register, auth_send_otp,
        auth_totp_disable, auth_totp_enable, auth_totp_setup, auth_verify_otp,
    },
    health,
    market::{
        control_replay, get_candles, get_option_chain, list_instruments, list_quotes, list_replays,
        resolve_instrument_handler, search_instruments_handler, start_replay,
        subscribe_symbol_handler, unsubscribe_symbol_handler,
    },
    metrics_endpoint,
    orders::{
        cancel_all_orders, cancel_gtt_handler, cancel_order, create_gtt_handler,
        execute_basket_order, get_orders, list_gtt_handler, modify_order, place_order,
        spawn_bracket_or_cover_legs,
    },
    positions::{
        exit_positions, get_accounts, get_fills, get_ledger, get_positions, reset_account_handler,
        reverse_position,
    },
};
use crate::state::AppState;
use crate::ws::ws_stream;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let _ = dotenvy::dotenv();
    let metrics_handle = erandil_telemetry::init_telemetry()?;

    let database_url = std::env::var("DATABASE_URL")?;
    let redis_url =
        std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1:6379".to_string());
    let bind_addr =
        std::env::var("ERANDIL_BIND").unwrap_or_else(|_| "0.0.0.0:8080".to_string());

    let pool = connect_postgres(&database_url).await?;
    let mut redis_conn = connect_redis(&redis_url).await?;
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

    let candle_agg = Arc::new(CandleAggregator::new());
    let (tick_tx, _) = broadcast::channel::<MarketTick>(4096);
    let (replay_tick_tx, _) = broadcast::channel::<MarketTick>(4096);
    let (feed_cmd_tx, _) = broadcast::channel::<DynamicFeedCmd>(512);
    let yahoo_watched = Arc::new(RwLock::new(Vec::<(SymbolId, String)>::new()));
    let replay_sessions = Arc::new(DashMap::new());

    let default_symbols = ["btcusdt", "ethusdt", "solusdt", "bnbusdt"];
    let seeded = seed_crypto_instruments(&pool, &interner, &default_symbols).await?;
    info!(count = seeded.len(), "seeded Binance Spot instruments");

    let india_count = seed_indian_instruments(&pool, &interner).await?;
    info!(count = india_count, "seeded Indian NSE/NFO instruments & option chain");

    let us_perp_count = seed_us_and_perp_instruments(&pool, &interner).await?;
    info!(count = us_perp_count, "seeded US Equities & Crypto Perpetuals");

    // Background Full Catalog Sync
    {
        let pool_cat = pool.clone();
        let interner_cat = interner.clone();
        tokio::spawn(async move {
            let pool_b = pool_cat.clone();
            let interner_b = interner_cat.clone();
            let binance_task = tokio::spawn(async move {
                if let Ok(binance_items) = fetch_binance_spot_catalog().await {
                    let rows: Vec<_> = binance_items
                        .into_iter()
                        .map(|c| (c.instrument_key, c.exchange, c.symbol, c.asset_class, c.lot_size, c.tick_size))
                        .collect();
                    let total = rows.len();
                    if let Ok(inserted) = bulk_upsert_catalog(&pool_b, &interner_b, &rows).await {
                        info!(total, inserted, "synced Binance Spot full catalog");
                    }
                }
            });

            let alpaca_task = tokio::spawn(async move {
                if let Some(cfg) = AlpacaConfig::from_env()
                    && let Ok(us_items) = fetch_alpaca_us_catalog(&cfg).await {
                        let rows: Vec<_> = us_items
                            .into_iter()
                            .map(|c| (c.instrument_key, c.exchange, c.symbol, c.asset_class, c.lot_size, c.tick_size))
                            .collect();
                        let total = rows.len();
                        if let Ok(inserted) = bulk_upsert_catalog(&pool_cat, &interner_cat, &rows).await {
                            info!(total, inserted, "synced Alpaca US Equities full catalog");
                        }
                    }
            });

            let _ = tokio::join!(binance_task, alpaca_task);
        });
    }

    // Historical 1m kline backfill
    {
        let pool_bf = pool.clone();
        let seeded_bf = seeded.clone();
        tokio::spawn(async move {
            for (symbol_id, sym) in seeded_bf {
                if let Ok(candles) = fetch_recent_1m_klines(&sym, symbol_id, 200).await {
                    let count = candles.len();
                    if upsert_candles_1m(&pool_bf, &candles).await.is_ok() {
                        info!(symbol = %sym, count, "backfilled 1m candles into TimescaleDB");
                    }
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        });
    }

    // Market Feeds
    {
        let feed = BinanceFeed::new(
            default_symbols.iter().map(|s| s.to_string()).collect(),
            interner.clone(),
        )
        .with_commands(feed_cmd_tx.clone());
        let tx = tick_tx.clone();
        tokio::spawn(async move {
            if let Err(e) = feed.run(tx).await {
                error!(error = %e, "BinanceFeed exited");
            }
        });
    }

    {
        let watched_ref = yahoo_watched.clone();
        let interner_ref = interner.clone();
        let tx = tick_tx.clone();
        tokio::spawn(async move {
            run_yahoo_poller(watched_ref, interner_ref, tx).await;
        });
    }

    {
        let feed = SimulatedNseFeed::new(interner.clone());
        let tx = tick_tx.clone();
        tokio::spawn(async move {
            if let Err(e) = feed.run(tx).await {
                error!(error = %e, "SimulatedNseFeed exited");
            }
        });
    }

    {
        let perp_feed = BinanceFeed::new_futures(
            vec!["btcusdt".to_string(), "ethusdt".to_string()],
            interner.clone(),
        );
        let tx = tick_tx.clone();
        tokio::spawn(async move {
            if let Err(e) = perp_feed.run(tx).await {
                error!(error = %e, "BinancePerpFeed exited");
            }
        });

        if let Some(alpaca_cfg) = AlpacaConfig::from_env() {
            info!("APCA_API_KEY_ID detected: enabling live Alpaca IEX feed + 1m bar backfill");
            let pool_us = pool.clone();
            let interner_us = interner.clone();
            let cfg_bf = alpaca_cfg.clone();
            tokio::spawn(async move {
                if let Ok(candles) = fetch_alpaca_1m_bars(&cfg_bf, &["AAPL", "NVDA", "SPY"], &interner_us, 200).await {
                    let count = candles.len();
                    if upsert_candles_1m(&pool_us, &candles).await.is_ok() {
                        info!(count, "backfilled Alpaca IEX 1m bars into TimescaleDB");
                    }
                }
            });

            let alpaca_feed = AlpacaFeed::new(
                alpaca_cfg,
                vec!["AAPL".to_string(), "NVDA".to_string(), "SPY".to_string()],
                interner.clone(),
            )
            .with_commands(feed_cmd_tx.clone());
            let tx_us = tick_tx.clone();
            tokio::spawn(async move {
                if let Err(e) = alpaca_feed.run(tx_us).await {
                    error!(error = %e, "AlpacaFeed exited");
                }
            });
        } else {
            let us_feed = SimulatedUsFeed::new(interner.clone());
            let tx_us = tick_tx.clone();
            tokio::spawn(async move {
                if let Err(e) = us_feed.run(tx_us).await {
                    error!(error = %e, "SimulatedUsFeed exited");
                }
            });
        }
    }

    // Hot-path tick dispatcher
    {
        let mut rx = tick_tx.subscribe();
        let engine_ref = engine.clone();
        let agg_ref = candle_agg.clone();
        tokio::spawn(async move {
            loop {
                match rx.recv().await {
                    Ok(tick) => {
                        agg_ref.on_tick(&tick);
                        engine_ref.on_tick(tick);
                    }
                    Err(broadcast::error::RecvError::Lagged(skipped)) => {
                        warn!(skipped, "engine dispatcher lagged on tick broadcast");
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        });
    }

    // Async Redis L1 quote cache writer
    {
        let engine_redis = engine.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_millis(250));
            loop {
                ticker.tick().await;
                for tick in engine_redis.all_quotes() {
                    if let Err(e) = cache_quote_redis(&mut redis_conn, &tick).await {
                        warn!(error = %e, "redis quote cache error");
                        break;
                    }
                }
            }
        });
    }

    // Replay tick dispatcher + settlement listener
    {
        let mut r_rx = replay_tick_tx.subscribe();
        let r_eng = replay_engine.clone();
        tokio::spawn(async move {
            while let Ok(tick) = r_rx.recv().await {
                r_eng.on_tick(tick);
            }
        });

        let mut r_ev_rx = replay_engine.subscribe_events();
        let pool_r = pool.clone();
        tokio::spawn(async move {
            while let Ok(ev) = r_ev_rx.recv().await {
                if let EngineEvent::OrderFilled { order, fill }
                | EngineEvent::OrderPartiallyFilled { order, fill } = ev
                    && let Err(e) = settle_fill(&pool_r, &order, &fill).await {
                        error!(order_id = %order.id, error = %e, "failed to settle replay fill");
                    }
            }
        });
    }

    let pending_brackets = Arc::new(DashMap::<Uuid, (Option<Decimal>, Option<Decimal>)>::new());

    // Resting order settlement + OCO cancellation + Bracket leg spawn
    {
        let mut ev_rx = engine.subscribe_events();
        let pool_settle = pool.clone();
        let engine_settle = engine.clone();
        let pending_brackets_settle = pending_brackets.clone();
        tokio::spawn(async move {
            while let Ok(ev) = ev_rx.recv().await {
                if let EngineEvent::OrderFilled { order, fill }
                | EngineEvent::OrderPartiallyFilled { order, fill } = ev
                {
                    if let Err(e) = settle_fill(&pool_settle, &order, &fill).await {
                        error!(order_id = %order.id, error = %e, "failed to settle resting fill");
                    } else {
                        metrics::counter!("erandil_fills_executed_total").increment(1);
                        if order.status == OrderStatus::Filled {
                            if let Some((_, (tgt, sl))) = pending_brackets_settle.remove(&order.id)
                            {
                                let _ = spawn_bracket_or_cover_legs(
                                    &pool_settle,
                                    &engine_settle,
                                    &order,
                                    tgt,
                                    sl,
                                )
                                .await;
                            }
                            if let Some(oco_id) = order.oco_group_id
                                && let Ok(cancelled) =
                                    cancel_oco_siblings_db(&pool_settle, oco_id, order.id).await
                                {
                                    for sib in cancelled {
                                        let _ =
                                            engine_settle.cancel_order(sib.symbol_id, sib.id).await;
                                    }
                                }
                        }
                    }
                }
            }
        });
    }

    // GTT Rule Evaluator (1s)
    {
        let pool_gtt = pool.clone();
        let engine_gtt = engine.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(1));
            loop {
                ticker.tick().await;
                let Ok(rules) = list_active_gtt_rules(&pool_gtt).await else {
                    continue;
                };
                for rule in rules {
                    let Some(tick) = engine_gtt.latest_quote(rule.symbol_id) else {
                        continue;
                    };
                    let hit = match rule.trigger_direction.as_str() {
                        "ABOVE" => tick.ltp >= rule.trigger_price,
                        "BELOW" => tick.ltp <= rule.trigger_price,
                        _ => false,
                    };
                    if !hit {
                        continue;
                    }
                    let Ok(Some(acc)) = get_account(&pool_gtt, rule.account_id).await else {
                        continue;
                    };
                    let Ok(Some(inst)) = get_instrument(&pool_gtt, rule.symbol_id).await else {
                        continue;
                    };
                    let pos_qty = get_position_qty(
                        &pool_gtt,
                        rule.account_id,
                        rule.symbol_id,
                        rule.product_type,
                    )
                    .await
                    .unwrap_or(Decimal::ZERO);
                    let idemp = Uuid::new_v4();
                    let req = PlaceOrderRequest {
                        account_id: rule.account_id,
                        symbol_id: rule.symbol_id,
                        idempotency_key: idemp,
                        side: rule.side,
                        order_type: rule.order_type,
                        product_type: rule.product_type,
                        qty: rule.qty,
                        limit_price: rule.limit_price,
                        trigger_price: None,
                        time_in_force: TimeInForce::Day,
                        post_only: false,
                        reduce_only: false,
                        trail_offset: None,
                        trail_is_percent: false,
                        disclosed_qty: None,
                    };
                    let Ok(reserved) = pre_trade_check(
                        &req,
                        &inst,
                        Some(&tick),
                        acc.available_cash,
                        pos_qty,
                        Utc::now(),
                    ) else {
                        continue;
                    };
                    let now = Utc::now();
                    let ord = Order {
                        id: Uuid::new_v4(),
                        account_id: rule.account_id,
                        symbol_id: rule.symbol_id,
                        idempotency_key: idemp,
                        side: rule.side,
                        order_type: rule.order_type,
                        product_type: rule.product_type,
                        qty: rule.qty,
                        filled_qty: Decimal::ZERO,
                        limit_price: rule.limit_price,
                        trigger_price: None,
                        avg_fill_price: None,
                        time_in_force: TimeInForce::Day,
                        post_only: false,
                        reduce_only: false,
                        trail_offset: None,
                        trail_is_percent: false,
                        high_water_mark: None,
                        disclosed_qty: None,
                        parent_order_id: None,
                        oco_group_id: None,
                        leg_role: Some("GTT_TRIGGERED".to_string()),
                        status: OrderStatus::Open,
                        reject_reason: None,
                        created_at: now,
                        updated_at: now,
                    };
                    if reserve_order_margin(&pool_gtt, &ord, reserved).await.is_ok() {
                        match engine_gtt.submit_order(ord.clone()).await {
                            Ok(ExecutionOutcome::Filled { order: filled, fill })
                            | Ok(ExecutionOutcome::PartiallyFilled { order: filled, fill }) => {
                                let _ = settle_fill(&pool_gtt, &filled, &fill).await;
                                let _ = mark_gtt_triggered(&pool_gtt, rule.id, Some(filled.id)).await;
                            }
                            Ok(ExecutionOutcome::Opened { order: opened }) => {
                                let _ = mark_gtt_triggered(&pool_gtt, rule.id, Some(opened.id)).await;
                            }
                            _ => {
                                let _ = cancel_order_db(&pool_gtt, ord.id).await;
                            }
                        }
                    }
                }
            }
        });
    }

    spawn_lifecycle_daemons(pool.clone(), engine.clone());

    // Ledger Invariant Auditor (15s)
    {
        let pool_audit = pool.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(15));
            loop {
                ticker.tick().await;
                if let Ok(accounts) = list_accounts(&pool_audit).await {
                    for acc in accounts {
                        if let Ok(diff) = audit_account_invariant(&pool_audit, acc.id).await {
                            metrics::gauge!(
                                "erandil_ledger_invariant_discrepancy",
                                "account_id" => acc.id.to_string()
                            )
                            .set(diff.to_string().parse::<f64>().unwrap_or(0.0));
                            if diff > Decimal::ZERO {
                                error!(account_id = %acc.id, %diff, "P0 LEDGER INVARIANT VIOLATION");
                            }
                        }
                    }
                }
            }
        });
    }

    // Cold-path 1m candle batch writer (3s)
    {
        let pool_flush = pool.clone();
        let agg_flush = candle_agg.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(3));
            loop {
                ticker.tick().await;
                let batch = agg_flush.snapshot_all();
                if let Err(e) = upsert_candles_1m(&pool_flush, &batch).await {
                    warn!(error = %e, "failed to flush 1m candle batch");
                }
            }
        });
    }

    let jwt_secret = std::env::var("ERANDIL_JWT_SECRET")
        .unwrap_or_else(|_| "erandil-dev-jwt-secret-change-in-prod".to_string());

    let state = AppState {
        metrics_handle: Arc::new(metrics_handle),
        pool,
        interner,
        engine,
        replay_engine,
        tick_tx,
        replay_tick_tx,
        replay_sessions,
        order_rate_limits: Arc::new(DashMap::new()),
        pending_brackets,
        feed_cmd_tx,
        yahoo_watched,
        jwt_secret,
    };

    let app = Router::new()
        .route("/health", get(health))
        .route("/metrics", get(metrics_endpoint))
        .route("/api/v1/auth/register", post(auth_register))
        .route("/api/v1/auth/otp/send", post(auth_send_otp))
        .route("/api/v1/auth/otp/verify", post(auth_verify_otp))
        .route("/api/v1/auth/login", post(auth_login))
        .route("/api/v1/auth/refresh", post(auth_refresh))
        .route("/api/v1/auth/logout", post(auth_logout))
        .route("/api/v1/auth/me", get(auth_me))
        .route("/api/v1/auth/mfa/totp/setup", post(auth_totp_setup))
        .route("/api/v1/auth/mfa/totp/enable", post(auth_totp_enable))
        .route("/api/v1/auth/mfa/totp/disable", post(auth_totp_disable))
        .route("/api/v1/instruments", get(list_instruments))
        .route("/api/v1/instruments/search", get(search_instruments_handler))
        .route("/api/v1/instruments/resolve", post(resolve_instrument_handler))
        .route(
            "/api/v1/symbols/{symbol_id}/subscribe",
            post(subscribe_symbol_handler).delete(unsubscribe_symbol_handler),
        )
        .route("/api/v1/quotes", get(list_quotes))
        .route("/api/v1/candles", get(get_candles))
        .route("/api/v1/option-chain", get(get_option_chain))
        .route("/api/v1/accounts", get(get_accounts))
        .route("/api/v1/accounts/{id}/reset", post(reset_account_handler))
        .route("/api/v1/replay/sessions", post(start_replay).get(list_replays))
        .route("/api/v1/replay/sessions/{id}", patch(control_replay))
        .route("/api/v1/orders", post(place_order).get(get_orders).delete(cancel_all_orders))
        .route("/api/v1/orders/basket", post(execute_basket_order))
        .route("/api/v1/orders/{id}", patch(modify_order).delete(cancel_order))
        .route("/api/v1/gtt", post(create_gtt_handler).get(list_gtt_handler))
        .route("/api/v1/gtt/{id}", delete(cancel_gtt_handler))
        .route("/api/v1/fills", get(get_fills))
        .route("/api/v1/positions", get(get_positions))
        .route("/api/v1/positions/exit", post(exit_positions))
        .route("/api/v1/positions/reverse", post(reverse_position))
        .route("/api/v1/admin/lifecycle/run", post(admin_run_lifecycle))
        .route("/api/v1/ledger/{account_id}", get(get_ledger))
        .route("/ws/stream", get(ws_stream))
        .layer(CorsLayer::permissive())
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(&bind_addr).await?;
    info!(%bind_addr, "erandil-api listening");
    axum::serve(listener, app).await?;
    Ok(())
}
