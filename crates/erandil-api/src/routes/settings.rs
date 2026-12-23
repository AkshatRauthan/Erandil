use crate::middleware::auth::extract_bearer_user_id;
use crate::state::AppState;
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use chrono_tz::Tz;
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::str::FromStr;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserPreferencesResponse {
    pub timezone_mode: String,
    pub timezone_override: String,
    pub reporting_currency: String,
    pub fx_usdt_mode: String,
    pub fx_hedge_mode: String,
    pub tax_jurisdiction: String,
    pub tax_slab_pct: f64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PatchPreferencesBody {
    pub timezone_mode: Option<String>,
    pub timezone_override: Option<String>,
    pub reporting_currency: Option<String>,
    pub fx_usdt_mode: Option<String>,
    pub fx_hedge_mode: Option<String>,
    pub tax_jurisdiction: Option<String>,
    pub tax_slab_pct: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PatchFillModeBody {
    pub fill_mode: String,
}

pub fn validate_tax_jurisdiction(raw: &str) -> Result<&'static str, (StatusCode, String)> {
    match raw.trim().to_uppercase().as_str() {
        "IN" => Ok("IN"),
        "US" => Ok("US"),
        "NONE" => Ok("NONE"),
        _ => Err((
            StatusCode::BAD_REQUEST,
            "tax_jurisdiction must be 'IN', 'US', or 'NONE'".to_string(),
        )),
    }
}

pub fn validate_fill_mode(raw: &str) -> Result<&'static str, (StatusCode, String)> {
    match raw.trim().to_uppercase().as_str() {
        "STRICT_L2" => Ok("STRICT_L2"),
        "IDEAL_LTP" => Ok("IDEAL_LTP"),
        _ => Err((
            StatusCode::BAD_REQUEST,
            "fill_mode must be 'STRICT_L2' or 'IDEAL_LTP'".to_string(),
        )),
    }
}

pub fn validate_reporting_currency(raw: &str) -> Result<String, (StatusCode, String)> {
    let code = raw.trim().to_uppercase();
    if code.len() < 3 || code.len() > 4 || !code.chars().all(|c| c.is_ascii_uppercase()) {
        return Err((
            StatusCode::BAD_REQUEST,
            "reporting_currency must be a valid 3-4 letter ISO currency code".to_string(),
        ));
    }
    Ok(code)
}

pub fn validate_fx_usdt_mode(raw: &str) -> Result<&'static str, (StatusCode, String)> {
    match raw.trim().to_uppercase().as_str() {
        "LIVE_PEG" => Ok("LIVE_PEG"),
        "PARITY" => Ok("PARITY"),
        _ => Err((
            StatusCode::BAD_REQUEST,
            "fx_usdt_mode must be 'LIVE_PEG' or 'PARITY'".to_string(),
        )),
    }
}

pub fn validate_fx_hedge_mode(raw: &str) -> Result<&'static str, (StatusCode, String)> {
    match raw.trim().to_uppercase().as_str() {
        "UNHEDGED" => Ok("UNHEDGED"),
        "HEDGED_SIM" => Ok("HEDGED_SIM"),
        _ => Err((
            StatusCode::BAD_REQUEST,
            "fx_hedge_mode must be 'UNHEDGED' or 'HEDGED_SIM'".to_string(),
        )),
    }
}

pub fn validate_timezone_mode(mode: &str) -> Result<&'static str, (StatusCode, String)> {
    match mode.trim().to_uppercase().as_str() {
        "AUTO_BY_SEGMENT" => Ok("AUTO_BY_SEGMENT"),
        "MANUAL_OVERRIDE" => Ok("MANUAL_OVERRIDE"),
        _ => Err((
            StatusCode::BAD_REQUEST,
            "timezone_mode must be 'AUTO_BY_SEGMENT' or 'MANUAL_OVERRIDE'".to_string(),
        )),
    }
}

pub fn validate_iana_tz(tz: &str) -> Result<String, (StatusCode, String)> {
    let trimmed = tz.trim();
    Tz::from_str(trimmed)
        .map(|parsed| parsed.name().to_string())
        .map_err(|_| {
            (
                StatusCode::BAD_REQUEST,
                format!("invalid IANA timezone: {trimmed}"),
            )
        })
}

pub async fn get_preferences(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<UserPreferencesResponse>, (StatusCode, String)> {
    let uid = extract_bearer_user_id(&headers, &state.config.jwt_secret)?;
    let row = sqlx::query(
        "SELECT timezone_mode, timezone_override, reporting_currency, fx_usdt_mode, fx_hedge_mode, tax_jurisdiction, tax_slab_pct FROM users WHERE id = $1",
    )
    .bind(uid)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or((StatusCode::NOT_FOUND, "user not found".to_string()))?;

    Ok(Json(UserPreferencesResponse {
        timezone_mode: row.get("timezone_mode"),
        timezone_override: row.get("timezone_override"),
        reporting_currency: row.get("reporting_currency"),
        fx_usdt_mode: row.get("fx_usdt_mode"),
        fx_hedge_mode: row.get("fx_hedge_mode"),
        tax_jurisdiction: row.get("tax_jurisdiction"),
        tax_slab_pct: row
            .get::<Decimal, _>("tax_slab_pct")
            .to_f64()
            .unwrap_or(30.0),
    }))
}

pub async fn patch_preferences(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<PatchPreferencesBody>,
) -> Result<Json<UserPreferencesResponse>, (StatusCode, String)> {
    let uid = extract_bearer_user_id(&headers, &state.config.jwt_secret)?;

    let current = sqlx::query(
        "SELECT timezone_mode, timezone_override, reporting_currency, fx_usdt_mode, fx_hedge_mode, tax_jurisdiction, tax_slab_pct FROM users WHERE id = $1",
    )
    .bind(uid)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or((StatusCode::NOT_FOUND, "user not found".to_string()))?;

    let mut mode: String = current.get("timezone_mode");
    let mut tz_override: String = current.get("timezone_override");
    let mut reporting_currency: String = current.get("reporting_currency");
    let mut fx_usdt_mode: String = current.get("fx_usdt_mode");
    let mut fx_hedge_mode: String = current.get("fx_hedge_mode");
    let mut tax_jurisdiction: String = current.get("tax_jurisdiction");
    let mut tax_slab_pct: f64 = current
        .get::<Decimal, _>("tax_slab_pct")
        .to_f64()
        .unwrap_or(30.0);

    if let Some(m) = body.timezone_mode.as_deref() {
        mode = validate_timezone_mode(m)?.to_string();
    }
    if let Some(tz) = body.timezone_override.as_deref() {
        tz_override = validate_iana_tz(tz)?;
    }
    if let Some(rc) = body.reporting_currency.as_deref() {
        reporting_currency = validate_reporting_currency(rc)?;
    }
    if let Some(um) = body.fx_usdt_mode.as_deref() {
        fx_usdt_mode = validate_fx_usdt_mode(um)?.to_string();
    }
    if let Some(hm) = body.fx_hedge_mode.as_deref() {
        fx_hedge_mode = validate_fx_hedge_mode(hm)?.to_string();
    }
    if let Some(tj) = body.tax_jurisdiction.as_deref() {
        tax_jurisdiction = validate_tax_jurisdiction(tj)?.to_string();
    }
    if let Some(sp) = body.tax_slab_pct {
        tax_slab_pct = sp.clamp(0.0, 50.0);
    }
    let slab_dec = Decimal::from_f64_retain(tax_slab_pct).unwrap_or(Decimal::from(30));

    sqlx::query(
        "UPDATE users SET timezone_mode = $1, timezone_override = $2, reporting_currency = $3, fx_usdt_mode = $4, fx_hedge_mode = $5, tax_jurisdiction = $6, tax_slab_pct = $7 WHERE id = $8",
    )
    .bind(&mode)
    .bind(&tz_override)
    .bind(&reporting_currency)
    .bind(&fx_usdt_mode)
    .bind(&fx_hedge_mode)
    .bind(&tax_jurisdiction)
    .bind(slab_dec)
    .bind(uid)
    .execute(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(UserPreferencesResponse {
        timezone_mode: mode,
        timezone_override: tz_override,
        reporting_currency,
        fx_usdt_mode,
        fx_hedge_mode,
        tax_jurisdiction,
        tax_slab_pct,
    }))
}

pub async fn patch_account_fill_mode(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(account_id): Path<Uuid>,
    Json(body): Json<PatchFillModeBody>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let fill_mode = validate_fill_mode(&body.fill_mode)?;
    crate::middleware::auth::authorize_account_access(&state, &headers, account_id).await?;
    sqlx::query("UPDATE trading_accounts SET fill_mode = $1 WHERE id = $2")
        .bind(fill_mode)
        .bind(account_id)
        .execute(&state.pool)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::json!({
        "account_id": account_id,
        "fill_mode": fill_mode,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_modes_and_iana_timezones() {
        assert_eq!(validate_timezone_mode("AUTO_BY_SEGMENT").unwrap(), "AUTO_BY_SEGMENT");
        assert_eq!(validate_timezone_mode("manual_override").unwrap(), "MANUAL_OVERRIDE");
        assert!(validate_timezone_mode("INVALID").is_err());

        assert_eq!(validate_iana_tz("Asia/Kolkata").unwrap(), "Asia/Kolkata");
        assert_eq!(validate_iana_tz("America/New_York").unwrap(), "America/New_York");
        assert_eq!(validate_iana_tz("UTC").unwrap(), "UTC");
        assert!(validate_iana_tz("Mars/Olympus").is_err());
    }
}
