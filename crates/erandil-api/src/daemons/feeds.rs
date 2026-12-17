use erandil_domain::{MarketTick, OrderBookSnapshot, SymbolId, SymbolInterner};
use erandil_engine::MatchingEngine;
use erandil_feed::{
    DynamicFeedCmd, MarketFeed,
    angelone::{AngelOneFeed, fetch_angelone_candles, sync_angelone_scrip_master},
    binance::{BinanceFeed, fetch_binance_klines, fetch_recent_1m_klines},
    catalog::{fetch_alpaca_us_catalog, fetch_binance_spot_catalog},
    india::{AngelOneConfig, SimulatedNseFeed},
    us::{AlpacaConfig, AlpacaFeed, SimulatedUsFeed, fetch_alpaca_1m_bars},
    yahoo::run_yahoo_poller,
};
use erandil_storage::{CandleAggregator, bulk_upsert_catalog, cache_quote_redis, upsert_candles_1m};
use sqlx::PgPool;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{RwLock, broadcast};
use tracing::{error, info, warn};

pub fn spawn_catalog_and_backfill(
    pool: PgPool,
    interner: Arc<SymbolInterner>,
    seeded: Vec<(SymbolId, String)>,
) {
    // Full Catalog Sync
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
                        .map(|c| {
                            (
                                c.instrument_key,
                                c.exchange,
                                c.symbol,
                                c.asset_class,
                                c.lot_size,
                                c.tick_size,
                            )
                        })
                        .collect();
                    let total = rows.len();
                    if let Ok(inserted) = bulk_upsert_catalog(&pool_b, &interner_b, &rows).await {
                        info!(total, inserted, "synced Binance Spot full catalog");
                    }
                }
            });

            let alpaca_task = tokio::spawn(async move {
                if let Some(cfg) = AlpacaConfig::from_env()
                    && let Ok(us_items) = fetch_alpaca_us_catalog(&cfg).await
                {
                    let rows: Vec<_> = us_items
                        .into_iter()
                        .map(|c| {
                            (
                                c.instrument_key,
                                c.exchange,
                                c.symbol,
                                c.asset_class,
                                c.lot_size,
                                c.tick_size,
                            )
                        })
                        .collect();
                    let total = rows.len();
                    if let Ok(inserted) = bulk_upsert_catalog(&pool_cat, &interner_cat, &rows).await
                    {
                        info!(total, inserted, "synced Alpaca US Equities full catalog");
                    }
                }
            });

            let _ = tokio::join!(binance_task, alpaca_task);
        });
    }

    // Historical 1m kline backfill (Spot + Futures Perps)
    let interner_bf = interner.clone();
    tokio::spawn(async move {
        for (symbol_id, sym) in seeded {
            if let Ok(candles) = fetch_recent_1m_klines(&sym, symbol_id, 500).await {
                let count = candles.len();
                if upsert_candles_1m(&pool, &candles).await.is_ok() {
                    info!(symbol = %sym, count, "backfilled 1m candles into TimescaleDB");
                }
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        for perp in ["BTCUSDT_PERP", "ETHUSDT_PERP"] {
            let key = format!("BINANCE:{perp}");
            if let Some(sid) = interner_bf.get_id(&key)
                && let Ok(candles) = fetch_binance_klines(perp, sid, "1m", 500, true).await
            {
                let count = candles.len();
                if upsert_candles_1m(&pool, &candles).await.is_ok() {
                    info!(symbol = %perp, count, "backfilled perp 1m candles into TimescaleDB");
                }
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    });
}

pub fn spawn_market_feeds(
    pool: PgPool,
    interner: Arc<SymbolInterner>,
    default_symbols: &[&str],
    tick_tx: broadcast::Sender<MarketTick>,
    depth_tx: broadcast::Sender<OrderBookSnapshot>,
    feed_cmd_tx: broadcast::Sender<DynamicFeedCmd>,
    yahoo_watched: Arc<RwLock<Vec<(SymbolId, String)>>>,
) {
    // Binance Spot (L1 + L2 @depth20@100ms)
    {
        let feed = BinanceFeed::new(
            default_symbols.iter().map(|s| (*s).to_string()).collect(),
            interner.clone(),
        )
        .with_commands(feed_cmd_tx.clone())
        .with_depth(depth_tx.clone());
        let tx = tick_tx.clone();
        tokio::spawn(async move {
            if let Err(e) = feed.run(tx).await {
                error!(error = %e, "BinanceFeed exited");
            }
        });
    }

    // Yahoo .NS/.BO on-demand poller
    {
        let interner_ref = interner.clone();
        let tx = tick_tx.clone();
        tokio::spawn(async move {
            run_yahoo_poller(yahoo_watched, interner_ref, tx).await;
        });
    }

    // Angel One SmartAPI (live NSE/NFO WS v2.0 + historical backfill) + Simulated NSE fallback
    if let Some(angel_cfg) = AngelOneConfig::from_env() {
        info!("ANGELONE_API_KEY detected: enabling live Angel One SmartAPI WS v2.0 + NSE historical candles");
        let interner_ao = interner.clone();
        let pool_ao = pool.clone();
        let cfg_ao = angel_cfg.clone();
        let tx_ao = tick_tx.clone();
        tokio::spawn(async move {
            let _ = sync_angelone_scrip_master().await;
            for key in [
                "NSE:NIFTY50",
                "NSE:BANKNIFTY",
                "NSE:FINNIFTY",
                "BSE:SENSEX",
                "NSE:RELIANCE",
                "NSE:TCS",
                "NSE:HDFCBANK",
            ] {
                let sid = interner_ao.intern(key);
                if let Ok(bars) = fetch_angelone_candles(&cfg_ao, key, sid, "1m", 15).await
                    && !bars.is_empty()
                {
                    let count = bars.len();
                    if let Some(last) = bars.last() {
                        let _ = tx_ao.send(MarketTick {
                            symbol_id: sid,
                            ltp: last.close,
                            bid: last.close,
                            ask: last.close,
                            bid_qty: rust_decimal::Decimal::from(100),
                            ask_qty: rust_decimal::Decimal::from(100),
                            last_qty: last.volume,
                            volume_24h: None,
                            open_interest: None,
                            timestamp: last.time,
                            ingest_ts_ns: chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0),
                        });
                        if key == "NSE:NIFTY50"
                            || key == "NSE:BANKNIFTY"
                            || key == "NSE:FINNIFTY"
                        {
                            use rust_decimal::prelude::{FromPrimitive, ToPrimitive};
                            let spot_f = last.close.to_f64().unwrap_or(25650.0);
                            let fut_key = match key {
                                "NSE:BANKNIFTY" => "NFO:BANKNIFTY_FUT",
                                "NSE:FINNIFTY" => "NFO:FINNIFTY_FUT",
                                _ => "NFO:NIFTY_FUT",
                            };
                            let fut_sid = interner_ao.intern(fut_key);
                            let fut_px = last.close + rust_decimal::Decimal::from(45);
                            let _ = tx_ao.send(MarketTick {
                                symbol_id: fut_sid,
                                ltp: fut_px,
                                bid: fut_px,
                                ask: fut_px,
                                bid_qty: rust_decimal::Decimal::from(75),
                                ask_qty: rust_decimal::Decimal::from(75),
                                last_qty: rust_decimal::Decimal::from(75),
                                volume_24h: None,
                                open_interest: Some(1250000),
                                timestamp: last.time,
                                ingest_ts_ns: chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0),
                            });
                            if key == "NSE:NIFTY50" {
                            let base_strike = ((spot_f / 50.0).round() as i32) * 50;
                            for strike in ((base_strike - 250)..=(base_strike + 250)).step_by(50) {
                                for is_call in [true, false] {
                                    let sfx = if is_call { "CE" } else { "PE" };
                                    let opt_key = format!("NFO:NIFTY26DEC{strike}{sfx}");
                                    let opt_sid = interner_ao.intern(&opt_key);
                                    let g = erandil_domain::black_scholes_greeks(
                                        spot_f,
                                        strike as f64,
                                        7.0 / 365.0,
                                        0.065,
                                        0.145,
                                        is_call,
                                    );
                                    let prem = rust_decimal::Decimal::from_f64(
                                        g.theoretical_price.max(0.5),
                                    )
                                        .unwrap_or(rust_decimal::Decimal::from(10))
                                        .round_dp(2);
                                    let _ = tx_ao.send(MarketTick {
                                        symbol_id: opt_sid,
                                        ltp: prem,
                                        bid: prem,
                                        ask: prem,
                                        bid_qty: rust_decimal::Decimal::from(75),
                                        ask_qty: rust_decimal::Decimal::from(75),
                                        last_qty: rust_decimal::Decimal::from(75),
                                        volume_24h: None,
                                        open_interest: Some(450000),
                                        timestamp: last.time,
                                        ingest_ts_ns: chrono::Utc::now()
                                            .timestamp_nanos_opt()
                                            .unwrap_or(0),
                                    });
                                }
                            }
                            }
                        }
                    }
                    if upsert_candles_1m(&pool_ao, &bars).await.is_ok() {
                        info!(symbol = %key, count, "backfilled Angel One 1m candles into TimescaleDB");
                    }
                }
            }
            let feed = AngelOneFeed::new(
                cfg_ao,
                interner_ao,
                vec![
                    "NSE:NIFTY50".to_string(),
                    "NSE:BANKNIFTY".to_string(),
                    "NSE:FINNIFTY".to_string(),
                    "BSE:SENSEX".to_string(),
                    "NSE:RELIANCE".to_string(),
                    "NSE:TCS".to_string(),
                    "NSE:HDFCBANK".to_string(),
                    "NSE:INFY".to_string(),
                    "NSE:ICICIBANK".to_string(),
                    "NSE:SBIN".to_string(),
                ],
            );
            if let Err(e) = feed.run(tx_ao).await {
                error!(error = %e, "AngelOneFeed exited");
            }
        });
    } else {
        // Simulated NSE + NFO Option Chain fallback when Angel One is not configured
        let feed = SimulatedNseFeed::new(interner.clone());
        let tx = tick_tx.clone();
        tokio::spawn(async move {
            if let Err(e) = feed.run(tx).await {
                error!(error = %e, "SimulatedNseFeed exited");
            }
        });
    }

    // Binance USD-M Perpetuals (L1 + L2 @depth20@100ms)
    {
        let perp_feed = BinanceFeed::new_futures(
            vec!["btcusdt".to_string(), "ethusdt".to_string()],
            interner.clone(),
        )
        .with_depth(depth_tx);
        let tx = tick_tx.clone();
        tokio::spawn(async move {
            if let Err(e) = perp_feed.run(tx).await {
                error!(error = %e, "BinancePerpFeed exited");
            }
        });
    }

    // Alpaca US IEX (or Simulated US fallback)
    if let Some(alpaca_cfg) = AlpacaConfig::from_env() {
        info!("APCA_API_KEY_ID detected: enabling live Alpaca IEX feed + 1m bar backfill");
        let interner_us = interner.clone();
        let cfg_bf = alpaca_cfg.clone();
        tokio::spawn(async move {
            if let Ok(candles) =
                fetch_alpaca_1m_bars(&cfg_bf, &["AAPL", "NVDA", "SPY"], &interner_us, 200).await
            {
                let count = candles.len();
                if upsert_candles_1m(&pool, &candles).await.is_ok() {
                    info!(count, "backfilled Alpaca IEX 1m bars into TimescaleDB");
                }
            }
        });

        let alpaca_feed = AlpacaFeed::new(
            alpaca_cfg,
            vec!["AAPL".to_string(), "NVDA".to_string(), "SPY".to_string()],
            interner,
        )
        .with_commands(feed_cmd_tx);
        tokio::spawn(async move {
            if let Err(e) = alpaca_feed.run(tick_tx).await {
                error!(error = %e, "AlpacaFeed exited");
            }
        });
    } else {
        let us_feed = SimulatedUsFeed::new(interner);
        tokio::spawn(async move {
            if let Err(e) = us_feed.run(tick_tx).await {
                error!(error = %e, "SimulatedUsFeed exited");
            }
        });
    }
}

pub fn spawn_tick_dispatchers(
    engine: Arc<MatchingEngine>,
    candle_agg: Arc<CandleAggregator>,
    tick_tx: broadcast::Sender<MarketTick>,
    depth_tx: broadcast::Sender<OrderBookSnapshot>,
    mut redis_conn: redis::aio::ConnectionManager,
) {
    // Hot-path tick dispatcher
    {
        let mut rx = tick_tx.subscribe();
        let engine_ref = engine.clone();
        tokio::spawn(async move {
            loop {
                match rx.recv().await {
                    Ok(tick) => {
                        candle_agg.on_tick(&tick);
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

    // L2 depth snapshot dispatcher
    {
        let mut drx = depth_tx.subscribe();
        let engine_ref = engine.clone();
        tokio::spawn(async move {
            loop {
                match drx.recv().await {
                    Ok(snap) => engine_ref.on_depth(snap),
                    Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        });
    }

    // Async Redis L1 quote cache writer
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_millis(250));
        loop {
            ticker.tick().await;
            for tick in engine.all_quotes() {
                if let Err(e) = cache_quote_redis(&mut redis_conn, &tick).await {
                    warn!(error = %e, "redis quote cache error");
                    break;
                }
            }
        }
    });
}
