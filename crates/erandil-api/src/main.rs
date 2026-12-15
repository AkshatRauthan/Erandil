use axum::{
    Json, Router,
    extract::{
        Query, State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::StatusCode,
    response::IntoResponse,
    routing::get,
};
use erandil_domain::{Candle, MarketTick, SymbolId, SymbolInterner};
use erandil_engine::MatchingEngine;
use erandil_feed::{MarketFeed, binance::{BinanceFeed, fetch_recent_1m_klines}};
use erandil_storage::{
    CandleAggregator, cache_quote_redis, connect_postgres, connect_redis, query_candles,
    seed_crypto_instruments, upsert_candles_1m,
};
use futures_util::{SinkExt, StreamExt};
use metrics_exporter_prometheus::PrometheusHandle;
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::broadcast;
use tower_http::cors::CorsLayer;
use tracing::{error, info, warn};

#[derive(Clone)]
struct AppState {
    metrics_handle: Arc<PrometheusHandle>,
    pool: PgPool,
    interner: Arc<SymbolInterner>,
    engine: Arc<MatchingEngine>,
    tick_tx: broadcast::Sender<MarketTick>,
}

#[derive(Serialize)]
struct HealthResponse {
    status: &'static str,
    service: &'static str,
    version: &'static str,
}

#[derive(Serialize)]
struct InstrumentItem {
    symbol_id: u32,
    instrument_key: String,
}

#[derive(Deserialize)]
struct CandleQuery {
    symbol_id: u32,
    #[serde(default = "default_interval")]
    interval: String,
    #[serde(default = "default_limit")]
    limit: i64,
}

fn default_interval() -> String {
    "1m".to_string()
}

fn default_limit() -> i64 {
    100
}

#[derive(Deserialize)]
struct WsClientCmd {
    op: String,
    #[serde(default)]
    symbols: Vec<String>,
}

#[derive(Serialize)]
struct WsTickBatch<'a> {
    #[serde(rename = "type")]
    msg_type: &'static str,
    data: Vec<&'a MarketTick>,
}

async fn health() -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        service: "erandil-api",
        version: env!("CARGO_PKG_VERSION"),
    })
}

async fn metrics_endpoint(State(state): State<AppState>) -> String {
    state.metrics_handle.render()
}

async fn list_instruments(State(state): State<AppState>) -> Json<Vec<InstrumentItem>> {
    let mut items: Vec<InstrumentItem> = state
        .interner
        .list_all()
        .into_iter()
        .map(|(id, key)| InstrumentItem {
            symbol_id: id.0,
            instrument_key: key,
        })
        .collect();
    items.sort_by_key(|i| i.symbol_id);
    Json(items)
}

async fn list_quotes(State(state): State<AppState>) -> Json<Vec<MarketTick>> {
    let mut quotes = state.engine.all_quotes();
    quotes.sort_by_key(|q| q.symbol_id.0);
    Json(quotes)
}

async fn get_candles(
    State(state): State<AppState>,
    Query(q): Query<CandleQuery>,
) -> Result<Json<Vec<Candle>>, (StatusCode, String)> {
    query_candles(&state.pool, SymbolId(q.symbol_id), &q.interval, q.limit)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

async fn ws_stream(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_ws_client(socket, state))
}

/// Edge-conflated (50ms latest-wins) WebSocket fan-out per connected terminal.
async fn handle_ws_client(socket: WebSocket, state: AppState) {
    metrics::gauge!("erandil_ws_active_connections").increment(1.0);
    let (mut sender, mut receiver) = socket.split();
    let mut tick_rx = state.tick_tx.subscribe();

    let mut subscribed: Option<HashSet<SymbolId>> = None;
    let mut conflated: HashMap<SymbolId, MarketTick> = HashMap::new();
    let mut flush_interval = tokio::time::interval(Duration::from_millis(50));

    loop {
        tokio::select! {
            _ = flush_interval.tick() => {
                if !conflated.is_empty() {
                    let batch = WsTickBatch {
                        msg_type: "ticks",
                        data: conflated.values().collect(),
                    };
                    if let Ok(json) = serde_json::to_string(&batch) {
                        if sender.send(Message::Text(json.into())).await.is_err() {
                            break;
                        }
                    }
                    metrics::counter!("erandil_ws_conflated_frames_total").increment(1);
                    conflated.clear();
                }
            }
            tick_res = tick_rx.recv() => {
                match tick_res {
                    Ok(tick) => {
                        let allowed = subscribed
                            .as_ref()
                            .is_none_or(|set| set.contains(&tick.symbol_id));
                        if allowed {
                            conflated.insert(tick.symbol_id, tick);
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(skipped)) => {
                        metrics::counter!("erandil_ws_lagged_ticks_total").increment(skipped);
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            cmd_res = receiver.next() => {
                match cmd_res {
                    Some(Ok(Message::Text(text))) => {
                        if let Ok(cmd) = serde_json::from_str::<WsClientCmd>(&text) {
                            match cmd.op.as_str() {
                                "subscribe" => {
                                    let set = subscribed.get_or_insert_with(HashSet::new);
                                    for sym in cmd.symbols {
                                        set.insert(state.interner.intern(&sym));
                                    }
                                }
                                "unsubscribe" => {
                                    if let Some(set) = subscribed.as_mut() {
                                        for sym in cmd.symbols {
                                            set.remove(&state.interner.intern(&sym));
                                        }
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(_)) => break,
                    _ => {}
                }
            }
        }
    }

    metrics::gauge!("erandil_ws_active_connections").decrement(1.0);
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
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

    let interner = Arc::new(SymbolInterner::new());
    let engine = Arc::new(MatchingEngine::new());
    let candle_agg = Arc::new(CandleAggregator::new());
    let (tick_tx, _) = broadcast::channel::<MarketTick>(4096);

    let default_symbols = ["btcusdt", "ethusdt", "solusdt", "bnbusdt"];
    let seeded = seed_crypto_instruments(&pool, &interner, &default_symbols).await?;
    info!(count = seeded.len(), "seeded Binance Spot instruments");

    // Stage 1: Background historical 1m kline backfill into TimescaleDB
    {
        let pool_bf = pool.clone();
        let seeded_bf = seeded.clone();
        tokio::spawn(async move {
            for (symbol_id, sym) in seeded_bf {
                match fetch_recent_1m_klines(&sym, symbol_id, 200).await {
                    Ok(candles) => {
                        let count = candles.len();
                        if let Err(e) = upsert_candles_1m(&pool_bf, &candles).await {
                            warn!(symbol = %sym, error = %e, "failed to store backfilled candles");
                        } else {
                            info!(symbol = %sym, count, "backfilled 1m candles into TimescaleDB");
                        }
                    }
                    Err(e) => warn!(symbol = %sym, error = %e, "failed to fetch historical klines"),
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        });
    }

    // Stage 1: Live 24/7 Binance public WebSocket feed
    {
        let feed = BinanceFeed::new(
            default_symbols.iter().map(|s| s.to_string()).collect(),
            interner.clone(),
        );
        let tx = tick_tx.clone();
        tokio::spawn(async move {
            if let Err(e) = feed.run(tx).await {
                error!(error = %e, "BinanceFeed exited");
            }
        });
    }

    // Hot-path tick dispatcher: Engine + CandleAggregator + Redis L1 cache
    {
        let mut rx = tick_tx.subscribe();
        let engine_ref = engine.clone();
        let agg_ref = candle_agg.clone();
        tokio::spawn(async move {
            loop {
                match rx.recv().await {
                    Ok(tick) => {
                        agg_ref.on_tick(&tick);
                        engine_ref.on_tick(tick.clone());
                        if let Err(e) = cache_quote_redis(&mut redis_conn, &tick).await {
                            warn!(error = %e, "redis quote cache error");
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(skipped)) => {
                        warn!(skipped, "engine dispatcher lagged on tick broadcast");
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        });
    }

    // Cold-path batch writer: flush 1m candles to TimescaleDB every 3 seconds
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

    let state = AppState {
        metrics_handle: Arc::new(metrics_handle),
        pool,
        interner,
        engine,
        tick_tx,
    };

    let app = Router::new()
        .route("/health", get(health))
        .route("/metrics", get(metrics_endpoint))
        .route("/api/v1/instruments", get(list_instruments))
        .route("/api/v1/quotes", get(list_quotes))
        .route("/api/v1/candles", get(get_candles))
        .route("/ws/stream", get(ws_stream))
        .layer(CorsLayer::permissive())
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(&bind_addr).await?;
    info!(%bind_addr, "erandil-api listening");
    axum::serve(listener, app).await?;
    Ok(())
}
