use dashmap::DashMap;
use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration as StdDuration, Instant};

use crate::state::AppState;
use super::{crypto::{CryptoDerivativesResponse, compute_crypto_derivatives}, equity::{EquityOverviewResponse, compute_equity_overview}, fno::{FnoCockpitResponse, compute_fno_cockpit}};

pub(crate) const FRESH_TTL: StdDuration = StdDuration::from_secs(10);
pub(crate) const STALE_TTL: StdDuration = StdDuration::from_secs(120);

pub(crate) struct CachedEntry<T> {
    pub(crate) value: T,
    pub(crate) updated_at: Instant,
}

pub(crate) fn equity_cache() -> &'static DashMap<String, CachedEntry<EquityOverviewResponse>> {
    static C: OnceLock<DashMap<String, CachedEntry<EquityOverviewResponse>>> = OnceLock::new();
    C.get_or_init(DashMap::new)
}

pub(crate) fn fno_cache() -> &'static DashMap<String, CachedEntry<FnoCockpitResponse>> {
    static C: OnceLock<DashMap<String, CachedEntry<FnoCockpitResponse>>> = OnceLock::new();
    C.get_or_init(DashMap::new)
}

pub(crate) fn crypto_cache() -> &'static DashMap<String, CachedEntry<CryptoDerivativesResponse>> {
    static C: OnceLock<DashMap<String, CachedEntry<CryptoDerivativesResponse>>> = OnceLock::new();
    C.get_or_init(DashMap::new)
}

fn inflight_set() -> &'static Mutex<HashSet<String>> {
    static S: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(HashSet::new()))
}

pub(crate) fn try_claim_refresh(key: &str) -> bool {
    let mut guard = inflight_set().lock().unwrap_or_else(|e| e.into_inner());
    if guard.contains(key) {
        false
    } else {
        guard.insert(key.to_string());
        true
    }
}

pub(crate) fn release_refresh(key: &str) {
    let mut guard = inflight_set().lock().unwrap_or_else(|e| e.into_inner());
    guard.remove(key);
}

/// Proactive background warmer: refreshes all 3 segments every 15s so requests hit warm memory (<1ms).
pub fn spawn_markets_cache_warmer(state: AppState) {
    tokio::spawn(async move {
        // Brief startup delay to let initial feeds/catalog settle
        tokio::time::sleep(StdDuration::from_secs(2)).await;
        loop {
            for region in ["IN", "US"] {
                if let Ok(res) = compute_equity_overview(&state, region).await {
                    equity_cache().insert(
                        region.to_string(),
                        CachedEntry {
                            value: res,
                            updated_at: Instant::now(),
                        },
                    );
                }
            }
            for u in ["NIFTY", "BANKNIFTY", "FINNIFTY"] {
                if let Ok(res) = compute_fno_cockpit(&state, u, None).await {
                    fno_cache().insert(
                        format!("{u}:"),
                        CachedEntry {
                            value: res,
                            updated_at: Instant::now(),
                        },
                    );
                }
            }
            if let Ok(res) = compute_crypto_derivatives(&state).await {
                crypto_cache().insert(
                    "default".to_string(),
                    CachedEntry {
                        value: res,
                        updated_at: Instant::now(),
                    },
                );
            }
            tokio::time::sleep(StdDuration::from_secs(15)).await;
        }
    });
}

// ---------------------------------------------------------------------------
// 1. EQUITY OVERVIEW (India NSE/BSE vs US NASDAQ/NYSE)
// ---------------------------------------------------------------------------

