use crate::state::AppState;
use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use erandil_domain::{
    AssetClass, Candle, Exchange, MarketTick, OptionGreeks, SymbolId, black_scholes_greeks,
    implied_volatility,
};
use erandil_feed::{
    DynamicFeedCmd,
    angelone::fetch_angelone_candles_before,
    binance::fetch_binance_klines_before,
    india::AngelOneConfig,
    replay::{ReplayController, ReplaySessionInfo},
    us::{AlpacaConfig, fetch_alpaca_1m_bars},
    yahoo::{fetch_yahoo_1m_candles, to_yahoo_symbol},
};
use erandil_storage::{
    SearchInstrumentRow, bulk_upsert_catalog, get_instrument, query_candles, query_candles_before,
    search_instruments, upsert_candles_1m,
};
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Serialize)]
pub struct InstrumentItem {
    pub symbol_id: u32,
    pub instrument_key: String,
}

#[derive(Deserialize)]
pub struct CandleQuery {
    pub symbol_id: u32,
    #[serde(default = "default_interval")]
    pub interval: String,
    #[serde(default = "default_limit")]
    pub limit: i64,
    #[serde(default)]
    pub before: Option<i64>,
}

fn default_interval() -> String {
    "1m".to_string()
}

fn default_limit() -> i64 {
    100
}

#[derive(Deserialize)]
pub struct SearchQuery {
    #[serde(default)]
    pub q: String,
    #[serde(default)]
    pub exchange: Option<String>,
    #[serde(default = "default_search_limit")]
    pub limit: i64,
}

fn default_search_limit() -> i64 {
    25
}

#[derive(Deserialize)]
pub struct ResolveSymbolBody {
    pub exchange: Exchange,
    pub symbol: String,
}

#[derive(Serialize)]
pub struct OptionChainLeg {
    pub symbol_id: u32,
    pub instrument_key: String,
    pub ltp: Option<Decimal>,
    pub bid: Option<Decimal>,
    pub ask: Option<Decimal>,
    pub open_interest: Option<u64>,
    pub greeks: Option<OptionGreeks>,
}

#[derive(Serialize)]
pub struct OptionChainRow {
    pub strike: i32,
    pub ce: OptionChainLeg,
    pub pe: OptionChainLeg,
}

#[derive(Serialize)]
pub struct OptionChainResponse {
    pub underlying: &'static str,
    pub spot_price: Option<Decimal>,
    pub expiry: &'static str,
    pub strikes: Vec<OptionChainRow>,
}

#[derive(Deserialize)]
pub struct StartReplayBody {
    pub symbol_id: u32,
    #[serde(default = "default_interval")]
    pub interval: String,
    #[serde(default = "default_limit")]
    pub limit: i64,
    #[serde(default = "default_speed")]
    pub speed: u32,
}

fn default_speed() -> u32 {
    1
}

#[derive(Deserialize)]
pub struct ControlReplayBody {
    pub action: String,
    pub speed: Option<u32>,
    pub seek_index: Option<usize>,
}

pub async fn list_instruments(State(state): State<AppState>) -> Json<Vec<InstrumentItem>> {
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

pub async fn list_quotes(State(state): State<AppState>) -> Json<Vec<MarketTick>> {
    let mut quotes = state.engine.all_quotes();
    quotes.sort_by_key(|q| q.symbol_id.0);
    Json(quotes)
}

pub async fn search_instruments_handler(
    State(state): State<AppState>,
    Query(sq): Query<SearchQuery>,
) -> Result<Json<Vec<SearchInstrumentRow>>, (StatusCode, String)> {
    search_instruments(&state.pool, &sq.q, sq.exchange.as_deref(), sq.limit)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

pub async fn resolve_instrument_handler(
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

pub async fn subscribe_symbol_handler(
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

pub async fn unsubscribe_symbol_handler(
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

pub async fn get_candles(
    State(state): State<AppState>,
    Query(q): Query<CandleQuery>,
) -> Result<Json<Vec<Candle>>, (StatusCode, String)> {
    let sid = SymbolId(q.symbol_id);
    let before_dt = q
        .before
        .and_then(|sec| chrono::DateTime::from_timestamp(sec, 0));
    let mut candles = query_candles_before(&state.pool, sid, &q.interval, q.limit, before_dt)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let interval_secs: i64 = match q.interval.as_str() {
        "1m" => 60,
        "5m" => 300,
        "15m" => 900,
        "1h" => 3600,
        "1d" => 86400,
        _ => 60,
    };
    let is_stale_latest = q.before.is_none()
        && candles
            .last()
            .map(|c| (chrono::Utc::now() - c.time).num_seconds() > interval_secs * 2)
            .unwrap_or(true);
    let needs_backfill = candles.is_empty()
        || (q.interval != "1m" && candles.len() < 30)
        || (q.before.is_some() && candles.len() < 50)
        || (AngelOneConfig::from_env().is_some() && candles.len() < 200)
        || is_stale_latest
        || candles.len() < (q.limit as usize).min(500);

    if needs_backfill && let Ok(Some(inst)) = get_instrument(&state.pool, sid).await {
        let end_ms = q.before.map(|sec| sec * 1000 - 1);
        match inst.exchange {
            Exchange::Binance => {
                let is_perp = inst.symbol.ends_with("_PERP");
                if let Ok(bars) =
                    fetch_binance_klines_before(&inst.symbol, sid, &q.interval, 1000, is_perp, end_ms)
                        .await
                    && !bars.is_empty()
                {
                    if q.interval == "1m" {
                        let pool_bg = state.pool.clone();
                        let bars_bg = bars.clone();
                        tokio::spawn(async move {
                            let _ = upsert_candles_1m(&pool_bg, &bars_bg).await;
                        });
                    }
                    candles = bars;
                }
            }
            Exchange::Nasdaq | Exchange::Nyse => {
                if q.before.is_none()
                    && candles.is_empty()
                    && let Some(cfg) = AlpacaConfig::from_env()
                    && let Ok(bars) =
                        fetch_alpaca_1m_bars(&cfg, &[inst.symbol.as_str()], &state.interner, 500)
                            .await
                    && !bars.is_empty()
                {
                    let pool_bg = state.pool.clone();
                    let bars_bg = bars.clone();
                    tokio::spawn(async move {
                        let _ = upsert_candles_1m(&pool_bg, &bars_bg).await;
                    });
                    candles = bars;
                }
            }
            Exchange::Nse | Exchange::Bse | Exchange::Nfo => {
                if let Some(cfg) = AngelOneConfig::from_env() {
                    let days = match q.interval.as_str() {
                        "1m" => 15,
                        "5m" | "15m" => 45,
                        "1h" => 180,
                        _ => 730,
                    };
                    if let Ok(bars) = fetch_angelone_candles_before(
                        &cfg,
                        &inst.instrument_key,
                        sid,
                        &q.interval,
                        days,
                        before_dt,
                    )
                    .await
                        && !bars.is_empty()
                    {
                        if q.interval == "1m" {
                            let pool_bg = state.pool.clone();
                            let bars_bg = bars.clone();
                            tokio::spawn(async move {
                                let _ = upsert_candles_1m(&pool_bg, &bars_bg).await;
                            });
                        }
                        candles = bars;
                    }
                }
                if q.before.is_none()
                    && candles.is_empty()
                    && matches!(inst.exchange, Exchange::Nse | Exchange::Bse)
                {
                    let ysym = to_yahoo_symbol(&inst.symbol, &inst.exchange.to_string());
                    if let Ok((bars, _)) = fetch_yahoo_1m_candles(&ysym, sid).await
                        && !bars.is_empty()
                    {
                        let pool_bg = state.pool.clone();
                        let bars_bg = bars.clone();
                        tokio::spawn(async move {
                            let _ = upsert_candles_1m(&pool_bg, &bars_bg).await;
                        });
                        candles = bars;
                    }
                }
            }
        }
    }

    Ok(Json(candles))
}

#[derive(Deserialize)]
pub struct OptionChainQuery {
    pub underlying: Option<String>,
}

pub async fn get_option_chain(
    State(state): State<AppState>,
    Query(q): Query<OptionChainQuery>,
) -> Json<OptionChainResponse> {
    let raw_u = q.underlying.as_deref().unwrap_or("NIFTY").to_uppercase();
    let (u_code, spot_key, step, default_spot): (&str, &str, i32, f64) =
        if raw_u.contains("BANKNIFTY") {
            ("BANKNIFTY", "NSE:BANKNIFTY", 100, 52400.0)
        } else if raw_u.contains("FINNIFTY") {
            ("FINNIFTY", "NSE:FINNIFTY", 50, 24200.0)
        } else {
            ("NIFTY", "NSE:NIFTY50", 50, 25600.0)
        };

    let spot_tick = state
        .interner
        .get_id(spot_key)
        .and_then(|id| state.engine.latest_quote(id));
    let spot_price = spot_tick.as_ref().map(|t| t.ltp);
    let spot_f64 = spot_price
        .and_then(|d| d.to_f64())
        .filter(|&v| v > 0.0)
        .unwrap_or(default_spot);

    let t_years = 7.0 / 365.0;
    let r = 0.065;
    let atm = ((spot_f64 / step as f64).round() as i32) * step;

    let build_leg = |strike: i32, is_call: bool| -> OptionChainLeg {
        let suffix = if is_call { "CE" } else { "PE" };
        let key = format!("NFO:{u_code}26DEC{strike}{suffix}");
        let sym_id = state.interner.intern(&key);
        let tick = state.engine.latest_quote(sym_id);

        let k_f64 = strike as f64;
        let intrinsic = if is_call {
            (spot_f64 - k_f64).max(0.0)
        } else {
            (k_f64 - spot_f64).max(0.0)
        };
        let dist_steps = ((strike - atm).abs() as f64) / (step as f64);
        let time_val = (spot_f64 * 0.0055 * (-0.18 * dist_steps).exp()).max(2.0);
        let synth_ltp_f = (intrinsic + time_val).max(1.0);
        let synth_ltp = Decimal::from_f64_retain((synth_ltp_f * 20.0).round() / 20.0);
        let synth_oi = ((180_000.0 * (-0.12 * dist_steps).exp())
            * if (is_call && strike >= atm) || (!is_call && strike <= atm) {
                1.35
            } else {
                0.75
            }) as u64;

        let mkt_ltp = tick.as_ref().and_then(|t| t.ltp.to_f64()).unwrap_or(synth_ltp_f);
        let iv = implied_volatility(mkt_ltp, spot_f64, k_f64, t_years, r, is_call);
        let greeks = Some(black_scholes_greeks(spot_f64, k_f64, t_years, r, iv, is_call));

        OptionChainLeg {
            symbol_id: sym_id.0,
            instrument_key: key,
            ltp: tick.as_ref().map(|t| t.ltp).or(synth_ltp),
            bid: tick.as_ref().map(|t| t.bid).or(synth_ltp),
            ask: tick.as_ref().map(|t| t.ask).or(synth_ltp),
            open_interest: tick.and_then(|t| t.open_interest).or(Some(synth_oi)),
            greeks,
        }
    };

    let strikes = ((atm - 5 * step)..=(atm + 5 * step))
        .step_by(step as usize)
        .map(|strike| OptionChainRow {
            strike,
            ce: build_leg(strike, true),
            pe: build_leg(strike, false),
        })
        .collect();

    let underlying_static: &'static str = match u_code {
        "BANKNIFTY" => "NSE:BANKNIFTY",
        "FINNIFTY" => "NSE:FINNIFTY",
        _ => "NSE:NIFTY50",
    };

    Json(OptionChainResponse {
        underlying: underlying_static,
        spot_price: spot_price.or_else(|| Decimal::from_f64_retain(spot_f64)),
        expiry: "2026-12-31",
        strikes,
    })
}

pub async fn start_replay(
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

pub async fn list_replays(State(state): State<AppState>) -> Json<Vec<ReplaySessionInfo>> {
    Json(
        state
            .replay_sessions
            .iter()
            .map(|r| r.value().info())
            .collect(),
    )
}

pub async fn control_replay(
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

#[derive(Deserialize)]
pub struct FnoAtmPackQuery {
    pub underlying: Option<String>,
}

#[derive(Serialize)]
pub struct FnoAtmPackResponse {
    pub spot_key: String,
    pub future_key: String,
    pub atm_strike: i32,
    pub ce_key: String,
    pub pe_key: String,
}

pub async fn get_fno_atm_pack(
    State(state): State<AppState>,
    Query(q): Query<FnoAtmPackQuery>,
) -> Json<FnoAtmPackResponse> {
    let underlying = q.underlying.as_deref().unwrap_or("NSE:NIFTY50");
    let spot_px = state
        .interner
        .get_id(underlying)
        .and_then(|id| state.engine.latest_quote(id))
        .and_then(|t| t.ltp.to_f64())
        .unwrap_or(24650.0);
    let atm_strike = (((spot_px / 50.0).round() as i32) * 50).clamp(24400, 24900);
    let future_key = if underlying.contains("BANKNIFTY") {
        "NFO:BANKNIFTY_FUT".to_string()
    } else if underlying.contains("FINNIFTY") {
        "NFO:FINNIFTY_FUT".to_string()
    } else {
        "NFO:NIFTY_FUT".to_string()
    };
    Json(FnoAtmPackResponse {
        spot_key: underlying.to_string(),
        future_key,
        atm_strike,
        ce_key: format!("NFO:NIFTY26DEC{atm_strike}CE"),
        pe_key: format!("NFO:NIFTY26DEC{atm_strike}PE"),
    })
}
