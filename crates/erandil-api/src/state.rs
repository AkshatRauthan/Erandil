use crate::config::AppConfig;
use crate::services::{
    order_queue::{DevStreamEvent, QueuedOrderCommand},
    webhook_dispatcher::WebhookEvent,
};
use dashmap::DashMap;
use erandil_domain::{MarketTick, SymbolId, SymbolInterner};
use erandil_engine::MatchingEngine;
use erandil_feed::{DynamicFeedCmd, replay::ReplayController};
use metrics_exporter_prometheus::PrometheusHandle;
use rust_decimal::Decimal;
use sqlx::PgPool;
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::{RwLock, broadcast, mpsc};
use uuid::Uuid;

pub struct RateBucket {
    pub tokens: f64,
    pub last_refill: Instant,
}

pub type PendingBracketMap = Arc<DashMap<Uuid, (Option<Decimal>, Option<Decimal>)>>;

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<AppConfig>,
    pub metrics_handle: Arc<PrometheusHandle>,
    pub pool: PgPool,
    pub redis: redis::aio::ConnectionManager,
    pub interner: Arc<SymbolInterner>,
    pub engine: Arc<MatchingEngine>,
    pub replay_engine: Arc<MatchingEngine>,
    pub tick_tx: broadcast::Sender<MarketTick>,
    pub replay_tick_tx: broadcast::Sender<MarketTick>,
    pub replay_sessions: Arc<DashMap<Uuid, Arc<ReplayController>>>,
    pub order_rate_limits: Arc<DashMap<Uuid, RateBucket>>,
    pub auth_rate_limits: Arc<DashMap<String, RateBucket>>,
    pub pending_brackets: PendingBracketMap,
    pub feed_cmd_tx: broadcast::Sender<DynamicFeedCmd>,
    pub yahoo_watched: Arc<RwLock<Vec<(SymbolId, String)>>>,
    pub order_queue_tx: mpsc::Sender<QueuedOrderCommand>,
    pub webhook_tx: broadcast::Sender<WebhookEvent>,
    pub dev_ws_tx: broadcast::Sender<DevStreamEvent>,
}

pub fn check_order_rate_limit(map: &DashMap<Uuid, RateBucket>, account_id: Uuid) -> bool {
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

/// Brute-force protection for auth/OTP endpoints: max 10 attempts per 60s per email.
pub fn check_auth_rate_limit(map: &DashMap<String, RateBucket>, key: &str) -> bool {
    const CAPACITY: f64 = 10.0;
    const REFILL_PER_SEC: f64 = 10.0 / 60.0;
    let now = Instant::now();
    let mut entry = map
        .entry(key.trim().to_lowercase())
        .or_insert(RateBucket {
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
