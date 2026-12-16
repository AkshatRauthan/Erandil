pub mod auth;
pub mod market;
pub mod positions;

use crate::daemons::lifecycle::admin_run_lifecycle;
use crate::modules::{
    analytics::{
        get_analytics_equity_curve, get_analytics_exposure, get_analytics_summary,
        get_analytics_trades,
    },
    orders::{
        cancel_all_orders, cancel_gtt_handler, cancel_order, create_gtt_handler,
        execute_basket_order, get_orders, list_gtt_handler, modify_order, place_order,
    },
};
use crate::state::AppState;
use crate::ws::ws_stream;
use axum::{
    Json, Router,
    extract::State,
    routing::{delete, get, patch, post},
};
use serde::Serialize;
use tower_http::cors::CorsLayer;

#[derive(Serialize)]
pub struct HealthResponse {
    pub status: &'static str,
    pub service: &'static str,
    pub version: &'static str,
}

pub async fn health() -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        service: "erandil-api",
        version: env!("CARGO_PKG_VERSION"),
    })
}

pub async fn metrics_endpoint(State(state): State<AppState>) -> String {
    state.metrics_handle.render()
}

pub fn build_router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/metrics", get(metrics_endpoint))
        .route("/api/v1/auth/register", post(auth::auth_register))
        .route("/api/v1/auth/otp/send", post(auth::auth_send_otp))
        .route("/api/v1/auth/otp/verify", post(auth::auth_verify_otp))
        .route("/api/v1/auth/login", post(auth::auth_login))
        .route("/api/v1/auth/refresh", post(auth::auth_refresh))
        .route("/api/v1/auth/logout", post(auth::auth_logout))
        .route("/api/v1/auth/me", get(auth::auth_me))
        .route("/api/v1/auth/mfa/totp/setup", post(auth::auth_totp_setup))
        .route("/api/v1/auth/mfa/totp/enable", post(auth::auth_totp_enable))
        .route("/api/v1/auth/mfa/totp/disable", post(auth::auth_totp_disable))
        .route("/api/v1/instruments", get(market::list_instruments))
        .route("/api/v1/instruments/search", get(market::search_instruments_handler))
        .route("/api/v1/instruments/resolve", post(market::resolve_instrument_handler))
        .route(
            "/api/v1/symbols/{symbol_id}/subscribe",
            post(market::subscribe_symbol_handler).delete(market::unsubscribe_symbol_handler),
        )
        .route("/api/v1/quotes", get(market::list_quotes))
        .route("/api/v1/candles", get(market::get_candles))
        .route("/api/v1/option-chain", get(market::get_option_chain))
        .route("/api/v1/accounts", get(positions::get_accounts))
        .route("/api/v1/accounts/{id}/reset", post(positions::reset_account_handler))
        .route("/api/v1/replay/sessions", post(market::start_replay).get(market::list_replays))
        .route("/api/v1/replay/sessions/{id}", patch(market::control_replay))
        .route("/api/v1/orders", post(place_order).get(get_orders).delete(cancel_all_orders))
        .route("/api/v1/orders/basket", post(execute_basket_order))
        .route("/api/v1/orders/{id}", patch(modify_order).delete(cancel_order))
        .route("/api/v1/gtt", post(create_gtt_handler).get(list_gtt_handler))
        .route("/api/v1/gtt/{id}", delete(cancel_gtt_handler))
        .route("/api/v1/fills", get(positions::get_fills))
        .route("/api/v1/positions", get(positions::get_positions))
        .route("/api/v1/positions/exit", post(positions::exit_positions))
        .route("/api/v1/positions/reverse", post(positions::reverse_position))
        .route("/api/v1/admin/lifecycle/run", post(admin_run_lifecycle))
        .route("/api/v1/analytics/summary", get(get_analytics_summary))
        .route("/api/v1/analytics/equity-curve", get(get_analytics_equity_curve))
        .route("/api/v1/analytics/trades", get(get_analytics_trades))
        .route("/api/v1/analytics/exposure", get(get_analytics_exposure))
        .route("/api/v1/ledger/{account_id}", get(positions::get_ledger))
        .route("/ws/stream", get(ws_stream))
        .layer(CorsLayer::permissive())
        .with_state(state)
}
