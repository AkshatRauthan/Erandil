use crate::middleware::auth::extract_bearer_user_id;
use crate::state::AppState;
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::str::FromStr;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserPreferencesResponse {
    pub timezone_mode: String,
    pub timezone_override: String,
    pub reporting_currency: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PatchPreferencesBody {
    pub timezone_mode: Option<String>,
    pub timezone_override: Option<String>,
    pub reporting_currency: Option<String>,
}

pub fn validate_reporting_currency(raw: &str) -> Result<&'static str, (StatusCode, String)> {
    match raw.trim().to_uppercase().as_str() {
        "INR" => Ok("INR"),
        "USD" => Ok("USD"),
        _ => Err((
            StatusCode::BAD_REQUEST,
            "reporting_currency must be 'INR' or 'USD'".to_string(),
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
        "SELECT timezone_mode, timezone_override, reporting_currency FROM users WHERE id = $1",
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
    }))
}

pub async fn patch_preferences(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<PatchPreferencesBody>,
) -> Result<Json<UserPreferencesResponse>, (StatusCode, String)> {
    let uid = extract_bearer_user_id(&headers, &state.config.jwt_secret)?;

    let current = sqlx::query(
        "SELECT timezone_mode, timezone_override, reporting_currency FROM users WHERE id = $1",
    )
    .bind(uid)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or((StatusCode::NOT_FOUND, "user not found".to_string()))?;

    let mut mode: String = current.get("timezone_mode");
    let mut tz_override: String = current.get("timezone_override");
    let mut reporting_currency: String = current.get("reporting_currency");

    if let Some(m) = body.timezone_mode.as_deref() {
        mode = validate_timezone_mode(m)?.to_string();
    }
    if let Some(tz) = body.timezone_override.as_deref() {
        tz_override = validate_iana_tz(tz)?;
    }
    if let Some(rc) = body.reporting_currency.as_deref() {
        reporting_currency = validate_reporting_currency(rc)?.to_string();
    }

    sqlx::query(
        "UPDATE users SET timezone_mode = $1, timezone_override = $2, reporting_currency = $3 WHERE id = $4",
    )
    .bind(&mode)
    .bind(&tz_override)
    .bind(&reporting_currency)
    .bind(uid)
    .execute(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(UserPreferencesResponse {
        timezone_mode: mode,
        timezone_override: tz_override,
        reporting_currency,
    }))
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
