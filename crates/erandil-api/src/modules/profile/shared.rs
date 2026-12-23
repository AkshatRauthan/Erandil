use crate::middleware::auth::optional_bearer_user_id;
use crate::modules::journal::handlers::EnrichedJournalTrade;
use crate::state::AppState;
use axum::http::{HeaderMap, StatusCode};
use chrono::{DateTime, Datelike, NaiveDate, Utc};
use chrono_tz::Tz;
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use sqlx::Row;
use std::collections::{BTreeMap, HashSet};
use uuid::Uuid;

pub(crate) fn live_usd_inr_rate() -> f64 {
    crate::daemons::fx::get_live_rate_per_usd("INR").rate_per_usd
}
pub(crate) const MISTAKE_TAGS: &[&str] = &[
    "FOMO",
    "Over-sized",
    "Early Exit",
    "No SL",
    "Revenge Trade",
    "Moved SL",
];

pub fn classify_sub_segment(trade: &EnrichedJournalTrade) -> &'static str {
    let key = trade.instrument_key.to_uppercase();
    let is_option_suffix = (key.ends_with("CE") || key.ends_with("PE"))
        && key.len() > 2
        && key.as_bytes()[key.len() - 3].is_ascii_digit();
    if key.starts_with("BINANCE:") || trade.segment.eq_ignore_ascii_case("CRYPTO") {
        "CRYPTO"
    } else if trade.segment.eq_ignore_ascii_case("FNO")
        || key.starts_with("NFO:")
        || key.ends_with("_FUT")
        || key.ends_with("_CE")
        || key.ends_with("_PE")
        || is_option_suffix
    {
        "FNO_IN"
    } else if key.starts_with("NASDAQ:") || key.starts_with("NYSE:") || key.starts_with("US:") {
        "EQUITY_US"
    } else {
        "EQUITY_IN"
    }
}

pub fn segment_canonical_tz(sub_segment: &str) -> Tz {
    match sub_segment {
        "CRYPTO" => chrono_tz::UTC,
        "EQUITY_US" => chrono_tz::America::New_York,
        _ => chrono_tz::Asia::Kolkata,
    }
}

pub fn convert_currency(amount: f64, from: &str, to: &str, usd_inr: f64) -> f64 {
    let from_u = from.to_uppercase();
    let to_u = to.to_uppercase();
    let norm_from = if from_u == "USDT" { "USD" } else { from_u.as_str() };
    let norm_to = if to_u == "USDT" { "USD" } else { to_u.as_str() };
    if norm_from == norm_to {
        return amount;
    }
    match (norm_from, norm_to) {
        ("USD", "INR") => amount * usd_inr,
        ("INR", "USD") => amount / usd_inr,
        _ => amount,
    }
}

pub(crate) fn normalize_mode(raw: Option<&str>) -> &'static str {
    match raw.unwrap_or("LIVE_PAPER").trim().to_uppercase().as_str() {
        "REPLAY_SANDBOX" | "REPLAY" => "REPLAY_SANDBOX",
        _ => "LIVE_PAPER",
    }
}

pub(crate) fn parse_segments_filter(raw: Option<&str>) -> HashSet<String> {
    let all = ["EQUITY_IN", "EQUITY_US", "FNO_IN", "CRYPTO"];
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => s
            .split(',')
            .map(|p| p.trim().to_uppercase())
            .filter(|p| all.contains(&p.as_str()))
            .collect(),
        None => all.iter().map(|s| s.to_string()).collect(),
    }
}

pub(crate) fn has_mistake(trade: &EnrichedJournalTrade) -> bool {
    trade
        .emotion_tags
        .iter()
        .any(|t| MISTAKE_TAGS.iter().any(|m| m.eq_ignore_ascii_case(t)))
}

pub(crate) async fn resolve_user_id_for_profile(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<Uuid, (StatusCode, String)> {
    if let Some(uid) = optional_bearer_user_id(headers, state)? {
        return Ok(uid);
    }
    // Guest / dev mode: use first seeded user with accounts
    let row = sqlx::query("SELECT user_id FROM trading_accounts ORDER BY updated_at DESC LIMIT 1")
        .fetch_optional(&state.pool)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "no trading accounts found".to_string()))?;
    Ok(row.get("user_id"))
}

pub(crate) struct AccMeta {
    pub(crate) id: Uuid,
    pub(crate) mode: String,
    pub(crate) currency: String,
    pub(crate) initial_capital: f64,
    pub(crate) available_cash: f64,
    pub(crate) blocked_margin: f64,
    pub(crate) updated_at: DateTime<Utc>,
}

pub(crate) async fn load_user_accounts(state: &AppState, uid: Uuid) -> Result<Vec<AccMeta>, (StatusCode, String)> {
    let rows = sqlx::query(
        r#"
        SELECT id, mode, currency, initial_capital, available_cash, blocked_margin, updated_at
        FROM trading_accounts
        WHERE user_id = $1
        ORDER BY mode ASC, currency ASC
        "#,
    )
    .bind(uid)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(rows
        .into_iter()
        .map(|r| AccMeta {
            id: r.get("id"),
            mode: r.get("mode"),
            currency: r.get("currency"),
            initial_capital: r.get::<Decimal, _>("initial_capital").to_f64().unwrap_or(0.0),
            available_cash: r.get::<Decimal, _>("available_cash").to_f64().unwrap_or(0.0),
            blocked_margin: r.get::<Decimal, _>("blocked_margin").to_f64().unwrap_or(0.0),
            updated_at: r.get("updated_at"),
        })
        .collect())
}

pub(crate) fn parse_month(raw: Option<&str>, tz: Tz) -> Result<(NaiveDate, NaiveDate, String), (StatusCode, String)> {
    let fallback = Utc::now().with_timezone(&tz).date_naive();
    let (y, m) = if let Some(s) = raw.map(str::trim).filter(|v| !v.is_empty()) {
        let parts: Vec<&str> = s.split('-').collect();
        if parts.len() != 2 {
            return Err((StatusCode::BAD_REQUEST, "month must be YYYY-MM".to_string()));
        }
        let yy: i32 = parts[0].parse().map_err(|_| (StatusCode::BAD_REQUEST, "invalid year".to_string()))?;
        let mm: u32 = parts[1].parse().map_err(|_| (StatusCode::BAD_REQUEST, "invalid month".to_string()))?;
        if !(1..=12).contains(&mm) {
            return Err((StatusCode::BAD_REQUEST, "month must be 01..12".to_string()));
        }
        (yy, mm)
    } else {
        (fallback.year(), fallback.month())
    };
    let start = NaiveDate::from_ymd_opt(y, m, 1).ok_or((StatusCode::BAD_REQUEST, "invalid date".to_string()))?;
    let end = if m == 12 {
        NaiveDate::from_ymd_opt(y + 1, 1, 1)
    } else {
        NaiveDate::from_ymd_opt(y, m + 1, 1)
    }
    .ok_or((StatusCode::BAD_REQUEST, "invalid date".to_string()))?;
    Ok((start, end, format!("{y:04}-{m:02}")))
}

pub(crate) fn compute_day_streak(daily_returns: &BTreeMap<NaiveDate, f64>) -> i32 {
    let mut streak = 0i32;
    for (_, ret) in daily_returns.iter().rev() {
        if *ret == 0.0 {
            continue;
        }
        if streak == 0 {
            streak = if *ret > 0.0 { 1 } else { -1 };
        } else if streak > 0 && *ret > 0.0 {
            streak += 1;
        } else if streak < 0 && *ret < 0.0 {
            streak -= 1;
        } else {
            break;
        }
    }
    streak
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------


#[cfg(test)]
mod tests {
    use super::*;
    use crate::modules::journal::handlers::EnrichedJournalTrade;


    #[test]
    fn converts_currencies_with_usdt_parity() {
        assert!((convert_currency(100.0, "USD", "INR", 84.5) - 8450.0).abs() < 1e-6);
        assert!((convert_currency(100.0, "USDT", "INR", 84.5) - 8450.0).abs() < 1e-6);
        assert!((convert_currency(8450.0, "INR", "USD", 84.5) - 100.0).abs() < 1e-6);
        assert!((convert_currency(50.0, "USDT", "USD", 84.5) - 50.0).abs() < 1e-6);
        assert!((convert_currency(500.0, "INR", "INR", 84.5) - 500.0).abs() < 1e-6);
    }

    #[test]
    fn classifies_sub_segments_correctly() {
        let mk = |key: &str, seg: &str| EnrichedJournalTrade {
            trade_id: "t".to_string(),
            symbol_id: 1,
            instrument_key: key.to_string(),
            exchange: "".to_string(),
            symbol: "".to_string(),
            segment: seg.to_string(),
            direction: "LONG".to_string(),
            qty: Decimal::ONE,
            entry_price: Decimal::ONE,
            exit_price: Decimal::ONE,
            gross_pnl: Decimal::ZERO,
            fees: Decimal::ZERO,
            net_pnl: Decimal::ZERO,
            return_pct: 0.0,
            opened_at: Utc::now(),
            closed_at: Utc::now(),
            holding_secs: 0,
            setup_tags: vec![],
            emotion_tags: vec![],
            execution_rating: None,
            planned_sl: None,
            planned_tp: None,
            r_multiple: None,
            markdown_notes: String::new(),
            study_snapshot_json: None,
            reviewed: false,
            updated_at: None,
        };
        assert_eq!(classify_sub_segment(&mk("NSE:RELIANCE", "EQUITY")), "EQUITY_IN");
        assert_eq!(classify_sub_segment(&mk("NASDAQ:NVDA", "EQUITY")), "EQUITY_US");
        assert_eq!(classify_sub_segment(&mk("NFO:NIFTY_FUT", "FNO")), "FNO_IN");
        assert_eq!(classify_sub_segment(&mk("BINANCE:BTCUSDT", "CRYPTO")), "CRYPTO");
    }
}
