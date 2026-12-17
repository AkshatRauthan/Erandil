use crate::state::AppState;
use axum::{Json, extract::State, http::StatusCode};
use chrono::{DateTime, Utc};
use erandil_analytics::portfolio_backtest::{
    PortfolioBacktestRequest, PortfolioBacktestResult, run_portfolio_backtest,
};
use erandil_analytics::wfa::{
    BarPoint, OptimizationObjective, ParamAxis, ParamGrid2DResult, WfaConfig, WfaReport,
    run_param_grid_2d, run_wfa,
};
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde::Deserialize;
use std::collections::BTreeMap;

async fn load_bars_for_symbol(
    state: &AppState,
    symbol: &str,
    limit: i64,
) -> Result<Vec<BarPoint>, (StatusCode, String)> {
    let sid = state
        .interner
        .get_id(symbol)
        .map(|s| s.0 as i32)
        .ok_or((StatusCode::NOT_FOUND, format!("unknown symbol: {symbol}")))?;

    let rows = sqlx::query_as::<_, (DateTime<Utc>, Decimal)>(
        r#"
        SELECT time, close
        FROM candles_1m
        WHERE symbol_id = $1
        ORDER BY time DESC
        LIMIT $2
        "#,
    )
    .bind(sid)
    .bind(limit.clamp(50, 10_000))
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut bars: Vec<BarPoint> = rows
        .into_iter()
        .rev()
        .map(|(time, close)| BarPoint {
            time,
            close: close.to_f64().unwrap_or(0.0),
        })
        .collect();

    if bars.is_empty()
        && let Some(tick) = state.engine.latest_quote(erandil_domain::SymbolId(sid as u32))
    {
        let base = tick.ltp.to_f64().unwrap_or(100.0);
        let now = Utc::now();
        bars = (0..300)
            .map(|i| BarPoint {
                time: now - chrono::TimeDelta::minutes(300 - i),
                close: base * (1.0 + (i as f64 * 0.15).sin() * 0.015),
            })
            .collect();
    }

    Ok(bars)
}

#[derive(Deserialize)]
pub struct WfaApiRequest {
    pub symbol: String,
    pub anchored: Option<bool>,
    pub is_window_bars: Option<usize>,
    pub oos_window_bars: Option<usize>,
    pub objective: Option<OptimizationObjective>,
    pub param_axes: Option<Vec<ParamAxis>>,
}

pub async fn run_wfa_handler(
    State(state): State<AppState>,
    Json(body): Json<WfaApiRequest>,
) -> Result<Json<WfaReport>, (StatusCode, String)> {
    let bars = load_bars_for_symbol(&state, &body.symbol, 4000).await?;
    let cfg = WfaConfig {
        anchored: body.anchored.unwrap_or(false),
        is_window_bars: body.is_window_bars.unwrap_or(120).max(20),
        oos_window_bars: body.oos_window_bars.unwrap_or(40).max(10),
        objective: body.objective.unwrap_or(OptimizationObjective::Sharpe),
        param_axes: body.param_axes.unwrap_or_else(|| {
            vec![
                ParamAxis { name: "fast_ema".into(), values: vec![5.0, 9.0, 13.0] },
                ParamAxis { name: "slow_ema".into(), values: vec![21.0, 34.0, 50.0] },
            ]
        }),
        max_grid_combinations: 400,
    };

    run_wfa(&bars, &cfg)
        .map(Json)
        .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

#[derive(Deserialize)]
pub struct Heatmap2DApiRequest {
    pub symbol: String,
    pub x_param: Option<String>,
    pub y_param: Option<String>,
    pub x_values: Vec<f64>,
    pub y_values: Vec<f64>,
}

pub async fn run_heatmap_2d_handler(
    State(state): State<AppState>,
    Json(body): Json<Heatmap2DApiRequest>,
) -> Result<Json<ParamGrid2DResult>, (StatusCode, String)> {
    let bars = load_bars_for_symbol(&state, &body.symbol, 2000).await?;
    run_param_grid_2d(
        &bars,
        body.x_param.as_deref().unwrap_or("fast_ema"),
        body.y_param.as_deref().unwrap_or("slow_ema"),
        &body.x_values,
        &body.y_values,
        400,
    )
    .map(Json)
    .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

pub async fn run_portfolio_backtest_handler(
    State(state): State<AppState>,
    Json(body): Json<PortfolioBacktestRequest>,
) -> Result<Json<PortfolioBacktestResult>, (StatusCode, String)> {
    let mut leg_bars = BTreeMap::new();
    for leg in &body.legs {
        let bars = load_bars_for_symbol(&state, &leg.symbol, 1500).await?;
        leg_bars.insert(leg.leg_id.clone(), bars);
    }

    run_portfolio_backtest(&body, &leg_bars)
        .map(Json)
        .map_err(|e| (StatusCode::BAD_REQUEST, e))
}
