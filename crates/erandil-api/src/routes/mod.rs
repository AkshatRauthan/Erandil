pub mod auth;
pub mod market;
pub mod orders;
pub mod positions;

use crate::state::AppState;
use axum::{Json, extract::State};
use serde::Serialize;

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
