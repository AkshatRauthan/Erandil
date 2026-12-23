pub mod auth;
pub mod market;
pub mod positions;
pub mod settings;

use crate::daemons::lifecycle::admin_run_lifecycle;
use crate::modules::{
    alerts::{
        create_alert, delete_alert, enroll_challenge, get_challenges, list_alert_history,
        list_alerts, patch_alert, reset_challenge,
    },
    analytics::{
        get_analytics_equity_curve, get_analytics_exposure, get_analytics_summary,
        get_analytics_trades, get_crypto_risk, get_equity_curve_advanced, get_fno_stress,
        get_fx_attribution, get_fx_rates, get_quant_attribution, get_quant_summary,
        get_tax_estimate,
    },
    backtest::{
        list_strategies, run_backtest_handler, run_heatmap_2d_handler,
        run_portfolio_backtest_handler, run_wfa_handler, save_strategy,
    },
    coach::{
        activate_cooldown, copilot_chat, generate_coaching_report, get_coach_snapshot,
        list_coaching_reports,
    },
    developer::{
        create_api_key, create_inbound_webhook, create_webhook, delete_webhook, deploy_strategy,
        get_developer_telemetry, get_order_queue_telemetry, get_system_telemetry,
        inbound_webhook_trigger, kill_all_strategies, list_api_keys, list_deployment_logs,
        list_deployments, list_inbound_webhooks, list_webhook_deliveries, list_webhooks,
        patch_deployment_status, ping_webhook, retry_dlq_order, retry_webhook_delivery,
        revoke_api_key, rotate_api_key,
    },
    journal::{
        get_journal_attribution, get_journal_calendar, get_journal_day, get_trade_replay_context,
        get_trade_timeline, list_journal_trades, put_journal_day, upsert_journal_trade,
    },
    markets_intel::handlers::{get_crypto_derivatives, get_equity_overview, get_fno_cockpit},
    orders::{
        cancel_all_orders, cancel_gtt_handler, cancel_order, create_gtt_handler,
        execute_basket_order, get_orders, get_rms_status, list_gtt_handler, modify_order,
        place_order, preview_order,
    },
    profile::{get_fx_macro, get_integrated_calendar, get_integrated_day, get_profile_overview},
    prop::{
        get_prop_challenge, get_public_tearsheet, list_prop_challenges, start_prop_challenge,
        upsert_public_profile, verify_public_tearsheet,
    },
};
use crate::state::AppState;
use crate::ws::ws_stream;
use crate::ws_dev::ws_dev_stream;
use axum::{
    Json, Router,
    extract::State,
    routing::{delete, get, patch, post, put},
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
        .route(
            "/api/v1/settings/preferences",
            get(settings::get_preferences).patch(settings::patch_preferences),
        )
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
        .route("/api/v1/accounts/{id}/fill-mode", patch(settings::patch_account_fill_mode))
        .route("/api/v1/replay/sessions", post(market::start_replay).get(market::list_replays))
        .route("/api/v1/replay/sessions/{id}", patch(market::control_replay))
        .route("/api/v1/openapi.json", get(crate::openapi::get_openapi_json))
        .route("/api/v1/orders", post(place_order).get(get_orders).delete(cancel_all_orders))
        .route("/api/v1/orders/preview", post(preview_order))
        .route("/api/v1/rms/status", get(get_rms_status))
        .route("/api/v1/rms/cooldown", post(activate_cooldown))
        .route("/api/v1/analytics/coach-snapshot", get(get_coach_snapshot))
        .route("/api/v1/coach/reports", get(list_coaching_reports))
        .route("/api/v1/coach/reports/generate", post(generate_coaching_report))
        .route("/api/v1/copilot/chat", post(copilot_chat))
        .route("/api/v1/public/tearsheet/{handle}/{segment}", get(get_public_tearsheet))
        .route("/api/v1/public/tearsheet/{handle}/{segment}/verify", get(verify_public_tearsheet))
        .route("/api/v1/profile/public", put(upsert_public_profile))
        .route("/api/v1/prop/challenges", get(list_prop_challenges))
        .route("/api/v1/prop/challenges/start", post(start_prop_challenge))
        .route("/api/v1/prop/challenges/{id}", get(get_prop_challenge))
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
        .route("/api/v1/analytics/quant-summary", get(get_quant_summary))
        .route("/api/v1/analytics/equity-curve-advanced", get(get_equity_curve_advanced))
        .route("/api/v1/analytics/attribution", get(get_quant_attribution))
        .route("/api/v1/analytics/fno-stress", get(get_fno_stress))
        .route("/api/v1/analytics/crypto-risk", get(get_crypto_risk))
        .route("/api/v1/analytics/fx-attribution", get(get_fx_attribution))
        .route("/api/v1/analytics/tax-estimate", get(get_tax_estimate))
        .route("/api/v1/fx/rates", get(get_fx_rates))
        .route("/api/v1/markets/fno/atm-pack", get(market::get_fno_atm_pack))
        .route("/api/v1/markets/equity/overview", get(get_equity_overview))
        .route("/api/v1/markets/fno/cockpit", get(get_fno_cockpit))
        .route("/api/v1/markets/crypto/derivatives", get(get_crypto_derivatives))
        .route("/api/v1/journal/trades", get(list_journal_trades))
        .route("/api/v1/journal/trades/{trade_id}", patch(upsert_journal_trade))
        .route("/api/v1/journal/trades/{trade_id}/replay-context", get(get_trade_replay_context))
        .route("/api/v1/journal/trades/{trade_id}/timeline", get(get_trade_timeline))
        .route("/api/v1/journal/calendar", get(get_journal_calendar))
        .route("/api/v1/journal/day/{date}", get(get_journal_day).put(put_journal_day))
        .route("/api/v1/journal/integrated/calendar", get(get_integrated_calendar))
        .route("/api/v1/journal/integrated/day/{date}", get(get_integrated_day))
        .route("/api/v1/journal/analytics/attribution", get(get_journal_attribution))
        .route("/api/v1/profile/overview", get(get_profile_overview))
        .route("/api/v1/profile/fx-macro", get(get_fx_macro))
        .route("/api/v1/backtest/run", post(run_backtest_handler))
        .route("/api/v1/backtest/wfa", post(run_wfa_handler))
        .route("/api/v1/backtest/heatmap-2d", post(run_heatmap_2d_handler))
        .route("/api/v1/backtest/portfolio", post(run_portfolio_backtest_handler))
        .route("/api/v1/backtest/strategies", get(list_strategies).post(save_strategy))
        .route("/api/v1/alerts", get(list_alerts).post(create_alert))
        .route("/api/v1/alerts/history", get(list_alert_history))
        .route("/api/v1/alerts/{id}", patch(patch_alert).delete(delete_alert))
        .route("/api/v1/challenges", get(get_challenges))
        .route("/api/v1/challenges/{code}/enroll", post(enroll_challenge))
        .route("/api/v1/challenges/{code}/reset", post(reset_challenge))
        .route("/api/v1/strategies/deployments", get(list_deployments).post(deploy_strategy))
        .route("/api/v1/strategies/deployments/kill-all", post(kill_all_strategies))
        .route("/api/v1/strategies/deployments/{id}/status", patch(patch_deployment_status))
        .route("/api/v1/strategies/deployments/{id}/logs", get(list_deployment_logs))
        .route("/api/v1/orders/queue/telemetry", get(get_order_queue_telemetry))
        .route("/api/v1/orders/queue/dlq/{id}/retry", post(retry_dlq_order))
        .route("/api/v1/system/telemetry", get(get_system_telemetry))
        .route("/api/v1/developer/keys", get(list_api_keys).post(create_api_key))
        .route("/api/v1/developer/keys/{id}/rotate", post(rotate_api_key))
        .route("/api/v1/developer/keys/{id}", delete(revoke_api_key))
        .route("/api/v1/developer/telemetry", get(get_developer_telemetry))
        .route("/api/v1/developer/webhooks", get(list_webhooks).post(create_webhook))
        .route("/api/v1/developer/webhooks/{id}", delete(delete_webhook))
        .route("/api/v1/developer/webhooks/{id}/ping", post(ping_webhook))
        .route("/api/v1/developer/webhooks/{id}/deliveries", get(list_webhook_deliveries))
        .route("/api/v1/developer/webhooks/deliveries/{deliv_id}/retry", post(retry_webhook_delivery))
        .route("/api/v1/developer/inbound-webhooks", get(list_inbound_webhooks).post(create_inbound_webhook))
        .route("/api/v1/webhooks/inbound/{token}", post(inbound_webhook_trigger))
        .route("/ws/v1/stream", get(ws_dev_stream))
        .route("/api/v1/ledger/{account_id}", get(positions::get_ledger))
        .route("/ws/stream", get(ws_stream))
        .layer(CorsLayer::permissive())
        .with_state(state)
}
