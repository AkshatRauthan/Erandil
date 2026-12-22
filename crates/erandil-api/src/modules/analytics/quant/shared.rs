use serde::Deserialize;
use axum::http::{HeaderMap, StatusCode};
use chrono::{DateTime, Utc};
use erandil_analytics::ClosedTrade;
use erandil_domain::MarketTick;
use sqlx::Row;
use std::collections::HashMap;
use uuid::Uuid;

use crate::middleware::auth::{authorize_account_access, resolve_scoped_account_id};
use crate::state::AppState;

#[derive(Deserialize)]
pub struct QuantScopeQuery {
    pub account_id: Option<Uuid>,
    pub segment: Option<String>, // "EQUITY" | "FNO" | "CRYPTO"
    pub region: Option<String>,  // "IN" | "US"
    pub range: Option<String>,   // "1W" | "1M" | "3M" | "YTD" | "ALL"
    pub underlying: Option<String>,
}

pub(crate) fn symbol_matches_scope(key: &str, segment: &str, region: &str) -> bool {
    let exch = key.split(':').next().unwrap_or("");
    match segment {
        "FNO" => exch == "NFO",
        "CRYPTO" => exch == "BINANCE",
        _ => {
            if region == "US" {
                exch == "NASDAQ" || exch == "NYSE"
            } else {
                exch == "NSE" || exch == "BSE"
            }
        }
    }
}

pub(crate) fn cutoff_for_range(range: Option<&str>) -> Option<DateTime<Utc>> {
    let now = Utc::now();
    match range.unwrap_or("ALL") {
        "1W" => Some(now - chrono::Duration::days(7)),
        "1M" => Some(now - chrono::Duration::days(30)),
        "3M" => Some(now - chrono::Duration::days(90)),
        "YTD" => now
            .date_naive()
            .with_month(1)
            .and_then(|d| d.with_day(1))
            .and_then(|d| d.and_hms_opt(0, 0, 0))
            .map(|dt| DateTime::<Utc>::from_naive_utc_and_offset(dt, Utc)),
        _ => None,
    }
}

use chrono::Datelike;

pub(crate) async fn resolve_aid(
    state: &AppState,
    headers: &HeaderMap,
    requested: Option<Uuid>,
) -> Result<Uuid, (StatusCode, String)> {
    let scoped = resolve_scoped_account_id(state, headers, requested).await?;
    let aid = scoped.ok_or((
        StatusCode::BAD_REQUEST,
        "account_id query parameter or Bearer token required".to_string(),
    ))?;
    authorize_account_access(state, headers, aid).await?;
    Ok(aid)
}

pub(crate) fn quotes_for_mode(state: &AppState, mode: &str) -> HashMap<u32, MarketTick> {
    let eng = if mode == "REPLAY_SANDBOX" {
        &state.replay_engine
    } else {
        &state.engine
    };
    eng.all_quotes()
        .into_iter()
        .map(|q| (q.symbol_id.0, q))
        .collect()
}

pub(crate) struct JournalMeta {
    pub(crate) setup_tags: Vec<String>,
    pub(crate) emotion_tags: Vec<String>,
    pub(crate) rating: Option<i32>,
    pub(crate) mae_r: Option<f64>,
    pub(crate) mfe_r: Option<f64>,
}

pub(crate) async fn load_journal_map(
    state: &AppState,
    aid: Uuid,
) -> HashMap<String, JournalMeta> {
    let rows = sqlx::query(
        r#"
        SELECT trade_id, setup_tags, emotion_tags, execution_rating, mae_r, mfe_r
        FROM trade_journal_entries
        WHERE account_id = $1
        "#,
    )
    .bind(aid)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let mut map = HashMap::new();
    for r in rows {
        let tid: String = r.get("trade_id");
        let setup_tags: Vec<String> = r.try_get("setup_tags").unwrap_or_default();
        let emotion_tags: Vec<String> = r.try_get("emotion_tags").unwrap_or_default();
        let rating: Option<i32> = r.try_get("execution_rating").ok().flatten();
        map.insert(
            tid,
            JournalMeta {
                setup_tags,
                emotion_tags,
                rating,
                mae_r: r.try_get("mae_r").ok().flatten(),
                mfe_r: r.try_get("mfe_r").ok().flatten(),
            },
        );
    }
    map
}

pub(crate) fn trade_id_key(t: &ClosedTrade) -> String {
    format!("{}:{}", t.symbol_id, t.closed_at.timestamp_millis())
}

// ---------------------------------------------------------------------------
// 1. QUANT SUMMARY
// ---------------------------------------------------------------------------

