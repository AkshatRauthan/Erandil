use axum::{
    Json, Router,
    extract::{
        Path, Query, State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    routing::{get, patch, post},
};
use chrono::{Timelike, Utc};
use dashmap::DashMap;
use erandil_domain::{
    AssetClass, Candle, Exchange, Fill, GttRule, LedgerEntry, MarketTick, ModifyOrderRequest,
    OptionGreeks, Order, OrderStatus, OrderType, PlaceOrderRequest, Position, ProductType, Side,
    SymbolId, SymbolInterner, TimeInForce, TradingAccount, black_scholes_greeks,
    implied_volatility,
};
use erandil_engine::{EngineEvent, ExecutionOutcome, MatchingEngine};
use erandil_feed::{
    DynamicFeedCmd, MarketFeed,
    binance::{BinanceFeed, fetch_recent_1m_klines},
    catalog::{fetch_alpaca_us_catalog, fetch_binance_spot_catalog},
    india::SimulatedNseFeed,
    replay::{ReplayController, ReplaySessionInfo},
    us::{AlpacaConfig, AlpacaFeed, SimulatedUsFeed, fetch_alpaca_1m_bars},
    yahoo::{fetch_yahoo_1m_candles, run_yahoo_poller, to_yahoo_symbol},
};
use erandil_rms::{RmsError, evaluate_liquidation, pre_trade_check, pre_trade_check_with_hedges};
use erandil_storage::{
    AuthTokens, CandleAggregator, SearchInstrumentRow, TotpSetupResponse, UserProfile,
    apply_cash_ledger_event, audit_account_invariant, bulk_upsert_catalog, cache_quote_redis,
    cancel_all_orders_db, cancel_day_orders_for_exchanges, cancel_gtt_rule,
    cancel_oco_siblings_db, cancel_order_db, connect_postgres, connect_redis, create_email_otp,
    create_gtt_rule, disable_totp, enable_totp, ensure_demo_account, find_order_by_idempotency,
    get_account, get_gtt_rule, get_instrument, get_order, get_position_qty, get_user_by_id,
    list_accounts, list_accounts_for_user, list_active_gtt_rules, list_all_open_orders,
    list_fills, list_gtt_rules, list_ledger, list_orders, list_positions, list_positions_with_instruments, login_user,
    mark_gtt_triggered, modify_order_db, query_candles, register_user, reserve_order_margin,
    reset_account, revoke_refresh_token, rotate_refresh_token, search_instruments,
    seed_crypto_instruments, seed_indian_instruments, seed_us_and_perp_instruments,
    settle_expired_derivatives_db, settle_fill, setup_totp, sync_interner_from_db,
    upsert_candles_1m, verify_email_otp, verify_jwt,
};
use futures_util::{SinkExt, StreamExt};
use metrics_exporter_prometheus::PrometheusHandle;
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{RwLock, broadcast};
use tower_http::cors::CorsLayer;
use tracing::{error, info, warn};
use uuid::Uuid;

#[derive(Clone)]
struct RateBucket {
    tokens: f64,
    last_refill: Instant,
}

#[derive(Clone)]
struct AppState {
    metrics_handle: Arc<PrometheusHandle>,
    pool: PgPool,
    interner: Arc<SymbolInterner>,
    engine: Arc<MatchingEngine>,
    replay_engine: Arc<MatchingEngine>,
    tick_tx: broadcast::Sender<MarketTick>,
    replay_tick_tx: broadcast::Sender<MarketTick>,
    replay_sessions: Arc<DashMap<Uuid, Arc<ReplayController>>>,
    order_rate_limits: Arc<DashMap<Uuid, RateBucket>>,
    pending_brackets: Arc<DashMap<Uuid, (Option<Decimal>, Option<Decimal>)>>,
    feed_cmd_tx: broadcast::Sender<DynamicFeedCmd>,
    yahoo_watched: Arc<RwLock<Vec<(SymbolId, String)>>>,
    jwt_secret: String,
}

fn check_order_rate_limit(map: &DashMap<Uuid, RateBucket>, account_id: Uuid) -> bool {
    const CAPACITY: f64 = 30.0;
    const REFILL_PER_SEC: f64 = 20.0;
    let now = Instant::now();
    let mut entry = map.entry(account_id).or_insert(RateBucket {
        tokens: CAPACITY,
        last_refill: now,
    });
    let elapsed = now.duration_since(entry.last_refill).as_secs_f64();
    entry.tokens = (entry.tokens + elapsed * REFILL_PER_SEC).min(CAPACITY);
    entry.last_refill = now;
    if entry.tokens >= 1.0 {
        entry.tokens -= 1.0;
        true
    } else {
        false
    }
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
struct AccountFilter {
    account_id: Option<Uuid>,
    symbol_id: Option<u32>,
}

#[derive(Deserialize)]
struct ExitPositionsBody {
    account_id: Uuid,
    symbol_id: Option<u32>,
}

#[derive(Deserialize)]
struct ReversePositionBody {
    account_id: Uuid,
    symbol_id: u32,
    #[serde(default = "default_product")]
    product_type: ProductType,
}

#[derive(Deserialize, Clone)]
struct BasketLegBody {
    pub symbol_id: u32,
    pub side: Side,
    pub order_type: OrderType,
    #[serde(default = "default_product")]
    pub product_type: ProductType,
    pub qty: Decimal,
    pub limit_price: Option<Decimal>,
    pub trigger_price: Option<Decimal>,
}

#[derive(Deserialize)]
struct BasketOrderBody {
    pub account_id: Uuid,
    pub legs: Vec<BasketLegBody>,
}

#[derive(Serialize)]
struct BasketOrderResponse {
    pub account_id: Uuid,
    pub executed_legs: Vec<Order>,
    pub hedge_margin_relief_applied: bool,
}

#[derive(Deserialize)]
struct LifecycleRunBody {
    pub task: String,
}

#[derive(Serialize)]
struct LifecycleRunResponse {
    pub task: String,
    pub affected: usize,
}

#[derive(Deserialize)]
struct CreateOrderBody {
    pub account_id: Uuid,
    pub symbol_id: u32,
    pub idempotency_key: Option<Uuid>,
    pub side: Side,
    pub order_type: OrderType,
    #[serde(default = "default_product")]
    pub product_type: ProductType,
    pub qty: Decimal,
    pub limit_price: Option<Decimal>,
    pub trigger_price: Option<Decimal>,
    #[serde(default)]
    pub time_in_force: TimeInForce,
    #[serde(default)]
    pub post_only: bool,
    #[serde(default)]
    pub reduce_only: bool,
    #[serde(default)]
    pub trail_offset: Option<Decimal>,
    #[serde(default)]
    pub trail_is_percent: bool,
    #[serde(default)]
    pub disclosed_qty: Option<Decimal>,
    #[serde(default)]
    pub bracket_target_price: Option<Decimal>,
    #[serde(default)]
    pub bracket_sl_price: Option<Decimal>,
}

#[derive(Deserialize)]
struct CreateGttBody {
    pub account_id: Uuid,
    pub symbol_id: u32,
    pub side: Side,
    pub order_type: OrderType,
    #[serde(default = "default_product")]
    pub product_type: ProductType,
    pub qty: Decimal,
    pub trigger_price: Decimal,
    pub limit_price: Option<Decimal>,
    pub trigger_direction: String, // "ABOVE" | "BELOW"
    #[serde(default = "default_gtt_days")]
    pub expires_in_days: i64,
}

fn default_gtt_days() -> i64 {
    365
}

fn default_product() -> ProductType {
    ProductType::Spot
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

#[derive(Serialize)]
struct WsOrderUpdate<'a> {
    #[serde(rename = "type")]
    msg_type: &'static str,
    order: &'a Order,
}

#[derive(Deserialize)]
struct RegisterBody {
    email: String,
    #[serde(default)]
    phone: Option<String>,
    password: String,
}

#[derive(Deserialize)]
struct LoginBody {
    email: String,
    password: String,
    #[serde(default)]
    totp_code: Option<String>,
}

#[derive(Deserialize)]
struct TotpCodeBody {
    code: String,
}

#[derive(Deserialize)]
struct SendOtpBody {
    email: String,
}

#[derive(Deserialize)]
struct VerifyOtpBody {
    email: String,
    code: String,
}

#[derive(Deserialize)]
struct RefreshBody {
    refresh_token: String,
}

async fn send_email_otp_delivery(email: &str, code: &str) {
    if let Ok(api_key) = std::env::var("RESEND_API_KEY") {
        if !api_key.is_empty() {
            let client = reqwest::Client::new();
            let res = client
                .post("https://api.resend.com/emails")
                .bearer_auth(api_key)
                .json(&serde_json::json!({
                    "from": "Erandil <onboarding@resend.dev>",
                    "to": [email],
                    "subject": "Your Erandil Verification Code",
                    "text": format!("Your Erandil verification OTP is: {code} (valid for 5 minutes).")
                }))
                .send()
                .await;
            if let Err(e) = res {
                warn!(%email, error = %e, "failed to send email OTP via Resend");
            }
            return;
        }
    }
    // Local dev fallback when RESEND_API_KEY is unset
    info!(%email, otp_code = %code, "DEV EMAIL OTP (set RESEND_API_KEY for real delivery)");
}

async fn auth_register(
    State(state): State<AppState>,
    Json(body): Json<RegisterBody>,
) -> Result<(StatusCode, Json<UserProfile>), (StatusCode, String)> {
    let user = register_user(&state.pool, &body.email, body.phone.as_deref(), &body.password)
        .await
        .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?;

    if let Ok((_, code)) = create_email_otp(&state.pool, &user.email).await {
        send_email_otp_delivery(&user.email, &code).await;
    }

    Ok((StatusCode::CREATED, Json(user)))
}

async fn auth_send_otp(
    State(state): State<AppState>,
    Json(body): Json<SendOtpBody>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let (_, code) = create_email_otp(&state.pool, &body.email)
        .await
        .map_err(|e| (StatusCode::NOT_FOUND, e.to_string()))?;
    send_email_otp_delivery(&body.email, &code).await;
    Ok(Json(serde_json::json!({ "status": "otp_sent" })))
}

async fn auth_verify_otp(
    State(state): State<AppState>,
    Json(body): Json<VerifyOtpBody>,
) -> Result<Json<UserProfile>, (StatusCode, String)> {
    verify_email_otp(&state.pool, &body.email, &body.code)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))
}

async fn auth_login(
    State(state): State<AppState>,
    Json(body): Json<LoginBody>,
) -> Result<Json<AuthTokens>, (StatusCode, String)> {
    login_user(
        &state.pool,
        &body.email,
        &body.password,
        body.totp_code.as_deref(),
        &state.jwt_secret,
    )
    .await
    .map(Json)
    .map_err(|e| {
        let msg = e.to_string();
        if msg == "MFA_REQUIRED" {
            (StatusCode::FORBIDDEN, "MFA_REQUIRED".to_string())
        } else {
            (StatusCode::UNAUTHORIZED, msg)
        }
    })
}

fn extract_bearer_user_id(headers: &HeaderMap, jwt_secret: &str) -> Result<Uuid, (StatusCode, String)> {
    let token = headers
        .get("Authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .ok_or((StatusCode::UNAUTHORIZED, "missing Bearer token".to_string()))?;
    let claims = verify_jwt(token, jwt_secret).map_err(|e| (StatusCode::UNAUTHORIZED, e.to_string()))?;
    Ok(claims.sub)
}

async fn auth_totp_setup(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<TotpSetupResponse>, (StatusCode, String)> {
    let user_id = extract_bearer_user_id(&headers, &state.jwt_secret)?;
    setup_totp(&state.pool, user_id)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

async fn auth_totp_enable(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<TotpCodeBody>,
) -> Result<Json<UserProfile>, (StatusCode, String)> {
    let user_id = extract_bearer_user_id(&headers, &state.jwt_secret)?;
    enable_totp(&state.pool, user_id, &body.code)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))
}

async fn auth_totp_disable(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<TotpCodeBody>,
) -> Result<Json<UserProfile>, (StatusCode, String)> {
    let user_id = extract_bearer_user_id(&headers, &state.jwt_secret)?;
    disable_totp(&state.pool, user_id, &body.code)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))
}

async fn auth_refresh(
    State(state): State<AppState>,
    Json(body): Json<RefreshBody>,
) -> Result<Json<AuthTokens>, (StatusCode, String)> {
    rotate_refresh_token(&state.pool, &body.refresh_token, &state.jwt_secret)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::UNAUTHORIZED, e.to_string()))
}

async fn auth_logout(
    State(state): State<AppState>,
    Json(body): Json<RefreshBody>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    revoke_refresh_token(&state.pool, &body.refresh_token)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::json!({ "status": "logged_out" })))
}

async fn auth_me(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<UserProfile>, (StatusCode, String)> {
    let token = headers
        .get("Authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .ok_or((StatusCode::UNAUTHORIZED, "missing Bearer token".to_string()))?;

    let claims = verify_jwt(token, &state.jwt_secret)
        .map_err(|e| (StatusCode::UNAUTHORIZED, e.to_string()))?;

    get_user_by_id(&state.pool, claims.sub)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map(Json)
        .ok_or((StatusCode::NOT_FOUND, "user not found".to_string()))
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

#[derive(Deserialize)]
struct SearchQuery {
    #[serde(default)]
    q: String,
    #[serde(default)]
    exchange: Option<String>,
    #[serde(default = "default_search_limit")]
    limit: i64,
}

fn default_search_limit() -> i64 {
    25
}

async fn search_instruments_handler(
    State(state): State<AppState>,
    Query(sq): Query<SearchQuery>,
) -> Result<Json<Vec<SearchInstrumentRow>>, (StatusCode, String)> {
    search_instruments(&state.pool, &sq.q, sq.exchange.as_deref(), sq.limit)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

#[derive(Deserialize)]
struct ResolveSymbolBody {
    exchange: Exchange,
    symbol: String,
}

/// Register any Indian `.NS`/`.BO` or US/Crypto symbol on the fly so users can track it immediately.
async fn resolve_instrument_handler(
    State(state): State<AppState>,
    Json(body): Json<ResolveSymbolBody>,
) -> Result<Json<InstrumentItem>, (StatusCode, String)> {
    let sym = body.symbol.trim().to_uppercase();
    let key = format!("{}:{sym}", body.exchange);
    let asset_class = match body.exchange {
        Exchange::Binance => AssetClass::Crypto,
        _ => AssetClass::Equity,
    };
    let tick_size = if matches!(body.exchange, Exchange::Nse | Exchange::Bse) {
        Decimal::new(5, 2)
    } else {
        Decimal::new(1, 2)
    };

    bulk_upsert_catalog(
        &state.pool,
        &state.interner,
        &[(key.clone(), body.exchange, sym, asset_class, Decimal::ONE, tick_size)],
    )
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let id = state
        .interner
        .get_id(&key)
        .ok_or((StatusCode::INTERNAL_SERVER_ERROR, "failed to resolve symbol".to_string()))?;

    Ok(Json(InstrumentItem {
        symbol_id: id.0,
        instrument_key: key,
    }))
}

async fn subscribe_symbol_handler(
    State(state): State<AppState>,
    Path(symbol_id): Path<u32>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let sid = SymbolId(symbol_id);
    let inst = get_instrument(&state.pool, sid)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "instrument not found".to_string()))?;

    match inst.exchange {
        Exchange::Nse | Exchange::Bse => {
            let ysym = to_yahoo_symbol(&inst.symbol, &inst.exchange.to_string());
            let mut watched = state.yahoo_watched.write().await;
            if !watched.iter().any(|(id, _)| *id == sid) {
                watched.push((sid, ysym));
            }
        }
        _ => {
            let _ = state.feed_cmd_tx.send(DynamicFeedCmd::Subscribe {
                exchange: inst.exchange,
                symbol: inst.symbol.clone(),
            });
        }
    }

    Ok(Json(serde_json::json!({
        "status": "subscribed",
        "symbol_id": symbol_id,
        "instrument_key": inst.instrument_key
    })))
}

async fn unsubscribe_symbol_handler(
    State(state): State<AppState>,
    Path(symbol_id): Path<u32>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let sid = SymbolId(symbol_id);
    let inst = get_instrument(&state.pool, sid)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "instrument not found".to_string()))?;

    match inst.exchange {
        Exchange::Nse | Exchange::Bse => {
            let mut watched = state.yahoo_watched.write().await;
            watched.retain(|(id, _)| *id != sid);
        }
        _ => {
            let _ = state.feed_cmd_tx.send(DynamicFeedCmd::Unsubscribe {
                exchange: inst.exchange,
                symbol: inst.symbol.clone(),
            });
        }
    }

    Ok(Json(serde_json::json!({
        "status": "unsubscribed",
        "symbol_id": symbol_id
    })))
}

async fn get_candles(
    State(state): State<AppState>,
    Query(q): Query<CandleQuery>,
) -> Result<Json<Vec<Candle>>, (StatusCode, String)> {
    let sid = SymbolId(q.symbol_id);
    let mut candles = query_candles(&state.pool, sid, &q.interval, q.limit)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    // On-demand historical backfill when TimescaleDB has no bars for this symbol yet
    if candles.is_empty() {
        if let Ok(Some(inst)) = get_instrument(&state.pool, sid).await {
            let fetched = match inst.exchange {
                Exchange::Binance => {
                    let sym = inst.symbol.trim_end_matches("_PERP");
                    fetch_recent_1m_klines(sym, sid, 200).await.ok()
                }
                Exchange::Nasdaq | Exchange::Nyse => {
                    if let Some(cfg) = AlpacaConfig::from_env() {
                        fetch_alpaca_1m_bars(&cfg, &[inst.symbol.as_str()], &state.interner, 200)
                            .await
                            .ok()
                    } else {
                        None
                    }
                }
                Exchange::Nse | Exchange::Bse => {
                    let ysym = to_yahoo_symbol(&inst.symbol, &inst.exchange.to_string());
                    fetch_yahoo_1m_candles(&ysym, sid).await.ok().map(|(c, _)| c)
                }
                _ => None,
            };

            if let Some(bars) = fetched {
                if !bars.is_empty() {
                    let _ = upsert_candles_1m(&state.pool, &bars).await;
                    candles = query_candles(&state.pool, sid, &q.interval, q.limit)
                        .await
                        .unwrap_or(bars);
                }
            }
        }
    }

    Ok(Json(candles))
}

#[derive(Serialize)]
struct OptionChainLeg {
    symbol_id: u32,
    instrument_key: String,
    ltp: Option<Decimal>,
    bid: Option<Decimal>,
    ask: Option<Decimal>,
    open_interest: Option<u64>,
    greeks: Option<OptionGreeks>,
}

#[derive(Serialize)]
struct OptionChainRow {
    strike: i32,
    ce: OptionChainLeg,
    pe: OptionChainLeg,
}

#[derive(Serialize)]
struct OptionChainResponse {
    underlying: &'static str,
    spot_price: Option<Decimal>,
    expiry: &'static str,
    strikes: Vec<OptionChainRow>,
}

async fn get_option_chain(State(state): State<AppState>) -> Json<OptionChainResponse> {
    let spot_tick = state
        .interner
        .get_id("NSE:NIFTY50")
        .and_then(|id| state.engine.latest_quote(id));
    let spot_price = spot_tick.as_ref().map(|t| t.ltp);
    let spot_f64 = spot_price.and_then(|d| d.to_f64()).unwrap_or(24650.0);

    let t_years = 7.0 / 365.0;
    let r = 0.065;

    let build_leg = |strike: i32, is_call: bool| -> OptionChainLeg {
        let suffix = if is_call { "CE" } else { "PE" };
        let key = format!("NFO:NIFTY26DEC{strike}{suffix}");
        let sym_id = state.interner.intern(&key);
        let tick = state.engine.latest_quote(sym_id);

        let greeks = tick.as_ref().and_then(|t| {
            t.ltp.to_f64().map(|mkt| {
                let iv = implied_volatility(mkt, spot_f64, strike as f64, t_years, r, is_call);
                black_scholes_greeks(spot_f64, strike as f64, t_years, r, iv, is_call)
            })
        });

        OptionChainLeg {
            symbol_id: sym_id.0,
            instrument_key: key,
            ltp: tick.as_ref().map(|t| t.ltp),
            bid: tick.as_ref().map(|t| t.bid),
            ask: tick.as_ref().map(|t| t.ask),
            open_interest: tick.and_then(|t| t.open_interest),
            greeks,
        }
    };

    let strikes = (24400..=24900)
        .step_by(50)
        .map(|strike| OptionChainRow {
            strike,
            ce: build_leg(strike, true),
            pe: build_leg(strike, false),
        })
        .collect();

    Json(OptionChainResponse {
        underlying: "NSE:NIFTY50",
        spot_price,
        expiry: "2026-12-31",
        strikes,
    })
}

fn optional_bearer_user_id(
    headers: &HeaderMap,
    jwt_secret: &str,
) -> Result<Option<Uuid>, (StatusCode, String)> {
    let Some(auth) = headers.get("Authorization").and_then(|v| v.to_str().ok()) else {
        if std::env::var("ERANDIL_REQUIRE_AUTH").as_deref() == Ok("true") {
            return Err((StatusCode::UNAUTHORIZED, "missing Bearer token".to_string()));
        }
        return Ok(None);
    };
    let token = auth
        .strip_prefix("Bearer ")
        .ok_or((StatusCode::UNAUTHORIZED, "invalid Authorization header".to_string()))?;
    let claims = verify_jwt(token, jwt_secret)
        .map_err(|e| (StatusCode::UNAUTHORIZED, e.to_string()))?;
    Ok(Some(claims.sub))
}

async fn authorize_account_access(
    state: &AppState,
    headers: &HeaderMap,
    account_id: Uuid,
) -> Result<TradingAccount, (StatusCode, String)> {
    let caller_user = optional_bearer_user_id(headers, &state.jwt_secret)?;
    let account = get_account(&state.pool, account_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "account not found".to_string()))?;
    if let Some(uid) = caller_user {
        if account.user_id != uid {
            return Err((
                StatusCode::FORBIDDEN,
                "account does not belong to authenticated user".to_string(),
            ));
        }
    }
    Ok(account)
}

async fn resolve_scoped_account_id(
    state: &AppState,
    headers: &HeaderMap,
    requested_account_id: Option<Uuid>,
) -> Result<Option<Uuid>, (StatusCode, String)> {
    let caller_user = optional_bearer_user_id(headers, &state.jwt_secret)?;
    match (requested_account_id, caller_user) {
        (Some(aid), Some(uid)) => {
            let account = get_account(&state.pool, aid)
                .await
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
                .ok_or((StatusCode::NOT_FOUND, "account not found".to_string()))?;
            if account.user_id != uid {
                return Err((
                    StatusCode::FORBIDDEN,
                    "account does not belong to authenticated user".to_string(),
                ));
            }
            Ok(Some(aid))
        }
        (Some(aid), None) => Ok(Some(aid)),
        (None, Some(uid)) => {
            let accounts = list_accounts_for_user(&state.pool, uid)
                .await
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            Ok(accounts.first().map(|a| a.id))
        }
        (None, None) => Ok(None),
    }
}

async fn get_accounts(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<TradingAccount>>, (StatusCode, String)> {
    match optional_bearer_user_id(&headers, &state.jwt_secret)? {
        Some(uid) => list_accounts_for_user(&state.pool, uid).await,
        None => list_accounts(&state.pool).await,
    }
    .map(Json)
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

async fn reset_account_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(account_id): Path<Uuid>,
) -> Result<Json<TradingAccount>, (StatusCode, String)> {
    authorize_account_access(&state, &headers, account_id).await?;
    reset_account(&state.pool, account_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map(Json)
        .ok_or((StatusCode::NOT_FOUND, "account not found".to_string()))
}

#[derive(Deserialize)]
struct StartReplayBody {
    symbol_id: u32,
    #[serde(default = "default_interval")]
    interval: String,
    #[serde(default = "default_limit")]
    limit: i64,
    #[serde(default = "default_speed")]
    speed: u32,
}

fn default_speed() -> u32 {
    1
}

#[derive(Deserialize)]
struct ControlReplayBody {
    action: String,
    speed: Option<u32>,
    seek_index: Option<usize>,
}

async fn start_replay(
    State(state): State<AppState>,
    Json(body): Json<StartReplayBody>,
) -> Result<(StatusCode, Json<ReplaySessionInfo>), (StatusCode, String)> {
    let symbol_id = SymbolId(body.symbol_id);
    let candles = query_candles(&state.pool, symbol_id, &body.interval, body.limit)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    if candles.is_empty() {
        return Err((
            StatusCode::NOT_FOUND,
            "no historical candles found for symbol_id in TimescaleDB".to_string(),
        ));
    }

    let ctrl = ReplayController::new(symbol_id, candles, body.speed);
    let info = ctrl.info();
    state.replay_sessions.insert(ctrl.id, ctrl.clone());

    let tx = state.replay_tick_tx.clone();
    tokio::spawn(async move {
        ctrl.run(tx).await;
    });

    Ok((StatusCode::CREATED, Json(info)))
}

async fn list_replays(State(state): State<AppState>) -> Json<Vec<ReplaySessionInfo>> {
    Json(
        state
            .replay_sessions
            .iter()
            .map(|r| r.value().info())
            .collect(),
    )
}

async fn control_replay(
    State(state): State<AppState>,
    Path(session_id): Path<Uuid>,
    Json(body): Json<ControlReplayBody>,
) -> Result<Json<ReplaySessionInfo>, (StatusCode, String)> {
    let ctrl = state
        .replay_sessions
        .get(&session_id)
        .map(|r| r.value().clone())
        .ok_or((StatusCode::NOT_FOUND, "replay session not found".to_string()))?;

    match body.action.as_str() {
        "play" | "resume" => ctrl.play(),
        "pause" => ctrl.pause(),
        "stop" => ctrl.stop(),
        _ => {}
    }
    if let Some(spd) = body.speed {
        ctrl.set_speed(spd);
    }
    if let Some(idx) = body.seek_index {
        ctrl.seek(idx);
    }

    Ok(Json(ctrl.info()))
}

async fn place_order(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreateOrderBody>,
) -> Result<(StatusCode, Json<Order>), (StatusCode, String)> {
    let caller_user = optional_bearer_user_id(&headers, &state.jwt_secret)?;
    if !check_order_rate_limit(&state.order_rate_limits, body.account_id) {
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            "order rate limit exceeded (max 20/s)".to_string(),
        ));
    }
    let idempotency_key = body
        .idempotency_key
        .or_else(|| {
            headers
                .get("Idempotency-Key")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| Uuid::parse_str(s).ok())
        })
        .unwrap_or_else(Uuid::new_v4);

    if let Some(existing) = find_order_by_idempotency(&state.pool, idempotency_key)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    {
        return Ok((StatusCode::OK, Json(existing)));
    }

    let symbol_id = SymbolId(body.symbol_id);
    let instrument = get_instrument(&state.pool, symbol_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "instrument not found".to_string()))?;

    let account = get_account(&state.pool, body.account_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "account not found".to_string()))?;

    if let Some(uid) = caller_user {
        if account.user_id != uid {
            return Err((
                StatusCode::FORBIDDEN,
                "account does not belong to authenticated user".to_string(),
            ));
        }
    }

    let pos_qty = get_position_qty(&state.pool, body.account_id, symbol_id, body.product_type)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let req = PlaceOrderRequest {
        account_id: body.account_id,
        symbol_id,
        idempotency_key,
        side: body.side,
        order_type: body.order_type,
        product_type: body.product_type,
        qty: body.qty,
        limit_price: body.limit_price,
        trigger_price: body.trigger_price,
        time_in_force: body.time_in_force,
        post_only: body.post_only,
        reduce_only: body.reduce_only,
        trail_offset: body.trail_offset,
        trail_is_percent: body.trail_is_percent,
        disclosed_qty: body.disclosed_qty,
    };

    let target_engine = if account.mode == "REPLAY_SANDBOX" {
        &state.replay_engine
    } else {
        &state.engine
    };
    target_engine.register_instrument(symbol_id, instrument.exchange, instrument.asset_class);
    let latest_tick = target_engine.latest_quote(symbol_id);
    let open_positions = list_positions_with_instruments(&state.pool, body.account_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let (reserved_margin, _) = pre_trade_check_with_hedges(
        &req,
        &instrument,
        latest_tick.as_ref(),
        account.available_cash,
        pos_qty,
        &open_positions,
        Utc::now(),
    )
    .map_err(|e| match e {
        RmsError::StaleFeed { .. } => (StatusCode::SERVICE_UNAVAILABLE, e.to_string()),
        _ => (StatusCode::UNPROCESSABLE_ENTITY, e.to_string()),
    })?;

    // Iceberg / disclosed_qty auto-slicer: split into sequential slices when disclosed_qty < qty
    if let Some(slice_size) = body.disclosed_qty {
        if slice_size < body.qty && body.bracket_target_price.is_none() && body.bracket_sl_price.is_none() {
            let mut remaining = body.qty;
            let mut last_order: Option<Order> = None;
            let mut slice_idx = 0usize;
            while remaining > Decimal::ZERO {
                let this_qty = remaining.min(slice_size);
                remaining -= this_qty;
                slice_idx += 1;
                let now = Utc::now();
                let slice_idemp = if slice_idx == 1 { idempotency_key } else { Uuid::new_v4() };
                let slice_req = PlaceOrderRequest {
                    qty: this_qty,
                    idempotency_key: slice_idemp,
                    disclosed_qty: None,
                    ..req.clone()
                };
                let slice_account = get_account(&state.pool, body.account_id)
                    .await
                    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
                    .ok_or((StatusCode::NOT_FOUND, "account not found".to_string()))?;
                let slice_pos = get_position_qty(&state.pool, body.account_id, symbol_id, body.product_type)
                    .await
                    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
                let slice_margin = pre_trade_check(
                    &slice_req,
                    &instrument,
                    target_engine.latest_quote(symbol_id).as_ref(),
                    slice_account.available_cash,
                    slice_pos,
                    now,
                )
                .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, e.to_string()))?;

                let slice_order = Order {
                    id: Uuid::new_v4(),
                    account_id: body.account_id,
                    symbol_id,
                    idempotency_key: slice_idemp,
                    side: body.side,
                    order_type: body.order_type,
                    product_type: body.product_type,
                    qty: this_qty,
                    filled_qty: Decimal::ZERO,
                    limit_price: body.limit_price,
                    trigger_price: body.trigger_price,
                    avg_fill_price: None,
                    time_in_force: body.time_in_force,
                    post_only: body.post_only,
                    reduce_only: body.reduce_only,
                    trail_offset: body.trail_offset,
                    trail_is_percent: body.trail_is_percent,
                    high_water_mark: None,
                    disclosed_qty: Some(slice_size),
                    parent_order_id: last_order.as_ref().map(|o| o.id),
                    oco_group_id: None,
                    leg_role: Some(format!("ICEBERG_SLICE_{slice_idx}")),
                    status: OrderStatus::Open,
                    reject_reason: None,
                    created_at: now,
                    updated_at: now,
                };
                reserve_order_margin(&state.pool, &slice_order, slice_margin)
                    .await
                    .map_err(|e| (StatusCode::CONFLICT, e.to_string()))?;
                metrics::counter!("erandil_orders_placed_total").increment(1);
                match target_engine
                    .submit_order(slice_order.clone())
                    .await
                    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?
                {
                    ExecutionOutcome::Filled { order: filled, fill }
                    | ExecutionOutcome::PartiallyFilled { order: filled, fill } => {
                        settle_fill(&state.pool, &filled, &fill)
                            .await
                            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
                        metrics::counter!("erandil_fills_executed_total").increment(1);
                        last_order = Some(filled);
                    }
                    ExecutionOutcome::Opened { order: opened } => {
                        last_order = Some(opened);
                    }
                    ExecutionOutcome::Rejected { reason, .. } => {
                        let _ = cancel_order_db(&state.pool, slice_order.id).await;
                        return Err((StatusCode::UNPROCESSABLE_ENTITY, reason));
                    }
                }
            }
            if let Some(ord) = last_order {
                return Ok((StatusCode::CREATED, Json(ord)));
            }
        }
    }

    let now = Utc::now();
    let order = Order {
        id: Uuid::new_v4(),
        account_id: body.account_id,
        symbol_id,
        idempotency_key,
        side: body.side,
        order_type: body.order_type,
        product_type: body.product_type,
        qty: body.qty,
        filled_qty: Decimal::ZERO,
        limit_price: body.limit_price,
        trigger_price: body.trigger_price,
        avg_fill_price: None,
        time_in_force: body.time_in_force,
        post_only: body.post_only,
        reduce_only: body.reduce_only,
        trail_offset: body.trail_offset,
        trail_is_percent: body.trail_is_percent,
        high_water_mark: None,
        disclosed_qty: body.disclosed_qty,
        parent_order_id: None,
        oco_group_id: None,
        leg_role: if body.bracket_target_price.is_some() && body.bracket_sl_price.is_some() {
            Some("BRACKET_ENTRY".to_string())
        } else if body.bracket_sl_price.is_some() {
            Some("COVER_ENTRY".to_string())
        } else {
            None
        },
        status: OrderStatus::Open,
        reject_reason: None,
        created_at: now,
        updated_at: now,
    };

    if body.bracket_target_price.is_some() || body.bracket_sl_price.is_some() {
        state.pending_brackets.insert(
            order.id,
            (body.bracket_target_price, body.bracket_sl_price),
        );
    }

    reserve_order_margin(&state.pool, &order, reserved_margin)
        .await
        .map_err(|e| (StatusCode::CONFLICT, e.to_string()))?;

    metrics::counter!("erandil_orders_placed_total").increment(1);

    let outcome = target_engine
        .submit_order(order.clone())
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;

    match outcome {
        ExecutionOutcome::Filled { order: filled, fill } => {
            settle_fill(&state.pool, &filled, &fill)
                .await
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            metrics::counter!("erandil_fills_executed_total").increment(1);
            if let Some((_, (tgt, sl))) = state.pending_brackets.remove(&filled.id) {
                let _ = spawn_bracket_or_cover_legs(&state.pool, target_engine, &filled, tgt, sl).await;
            }
            Ok((StatusCode::CREATED, Json(filled)))
        }
        ExecutionOutcome::PartiallyFilled { order: partial, fill } => {
            settle_fill(&state.pool, &partial, &fill)
                .await
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            metrics::counter!("erandil_fills_executed_total").increment(1);
            Ok((StatusCode::CREATED, Json(partial)))
        }
        ExecutionOutcome::Opened { order: opened } => Ok((StatusCode::CREATED, Json(opened))),
        ExecutionOutcome::Rejected { reason, .. } => {
            state.pending_brackets.remove(&order.id);
            let _ = cancel_order_db(&state.pool, order.id).await;
            Err((StatusCode::UNPROCESSABLE_ENTITY, reason))
        }
    }
}

async fn cancel_order(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(order_id): Path<Uuid>,
) -> Result<Json<Order>, (StatusCode, String)> {
    let existing = get_order(&state.pool, order_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((
            StatusCode::NOT_FOUND,
            "open order not found or already filled".to_string(),
        ))?;
    authorize_account_access(&state, &headers, existing.account_id).await?;

    let cancelled_db = cancel_order_db(&state.pool, order_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((
            StatusCode::NOT_FOUND,
            "open order not found or already filled".to_string(),
        ))?;

    let _ = state
        .engine
        .cancel_order(cancelled_db.symbol_id, order_id)
        .await;
    Ok(Json(cancelled_db))
}

async fn modify_order(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(order_id): Path<Uuid>,
    Json(body): Json<ModifyOrderRequest>,
) -> Result<Json<Order>, (StatusCode, String)> {
    let existing = get_order(&state.pool, order_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "order not found".to_string()))?;

    let account = authorize_account_access(&state, &headers, existing.account_id).await?;
    if !matches!(existing.status, OrderStatus::Open | OrderStatus::PartiallyFilled) {
        return Err((
            StatusCode::CONFLICT,
            format!("cannot modify order in status {:?}", existing.status),
        ));
    }

    let new_qty = body.qty.unwrap_or(existing.qty);
    if new_qty <= existing.filled_qty {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            "modified qty must exceed filled_qty".to_string(),
        ));
    }
    let new_limit = body.limit_price.or(existing.limit_price);
    let new_trigger = body.trigger_price.or(existing.trigger_price);

    let instrument = get_instrument(&state.pool, existing.symbol_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "instrument not found".to_string()))?;

    let pos_qty = get_position_qty(
        &state.pool,
        existing.account_id,
        existing.symbol_id,
        existing.product_type,
    )
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let target_engine = if account.mode == "REPLAY_SANDBOX" {
        &state.replay_engine
    } else {
        &state.engine
    };
    let latest_tick = target_engine.latest_quote(existing.symbol_id);

    let remaining_qty = new_qty - existing.filled_qty;
    let check_req = PlaceOrderRequest {
        account_id: existing.account_id,
        symbol_id: existing.symbol_id,
        idempotency_key: existing.idempotency_key,
        side: existing.side,
        order_type: existing.order_type,
        product_type: existing.product_type,
        qty: remaining_qty,
        limit_price: new_limit,
        trigger_price: new_trigger,
        time_in_force: existing.time_in_force,
        post_only: existing.post_only,
        reduce_only: existing.reduce_only,
        trail_offset: existing.trail_offset,
        trail_is_percent: existing.trail_is_percent,
        disclosed_qty: existing.disclosed_qty,
    };

    // Pass available_cash + blocked_margin so downward/equal modifications validate;
    // modify_order_db enforces exact delta <= available_cash under FOR UPDATE.
    let new_reserved = pre_trade_check(
        &check_req,
        &instrument,
        latest_tick.as_ref(),
        account.available_cash + account.blocked_margin,
        pos_qty,
        Utc::now(),
    )
    .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, e.to_string()))?;

    let (updated_db, old_reserved) = modify_order_db(
        &state.pool,
        order_id,
        new_qty,
        new_limit,
        new_trigger,
        new_reserved,
    )
    .await
    .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, e.to_string()))?;

    let outcome = target_engine
        .modify_order(
            existing.symbol_id,
            order_id,
            Some(new_qty),
            new_limit,
            new_trigger,
        )
        .await;

    match outcome {
        Some(ExecutionOutcome::Filled { order: filled, fill })
        | Some(ExecutionOutcome::PartiallyFilled { order: filled, fill }) => {
            settle_fill(&state.pool, &filled, &fill)
                .await
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            metrics::counter!("erandil_fills_executed_total").increment(1);
            Ok(Json(filled))
        }
        Some(ExecutionOutcome::Rejected { reason, .. }) => {
            // Compensating rollback: restore original DB order fields & reserved margin
            let _ = modify_order_db(
                &state.pool,
                order_id,
                existing.qty,
                existing.limit_price,
                existing.trigger_price,
                old_reserved,
            )
            .await;
            Err((StatusCode::UNPROCESSABLE_ENTITY, reason))
        }
        _ => Ok(Json(updated_db)),
    }
}

async fn cancel_all_orders(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<AccountFilter>,
) -> Result<Json<Vec<Order>>, (StatusCode, String)> {
    let scoped = resolve_scoped_account_id(&state, &headers, q.account_id).await?;
    let account_id = scoped.ok_or((
        StatusCode::BAD_REQUEST,
        "account_id query parameter or Bearer token required".to_string(),
    ))?;

    let account = authorize_account_access(&state, &headers, account_id).await?;
    let target_engine = if account.mode == "REPLAY_SANDBOX" {
        &state.replay_engine
    } else {
        &state.engine
    };

    let cancelled = cancel_all_orders_db(&state.pool, account_id, q.symbol_id.map(|s| s as i32))
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    for ord in &cancelled {
        let _ = target_engine.cancel_order(ord.symbol_id, ord.id).await;
    }

    Ok(Json(cancelled))
}

async fn exit_positions(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ExitPositionsBody>,
) -> Result<Json<Vec<Order>>, (StatusCode, String)> {
    let account = authorize_account_access(&state, &headers, body.account_id).await?;
    let target_engine = if account.mode == "REPLAY_SANDBOX" {
        &state.replay_engine
    } else {
        &state.engine
    };

    let positions = list_positions(&state.pool, Some(body.account_id))
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut exit_orders = Vec::new();
    for pos in positions {
        if pos.net_qty == Decimal::ZERO {
            continue;
        }
        if let Some(filter_sid) = body.symbol_id {
            if pos.symbol_id.0 != filter_sid {
                continue;
            }
        }
        let side = if pos.net_qty > Decimal::ZERO {
            Side::Sell
        } else {
            Side::Buy
        };
        let qty = pos.net_qty.abs();
        let instrument = get_instrument(&state.pool, pos.symbol_id)
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            .ok_or((StatusCode::NOT_FOUND, "instrument not found".to_string()))?;

        let idempotency_key = Uuid::new_v4();
        let req = PlaceOrderRequest {
            account_id: body.account_id,
            symbol_id: pos.symbol_id,
            idempotency_key,
            side,
            order_type: OrderType::Market,
            product_type: pos.product_type,
            qty,
            limit_price: None,
            trigger_price: None,
            time_in_force: TimeInForce::Day,
            post_only: false,
            reduce_only: true,
            trail_offset: None,
            trail_is_percent: false,
            disclosed_qty: None,
        };

        let latest_tick = target_engine.latest_quote(pos.symbol_id);
        let reserved = pre_trade_check(
            &req,
            &instrument,
            latest_tick.as_ref(),
            account.available_cash,
            pos.net_qty,
            Utc::now(),
        )
        .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, e.to_string()))?;

        let now = Utc::now();
        let order = Order {
            id: Uuid::new_v4(),
            account_id: body.account_id,
            symbol_id: pos.symbol_id,
            idempotency_key,
            side,
            order_type: OrderType::Market,
            product_type: pos.product_type,
            qty,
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
            leg_role: Some("POSITION_EXIT".to_string()),
            status: OrderStatus::Open,
            reject_reason: None,
            created_at: now,
            updated_at: now,
        };

        reserve_order_margin(&state.pool, &order, reserved)
            .await
            .map_err(|e| (StatusCode::CONFLICT, e.to_string()))?;

        let outcome = target_engine
            .submit_order(order.clone())
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;

        match outcome {
            ExecutionOutcome::Filled { order: filled, fill }
            | ExecutionOutcome::PartiallyFilled { order: filled, fill } => {
                settle_fill(&state.pool, &filled, &fill)
                    .await
                    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
                metrics::counter!("erandil_fills_executed_total").increment(1);
                exit_orders.push(filled);
            }
            ExecutionOutcome::Opened { order: opened } => exit_orders.push(opened),
            ExecutionOutcome::Rejected { reason, .. } => {
                let _ = cancel_order_db(&state.pool, order.id).await;
                return Err((StatusCode::UNPROCESSABLE_ENTITY, reason));
            }
        }
    }

    Ok(Json(exit_orders))
}

async fn reverse_position(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ReversePositionBody>,
) -> Result<Json<Order>, (StatusCode, String)> {
    let account = authorize_account_access(&state, &headers, body.account_id).await?;
    let symbol_id = SymbolId(body.symbol_id);
    let pos_qty = get_position_qty(&state.pool, body.account_id, symbol_id, body.product_type)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    if pos_qty == Decimal::ZERO {
        return Err((
            StatusCode::CONFLICT,
            "no open position to reverse for symbol".to_string(),
        ));
    }

    let side = if pos_qty > Decimal::ZERO {
        Side::Sell
    } else {
        Side::Buy
    };
    let reverse_qty = pos_qty.abs() * Decimal::from(2);
    let instrument = get_instrument(&state.pool, symbol_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "instrument not found".to_string()))?;

    let target_engine = if account.mode == "REPLAY_SANDBOX" {
        &state.replay_engine
    } else {
        &state.engine
    };
    target_engine.register_instrument(symbol_id, instrument.exchange, instrument.asset_class);
    let latest_tick = target_engine.latest_quote(symbol_id);
    let idempotency_key = Uuid::new_v4();
    let req = PlaceOrderRequest {
        account_id: body.account_id,
        symbol_id,
        idempotency_key,
        side,
        order_type: OrderType::Market,
        product_type: body.product_type,
        qty: reverse_qty,
        limit_price: None,
        trigger_price: None,
        time_in_force: TimeInForce::Day,
        post_only: false,
        reduce_only: false,
        trail_offset: None,
        trail_is_percent: false,
        disclosed_qty: None,
    };

    let reserved = pre_trade_check(
        &req,
        &instrument,
        latest_tick.as_ref(),
        account.available_cash,
        pos_qty,
        Utc::now(),
    )
    .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, e.to_string()))?;

    let now = Utc::now();
    let order = Order {
        id: Uuid::new_v4(),
        account_id: body.account_id,
        symbol_id,
        idempotency_key,
        side,
        order_type: OrderType::Market,
        product_type: body.product_type,
        qty: reverse_qty,
        filled_qty: Decimal::ZERO,
        limit_price: None,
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
        leg_role: Some("POSITION_REVERSE".to_string()),
        status: OrderStatus::Open,
        reject_reason: None,
        created_at: now,
        updated_at: now,
    };

    reserve_order_margin(&state.pool, &order, reserved)
        .await
        .map_err(|e| (StatusCode::CONFLICT, e.to_string()))?;

    match target_engine
        .submit_order(order.clone())
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?
    {
        ExecutionOutcome::Filled { order: filled, fill }
        | ExecutionOutcome::PartiallyFilled { order: filled, fill } => {
            settle_fill(&state.pool, &filled, &fill)
                .await
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            metrics::counter!("erandil_fills_executed_total").increment(1);
            Ok(Json(filled))
        }
        ExecutionOutcome::Opened { order: opened } => Ok(Json(opened)),
        ExecutionOutcome::Rejected { reason, .. } => {
            let _ = cancel_order_db(&state.pool, order.id).await;
            Err((StatusCode::UNPROCESSABLE_ENTITY, reason))
        }
    }
}

async fn execute_basket_order(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<BasketOrderBody>,
) -> Result<(StatusCode, Json<BasketOrderResponse>), (StatusCode, String)> {
    let account = authorize_account_access(&state, &headers, body.account_id).await?;
    if body.legs.is_empty() || body.legs.len() > 20 {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            "basket must contain between 1 and 20 legs".to_string(),
        ));
    }

    // Sort BUY legs first so protective hedges fill and enter positions before SELL legs check margin!
    let mut legs = body.legs.clone();
    legs.sort_by_key(|l| match l.side {
        Side::Buy => 0u8,
        Side::Sell => 1u8,
    });

    let target_engine = if account.mode == "REPLAY_SANDBOX" {
        &state.replay_engine
    } else {
        &state.engine
    };

    // Pre-flight validation pass across ALL legs before submitting any leg
    let mut sim_cash = account.available_cash;
    let mut sim_positions = list_positions_with_instruments(&state.pool, body.account_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    for leg in &legs {
        let symbol_id = SymbolId(leg.symbol_id);
        let instrument = get_instrument(&state.pool, symbol_id)
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            .ok_or((StatusCode::NOT_FOUND, format!("instrument {} not found", leg.symbol_id)))?;
        target_engine.register_instrument(symbol_id, instrument.exchange, instrument.asset_class);
        let tick = target_engine.latest_quote(symbol_id);
        let pos_qty = sim_positions
            .iter()
            .find(|(p, _)| p.symbol_id == symbol_id && p.product_type == leg.product_type)
            .map(|(p, _)| p.net_qty)
            .unwrap_or(Decimal::ZERO);
        let pre_req = PlaceOrderRequest {
            account_id: body.account_id,
            symbol_id,
            idempotency_key: Uuid::new_v4(),
            side: leg.side,
            order_type: leg.order_type,
            product_type: leg.product_type,
            qty: leg.qty,
            limit_price: leg.limit_price,
            trigger_price: leg.trigger_price,
            time_in_force: TimeInForce::Day,
            post_only: false,
            reduce_only: false,
            trail_offset: None,
            trail_is_percent: false,
            disclosed_qty: None,
        };
        let (est_margin, _) = pre_trade_check_with_hedges(
            &pre_req,
            &instrument,
            tick.as_ref(),
            sim_cash,
            pos_qty,
            &sim_positions,
            Utc::now(),
        )
        .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, format!("basket pre-flight failed: {e}")))?;
        sim_cash -= est_margin;
        let signed_qty = match leg.side {
            Side::Buy => leg.qty,
            Side::Sell => -leg.qty,
        };
        if let Some((existing_pos, _)) = sim_positions
            .iter_mut()
            .find(|(p, _)| p.symbol_id == symbol_id && p.product_type == leg.product_type)
        {
            existing_pos.net_qty += signed_qty;
        } else {
            sim_positions.push((
                Position {
                    account_id: body.account_id,
                    symbol_id,
                    product_type: leg.product_type,
                    net_qty: signed_qty,
                    avg_entry_price: tick.as_ref().map(|t| t.ltp).unwrap_or(Decimal::ZERO),
                    realized_pnl: Decimal::ZERO,
                    blocked_margin: Decimal::ZERO,
                    updated_at: Utc::now(),
                },
                instrument,
            ));
        }
    }

    let mut executed_legs = Vec::with_capacity(legs.len());
    let mut hedge_margin_relief_applied = false;

    for (idx, leg) in legs.into_iter().enumerate() {
        let symbol_id = SymbolId(leg.symbol_id);
        let instrument = get_instrument(&state.pool, symbol_id)
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            .ok_or((StatusCode::NOT_FOUND, format!("instrument {} not found", leg.symbol_id)))?;
        target_engine.register_instrument(symbol_id, instrument.exchange, instrument.asset_class);

        let cur_account = get_account(&state.pool, body.account_id)
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            .ok_or((StatusCode::NOT_FOUND, "account not found".to_string()))?;
        let pos_qty = get_position_qty(&state.pool, body.account_id, symbol_id, leg.product_type)
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        let open_positions = list_positions_with_instruments(&state.pool, body.account_id)
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

        let idempotency_key = Uuid::new_v4();
        let req = PlaceOrderRequest {
            account_id: body.account_id,
            symbol_id,
            idempotency_key,
            side: leg.side,
            order_type: leg.order_type,
            product_type: leg.product_type,
            qty: leg.qty,
            limit_price: leg.limit_price,
            trigger_price: leg.trigger_price,
            time_in_force: TimeInForce::Day,
            post_only: false,
            reduce_only: false,
            trail_offset: None,
            trail_is_percent: false,
            disclosed_qty: None,
        };

        let latest_tick = target_engine.latest_quote(symbol_id);
        let (reserved, hedged) = pre_trade_check_with_hedges(
            &req,
            &instrument,
            latest_tick.as_ref(),
            cur_account.available_cash,
            pos_qty,
            &open_positions,
            Utc::now(),
        )
        .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, e.to_string()))?;
        hedge_margin_relief_applied |= hedged;

        let now = Utc::now();
        let order = Order {
            id: Uuid::new_v4(),
            account_id: body.account_id,
            symbol_id,
            idempotency_key,
            side: leg.side,
            order_type: leg.order_type,
            product_type: leg.product_type,
            qty: leg.qty,
            filled_qty: Decimal::ZERO,
            limit_price: leg.limit_price,
            trigger_price: leg.trigger_price,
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
            leg_role: Some(format!("BASKET_LEG_{}", idx + 1)),
            status: OrderStatus::Open,
            reject_reason: None,
            created_at: now,
            updated_at: now,
        };

        reserve_order_margin(&state.pool, &order, reserved)
            .await
            .map_err(|e| (StatusCode::CONFLICT, e.to_string()))?;

        match target_engine
            .submit_order(order.clone())
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?
        {
            ExecutionOutcome::Filled { order: filled, fill }
            | ExecutionOutcome::PartiallyFilled { order: filled, fill } => {
                settle_fill(&state.pool, &filled, &fill)
                    .await
                    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
                metrics::counter!("erandil_fills_executed_total").increment(1);
                executed_legs.push(filled);
            }
            ExecutionOutcome::Opened { order: opened } => executed_legs.push(opened),
            ExecutionOutcome::Rejected { reason, .. } => {
                let _ = cancel_order_db(&state.pool, order.id).await;
                // Compensating unwind for any already-executed legs in this basket
                for prev in executed_legs.iter().rev() {
                    if prev.status == OrderStatus::Open {
                        let _ = cancel_order_db(&state.pool, prev.id).await;
                        let _ = target_engine.cancel_order(prev.symbol_id, prev.id).await;
                    } else if prev.filled_qty > Decimal::ZERO {
                        if let Ok(Some(inst)) = get_instrument(&state.pool, prev.symbol_id).await {
                            let unwind_side = match prev.side {
                                Side::Buy => Side::Sell,
                                Side::Sell => Side::Buy,
                            };
                            let unwind_pos = Position {
                                account_id: body.account_id,
                                symbol_id: prev.symbol_id,
                                product_type: prev.product_type,
                                net_qty: match unwind_side {
                                    Side::Sell => prev.filled_qty,
                                    Side::Buy => -prev.filled_qty,
                                },
                                avg_entry_price: Decimal::ZERO,
                                realized_pnl: Decimal::ZERO,
                                blocked_margin: Decimal::ZERO,
                                updated_at: Utc::now(),
                            };
                            let _ = square_off_single_position(
                                &state.pool,
                                target_engine,
                                &unwind_pos,
                                &inst,
                                "BASKET_UNWIND",
                            )
                            .await;
                        }
                    }
                }
                return Err((StatusCode::UNPROCESSABLE_ENTITY, reason));
            }
        }
    }

    Ok((
        StatusCode::CREATED,
        Json(BasketOrderResponse {
            account_id: body.account_id,
            executed_legs,
            hedge_margin_relief_applied,
        }),
    ))
}

async fn spawn_bracket_or_cover_legs(
    pool: &PgPool,
    engine: &MatchingEngine,
    entry: &Order,
    target_price: Option<Decimal>,
    sl_price: Option<Decimal>,
) -> anyhow::Result<Vec<Order>> {
    let exit_side = match entry.side {
        Side::Buy => Side::Sell,
        Side::Sell => Side::Buy,
    };
    let oco_group_id = Some(Uuid::new_v4());
    let mut spawned = Vec::new();
    let now = Utc::now();

    if let Some(tp) = target_price {
        let leg = Order {
            id: Uuid::new_v4(),
            account_id: entry.account_id,
            symbol_id: entry.symbol_id,
            idempotency_key: Uuid::new_v4(),
            side: exit_side,
            order_type: OrderType::Limit,
            product_type: entry.product_type,
            qty: entry.qty,
            filled_qty: Decimal::ZERO,
            limit_price: Some(tp),
            trigger_price: None,
            avg_fill_price: None,
            time_in_force: entry.time_in_force,
            post_only: false,
            reduce_only: true,
            trail_offset: None,
            trail_is_percent: false,
            high_water_mark: None,
            disclosed_qty: None,
            parent_order_id: Some(entry.id),
            oco_group_id,
            leg_role: Some("BRACKET_TARGET".to_string()),
            status: OrderStatus::Open,
            reject_reason: None,
            created_at: now,
            updated_at: now,
        };
        reserve_order_margin(pool, &leg, Decimal::ZERO).await?;
        match engine.submit_order(leg.clone()).await {
            Ok(ExecutionOutcome::Filled { order: f, fill }) => {
                settle_fill(pool, &f, &fill).await?;
                spawned.push(f);
            }
            Ok(ExecutionOutcome::Opened { order: o }) => spawned.push(o),
            _ => {
                let _ = cancel_order_db(pool, leg.id).await;
            }
        }
    }

    if let Some(sl) = sl_price {
        let leg = Order {
            id: Uuid::new_v4(),
            account_id: entry.account_id,
            symbol_id: entry.symbol_id,
            idempotency_key: Uuid::new_v4(),
            side: exit_side,
            order_type: OrderType::SlM,
            product_type: entry.product_type,
            qty: entry.qty,
            filled_qty: Decimal::ZERO,
            limit_price: None,
            trigger_price: Some(sl),
            avg_fill_price: None,
            time_in_force: entry.time_in_force,
            post_only: false,
            reduce_only: true,
            trail_offset: None,
            trail_is_percent: false,
            high_water_mark: None,
            disclosed_qty: None,
            parent_order_id: Some(entry.id),
            oco_group_id,
            leg_role: Some(if target_price.is_some() {
                "BRACKET_SL".to_string()
            } else {
                "COVER_SL".to_string()
            }),
            status: OrderStatus::Open,
            reject_reason: None,
            created_at: now,
            updated_at: now,
        };
        reserve_order_margin(pool, &leg, Decimal::ZERO).await?;
        match engine.submit_order(leg.clone()).await {
            Ok(ExecutionOutcome::Filled { order: f, fill }) => {
                settle_fill(pool, &f, &fill).await?;
                spawned.push(f);
            }
            Ok(ExecutionOutcome::Opened { order: o }) => spawned.push(o),
            _ => {
                let _ = cancel_order_db(pool, leg.id).await;
            }
        }
    }

    Ok(spawned)
}

async fn create_gtt_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreateGttBody>,
) -> Result<(StatusCode, Json<GttRule>), (StatusCode, String)> {
    authorize_account_access(&state, &headers, body.account_id).await?;
    let dir = body.trigger_direction.to_uppercase();
    if dir != "ABOVE" && dir != "BELOW" {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            "trigger_direction must be ABOVE or BELOW".to_string(),
        ));
    }
    if !matches!(body.order_type, OrderType::Market | OrderType::Limit) {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            "GTT order_type must be MARKET or LIMIT".to_string(),
        ));
    }
    if body.order_type == OrderType::Limit && body.limit_price.is_none() {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            "GTT LIMIT order requires limit_price".to_string(),
        ));
    }
    let expires_at = Utc::now() + chrono::TimeDelta::days(body.expires_in_days.clamp(1, 365));
    let rule = create_gtt_rule(
        &state.pool,
        body.account_id,
        SymbolId(body.symbol_id),
        body.side,
        body.order_type,
        body.product_type,
        body.qty,
        body.trigger_price,
        body.limit_price,
        &dir,
        expires_at,
    )
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok((StatusCode::CREATED, Json(rule)))
}

async fn list_gtt_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<AccountFilter>,
) -> Result<Json<Vec<GttRule>>, (StatusCode, String)> {
    let scoped = resolve_scoped_account_id(&state, &headers, q.account_id).await?;
    if q.account_id.is_none()
        && scoped.is_none()
        && optional_bearer_user_id(&headers, &state.jwt_secret)?.is_some()
    {
        return Ok(Json(vec![]));
    }
    list_gtt_rules(&state.pool, scoped)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

async fn cancel_gtt_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<GttRule>, (StatusCode, String)> {
    let existing = get_gtt_rule(&state.pool, id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "GTT rule not found".to_string()))?;
    authorize_account_access(&state, &headers, existing.account_id).await?;

    cancel_gtt_rule(&state.pool, id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map(Json)
        .ok_or((
            StatusCode::CONFLICT,
            "GTT rule is not active".to_string(),
        ))
}

async fn square_off_single_position(
    pool: &PgPool,
    engine: &MatchingEngine,
    pos: &Position,
    inst: &erandil_domain::Instrument,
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

async fn run_liquidation_sweep(pool: &PgPool, engine: &MatchingEngine) -> usize {
    let Ok(accounts) = list_accounts(pool).await else {
        return 0;
    };
    let maint_rate = Decimal::new(5, 2); // 5% maintenance margin
    let mut liquidated = 0usize;

    for acc in accounts {
        let Ok(pos_insts) = list_positions_with_instruments(pool, acc.id).await else {
            continue;
        };
        let mut leveraged: Vec<(&Position, Decimal, &erandil_domain::Instrument)> = Vec::new();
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

        // Step 1: Cancel all open orders first to free blocked margin
        if let Ok(cancelled) = cancel_all_orders_db(pool, acc.id, None).await {
            for ord in cancelled {
                let _ = engine.cancel_order(ord.symbol_id, ord.id).await;
            }
        }

        // Re-check after cancelling open orders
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

        // Step 2: Market-liquidate leveraged positions and record LIQUIDATION ledger entry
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

async fn run_mis_squareoff(pool: &PgPool, engine: &MatchingEngine, exchanges: &[Exchange]) -> usize {
    let Ok(accounts) = list_accounts(pool).await else {
        return 0;
    };
    let mut squared_off = 0usize;
    for acc in accounts {
        let Ok(pos_insts) = list_positions_with_instruments(pool, acc.id).await else {
            continue;
        };
        for (pos, inst) in pos_insts {
            if pos.product_type == ProductType::Mis && exchanges.contains(&inst.exchange) {
                if square_off_single_position(pool, engine, &pos, &inst, "MIS_AUTO_SQOFF").await {
                    squared_off += 1;
                }
            }
        }
    }
    squared_off
}

async fn run_day_expiry(pool: &PgPool, engine: &MatchingEngine, exchanges: &[&str]) -> usize {
    let Ok(cancelled) = cancel_day_orders_for_exchanges(pool, exchanges).await else {
        return 0;
    };
    let count = cancelled.len();
    for ord in cancelled {
        let _ = engine.cancel_order(ord.symbol_id, ord.id).await;
    }
    count
}

async fn run_derivatives_expiry(pool: &PgPool, engine: &MatchingEngine) -> usize {
    let spots: HashMap<u32, Decimal> = engine
        .all_quotes()
        .into_iter()
        .map(|q| (q.symbol_id.0, q.ltp))
        .collect();
    settle_expired_derivatives_db(pool, &spots)
        .await
        .unwrap_or(0)
}

async fn run_perp_funding(pool: &PgPool, engine: &MatchingEngine) -> usize {
    let Ok(accounts) = list_accounts(pool).await else {
        return 0;
    };
    let funding_rate = Decimal::new(1, 4); // 0.01% = 1 bps per 8h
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
            // Longs pay funding (-), shorts receive funding (+)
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

async fn admin_run_lifecycle(
    State(state): State<AppState>,
    Json(body): Json<LifecycleRunBody>,
) -> Result<Json<LifecycleRunResponse>, (StatusCode, String)> {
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

async fn get_orders(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<AccountFilter>,
) -> Result<Json<Vec<Order>>, (StatusCode, String)> {
    let scoped = resolve_scoped_account_id(&state, &headers, q.account_id).await?;
    if q.account_id.is_none() && scoped.is_none() && optional_bearer_user_id(&headers, &state.jwt_secret)?.is_some() {
        return Ok(Json(vec![]));
    }
    list_orders(&state.pool, scoped)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

async fn get_fills(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<AccountFilter>,
) -> Result<Json<Vec<Fill>>, (StatusCode, String)> {
    let scoped = resolve_scoped_account_id(&state, &headers, q.account_id).await?;
    if q.account_id.is_none() && scoped.is_none() && optional_bearer_user_id(&headers, &state.jwt_secret)?.is_some() {
        return Ok(Json(vec![]));
    }
    list_fills(&state.pool, scoped)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

async fn get_positions(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<AccountFilter>,
) -> Result<Json<Vec<Position>>, (StatusCode, String)> {
    let scoped = resolve_scoped_account_id(&state, &headers, q.account_id).await?;
    if q.account_id.is_none() && scoped.is_none() && optional_bearer_user_id(&headers, &state.jwt_secret)?.is_some() {
        return Ok(Json(vec![]));
    }
    list_positions(&state.pool, scoped)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

async fn get_ledger(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(account_id): Path<Uuid>,
) -> Result<Json<Vec<LedgerEntry>>, (StatusCode, String)> {
    authorize_account_access(&state, &headers, account_id).await?;
    list_ledger(&state.pool, account_id)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

#[derive(Deserialize)]
struct WsQuery {
    #[serde(default)]
    mode: Option<String>,
}

async fn ws_stream(
    ws: WebSocketUpgrade,
    Query(q): Query<WsQuery>,
    State(state): State<AppState>,
) -> impl IntoResponse {
    let is_replay = q.mode.as_deref() == Some("replay");
    ws.on_upgrade(move |socket| handle_ws_client(socket, state, is_replay))
}

/// Edge-conflated (50ms latest-wins) ticks + immediate execution updates over WebSocket.
async fn handle_ws_client(socket: WebSocket, state: AppState, is_replay: bool) {
    metrics::gauge!("erandil_ws_active_connections").increment(1.0);
    let (mut sender, mut receiver) = socket.split();
    let mut tick_rx = if is_replay {
        state.replay_tick_tx.subscribe()
    } else {
        state.tick_tx.subscribe()
    };
    let mut engine_rx = if is_replay {
        state.replay_engine.subscribe_events()
    } else {
        state.engine.subscribe_events()
    };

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
            ev_res = engine_rx.recv() => {
                if let Ok(ev) = ev_res {
                    let ord = match &ev {
                        EngineEvent::OrderFilled { order, .. } => order,
                        EngineEvent::OrderPartiallyFilled { order, .. } => order,
                        EngineEvent::OrderOpened { order } => order,
                        EngineEvent::OrderCancelled { order } => order,
                    };
                    let msg = WsOrderUpdate {
                        msg_type: "order_update",
                        order: ord,
                    };
                    if let Ok(json) = serde_json::to_string(&msg) {
                        if sender.send(Message::Text(json.into())).await.is_err() {
                            break;
                        }
                    }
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

    let demo_acc = ensure_demo_account(&pool).await?;
    info!(account_id = %demo_acc.id, cash = %demo_acc.available_cash, "paper trading account ready");

    let interner = Arc::new(SymbolInterner::new());
    let synced_count = sync_interner_from_db(&pool, &interner).await?;
    info!(count = synced_count, "synced SymbolInterner from Postgres");

    let engine = Arc::new(MatchingEngine::new());
    let replay_engine = Arc::new(MatchingEngine::new());

    // Startup rehydration: reload persisted OPEN/PARTIALLY_FILLED orders into MatchingEngine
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

    // Background Full Catalog Sync: all Binance USDT pairs + all Alpaca US Equities (concurrent)
    {
        let pool_cat = pool.clone();
        let interner_cat = interner.clone();
        tokio::spawn(async move {
            let pool_b = pool_cat.clone();
            let interner_b = interner_cat.clone();
            let binance_task = tokio::spawn(async move {
                match fetch_binance_spot_catalog().await {
                    Ok(binance_items) => {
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
                        match bulk_upsert_catalog(&pool_b, &interner_b, &rows).await {
                            Ok(inserted) => info!(total, inserted, "synced Binance Spot full catalog"),
                            Err(e) => warn!(error = %e, "Binance catalog upsert failed"),
                        }
                    }
                    Err(e) => warn!(error = %e, "fetch_binance_spot_catalog failed"),
                }
            });

            let alpaca_task = tokio::spawn(async move {
                if let Some(cfg) = AlpacaConfig::from_env() {
                    match fetch_alpaca_us_catalog(&cfg).await {
                        Ok(us_items) => {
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
                            match bulk_upsert_catalog(&pool_cat, &interner_cat, &rows).await {
                                Ok(inserted) => {
                                    info!(total, inserted, "synced Alpaca US Equities full catalog")
                                }
                                Err(e) => warn!(error = %e, "Alpaca catalog upsert failed"),
                            }
                        }
                        Err(e) => warn!(error = %e, "fetch_alpaca_us_catalog failed"),
                    }
                }
            });

            let _ = tokio::join!(binance_task, alpaca_task);
        });
    }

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

    // Stage 1: Live 24/7 Binance public WebSocket feed (with dynamic subscribe/unsubscribe)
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

    // Zero-key Yahoo Finance .NS/.BO on-demand poller
    {
        let watched_ref = yahoo_watched.clone();
        let interner_ref = interner.clone();
        let tx = tick_tx.clone();
        tokio::spawn(async move {
            run_yahoo_poller(watched_ref, interner_ref, tx).await;
        });
    }

    // Stage 3: Indian NSE Equity + NIFTY Futures + Option Chain feed
    {
        let feed = SimulatedNseFeed::new(interner.clone());
        let tx = tick_tx.clone();
        tokio::spawn(async move {
            if let Err(e) = feed.run(tx).await {
                error!(error = %e, "SimulatedNseFeed exited");
            }
        });
    }

    // Stage 4: Live Binance USD-M Perpetuals WebSocket + Live Alpaca IEX (or Simulated US fallback)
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
                match fetch_alpaca_1m_bars(&cfg_bf, &["AAPL", "NVDA", "SPY"], &interner_us, 200)
                    .await
                {
                    Ok(candles) => {
                        let count = candles.len();
                        if let Err(e) = upsert_candles_1m(&pool_us, &candles).await {
                            warn!(error = %e, "failed to store Alpaca 1m bars");
                        } else {
                            info!(count, "backfilled Alpaca IEX 1m bars into TimescaleDB");
                        }
                    }
                    Err(e) => warn!(error = %e, "failed to fetch Alpaca 1m bars"),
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

    // Hot-path tick dispatcher: Engine + CandleAggregator (zero network I/O on hot path)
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

    // Async Redis L1 quote cache writer (decoupled from engine hot path)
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

    // Stage 5: Replay tick dispatcher + resting settlement listener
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
                match ev {
                    EngineEvent::OrderFilled { order, fill }
                    | EngineEvent::OrderPartiallyFilled { order, fill } => {
                        if let Err(e) = settle_fill(&pool_r, &order, &fill).await {
                            error!(order_id = %order.id, error = %e, "failed to settle replay fill");
                        }
                    }
                    _ => {}
                }
            }
        });
    }

    let pending_brackets = Arc::new(DashMap::<Uuid, (Option<Decimal>, Option<Decimal>)>::new());

    // Stage 2: Async settlement listener for resting Limit/SL/TrailingSL orders + OCO cancellation + Bracket leg spawn
    {
        let mut ev_rx = engine.subscribe_events();
        let pool_settle = pool.clone();
        let engine_settle = engine.clone();
        let pending_brackets_settle = pending_brackets.clone();
        tokio::spawn(async move {
            while let Ok(ev) = ev_rx.recv().await {
                match ev {
                    EngineEvent::OrderFilled { order, fill }
                    | EngineEvent::OrderPartiallyFilled { order, fill } => {
                        if let Err(e) = settle_fill(&pool_settle, &order, &fill).await {
                            error!(order_id = %order.id, error = %e, "failed to settle resting fill");
                        } else {
                            metrics::counter!("erandil_fills_executed_total").increment(1);
                            if order.status == OrderStatus::Filled {
                                if let Some((_, (tgt, sl))) = pending_brackets_settle.remove(&order.id) {
                                    let _ = spawn_bracket_or_cover_legs(&pool_settle, &engine_settle, &order, tgt, sl).await;
                                }
                                if let Some(oco_id) = order.oco_group_id {
                                    if let Ok(cancelled) =
                                        cancel_oco_siblings_db(&pool_settle, oco_id, order.id).await
                                    {
                                        for sib in cancelled {
                                            let _ = engine_settle.cancel_order(sib.symbol_id, sib.id).await;
                                        }
                                    }
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
        });
    }

    // Stage E2: Background GTT Rule Evaluator (every 1s)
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
                    let pos_qty = get_position_qty(&pool_gtt, rule.account_id, rule.symbol_id, rule.product_type)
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

    // Stage 2: Background Ledger Invariant Auditor (runs every 15s)
    {
        let pool_audit = pool.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(15));
            loop {
                ticker.tick().await;
                if let Ok(accounts) = list_accounts(&pool_audit).await {
                    for acc in accounts {
                        match audit_account_invariant(&pool_audit, acc.id).await {
                            Ok(diff) => {
                                metrics::gauge!("erandil_ledger_invariant_discrepancy", "account_id" => acc.id.to_string())
                                    .set(diff.to_string().parse::<f64>().unwrap_or(0.0));
                                if diff > Decimal::ZERO {
                                    error!(account_id = %acc.id, %diff, "P0 LEDGER INVARIANT VIOLATION");
                                }
                            }
                            Err(e) => warn!(account_id = %acc.id, error = %e, "invariant audit failed"),
                        }
                    }
                }
            }
        });
    }

    // Stage E4: Live Liquidation Daemon (runs every 2s)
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

    // Stage E4: Market Schedule & 8h Perp Funding Daemon (runs every 30s)
    {
        let pool_cron = pool.clone();
        let engine_cron = engine.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(30));
            let mut fired_keys: HashSet<String> = HashSet::new();
            loop {
                ticker.tick().await;
                let now_utc = Utc::now();
                let ist = now_utc + chrono::TimeDelta::minutes(330);
                let est = now_utc - chrono::TimeDelta::hours(5);

                // 15:15 IST -> India MIS Auto-Square-Off
                if ist.hour() == 15 && ist.minute() == 15 {
                    let key = format!("MIS_IN_{}", ist.format("%Y-%m-%d"));
                    if fired_keys.insert(key) {
                        let _ = run_mis_squareoff(
                            &pool_cron,
                            &engine_cron,
                            &[Exchange::Nse, Exchange::Bse, Exchange::Nfo],
                        )
                        .await;
                    }
                }

                // 15:30 IST -> India DAY Order Expiry & Derivatives Expiry Settlement
                if ist.hour() == 15 && ist.minute() == 30 {
                    let key = format!("EXP_IN_{}", ist.format("%Y-%m-%d"));
                    if fired_keys.insert(key) {
                        let _ = run_day_expiry(&pool_cron, &engine_cron, &["NSE", "BSE", "NFO"]).await;
                        let _ = run_derivatives_expiry(&pool_cron, &engine_cron).await;
                    }
                }

                // 15:45 EST -> US MIS Auto-Square-Off
                if est.hour() == 15 && est.minute() == 45 {
                    let key = format!("MIS_US_{}", est.format("%Y-%m-%d"));
                    if fired_keys.insert(key) {
                        let _ = run_mis_squareoff(
                            &pool_cron,
                            &engine_cron,
                            &[Exchange::Nasdaq, Exchange::Nyse],
                        )
                        .await;
                    }
                }

                // 16:00 EST -> US DAY Order Expiry
                if est.hour() == 16 && est.minute() == 0 {
                    let key = format!("EXP_US_{}", est.format("%Y-%m-%d"));
                    if fired_keys.insert(key) {
                        let _ = run_day_expiry(&pool_cron, &engine_cron, &["NASDAQ", "NYSE"]).await;
                    }
                }

                // 00:00, 08:00, 16:00 UTC -> Crypto Perp 8h Funding Rate
                if matches!(now_utc.hour(), 0 | 8 | 16) && now_utc.minute() == 0 {
                    let key = format!("FUND_{}_{}", now_utc.format("%Y-%m-%d"), now_utc.hour());
                    if fired_keys.insert(key) {
                        let _ = run_perp_funding(&pool_cron, &engine_cron).await;
                    }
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
        .route("/api/v1/gtt/{id}", axum::routing::delete(cancel_gtt_handler))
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
