use crate::middleware::auth::extract_bearer_user_id;
use crate::state::{AppState, check_auth_rate_limit};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
};
use erandil_storage::{
    AuthTokens, TotpSetupResponse, UserProfile, create_email_otp, disable_totp, enable_totp,
    get_user_by_id, login_user, register_user, revoke_refresh_token, rotate_refresh_token,
    setup_totp, verify_email_otp,
};
use serde::Deserialize;
use tracing::{info, warn};

#[derive(Deserialize)]
pub struct RegisterBody {
    pub email: String,
    #[serde(default)]
    pub phone: Option<String>,
    pub password: String,
}

#[derive(Deserialize)]
pub struct LoginBody {
    pub email: String,
    pub password: String,
    #[serde(default)]
    pub totp_code: Option<String>,
}

#[derive(Deserialize)]
pub struct TotpCodeBody {
    pub code: String,
}

#[derive(Deserialize)]
pub struct SendOtpBody {
    pub email: String,
}

#[derive(Deserialize)]
pub struct VerifyOtpBody {
    pub email: String,
    pub code: String,
}

#[derive(Deserialize)]
pub struct RefreshBody {
    pub refresh_token: String,
}

async fn send_email_otp_delivery(resend_api_key: Option<&str>, email: &str, code: &str) {
    if let Some(api_key) = resend_api_key {
            let client = reqwest::Client::new();
            let res = client
                .post("https://api.resend.com/emails")
                .bearer_auth(api_key)
                .json(&serde_json::json!({
                    "from": "Erandil <onboarding@resend.dev>",
                    "to": [email],
                    "subject": "Your Erandil Verification Code",
                    "text": format!("Your Erandil verification OTP is: {code} (valid for 5 minutes).")
                }))
                .send()
                .await;
            if let Err(e) = res {
                warn!(%email, error = %e, "failed to send email OTP via Resend");
            }
            return;
        }
    info!(%email, otp_code = %code, "DEV EMAIL OTP (set RESEND_API_KEY for real delivery)");
}

pub async fn auth_register(
    State(state): State<AppState>,
    Json(body): Json<RegisterBody>,
) -> Result<(StatusCode, Json<UserProfile>), (StatusCode, String)> {
    let user = register_user(&state.pool, &body.email, body.phone.as_deref(), &body.password)
        .await
        .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?;

    if let Ok((_, code)) = create_email_otp(&state.pool, &user.email).await {
        send_email_otp_delivery(state.config.resend_api_key.as_deref(), &user.email, &code).await;
    }

    Ok((StatusCode::CREATED, Json(user)))
}

pub async fn auth_send_otp(
    State(state): State<AppState>,
    Json(body): Json<SendOtpBody>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    if !check_auth_rate_limit(&state.auth_rate_limits, &body.email) {
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            "too many OTP requests; try again shortly".to_string(),
        ));
    }
    let (_, code) = create_email_otp(&state.pool, &body.email)
        .await
        .map_err(|e| (StatusCode::NOT_FOUND, e.to_string()))?;
    send_email_otp_delivery(state.config.resend_api_key.as_deref(), &body.email, &code).await;
    Ok(Json(serde_json::json!({ "status": "otp_sent" })))
}

pub async fn auth_verify_otp(
    State(state): State<AppState>,
    Json(body): Json<VerifyOtpBody>,
) -> Result<Json<UserProfile>, (StatusCode, String)> {
    if !check_auth_rate_limit(&state.auth_rate_limits, &body.email) {
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            "too many OTP verification attempts; try again shortly".to_string(),
        ));
    }
    verify_email_otp(&state.pool, &body.email, &body.code)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))
}

pub async fn auth_login(
    State(state): State<AppState>,
    Json(body): Json<LoginBody>,
) -> Result<Json<AuthTokens>, (StatusCode, String)> {
    if !check_auth_rate_limit(&state.auth_rate_limits, &body.email) {
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            "too many login attempts; try again shortly".to_string(),
        ));
    }
    login_user(
        &state.pool,
        &body.email,
        &body.password,
        body.totp_code.as_deref(),
        &state.config.jwt_secret,
    )
    .await
    .map(Json)
    .map_err(|e| {
        let msg = e.to_string();
        if msg == "MFA_REQUIRED" {
            (StatusCode::FORBIDDEN, "MFA_REQUIRED".to_string())
        } else {
            (StatusCode::UNAUTHORIZED, msg)
        }
    })
}

pub async fn auth_totp_setup(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<TotpSetupResponse>, (StatusCode, String)> {
    let user_id = extract_bearer_user_id(&headers, &state.config.jwt_secret)?;
    setup_totp(&state.pool, user_id)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

pub async fn auth_totp_enable(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<TotpCodeBody>,
) -> Result<Json<UserProfile>, (StatusCode, String)> {
    let user_id = extract_bearer_user_id(&headers, &state.config.jwt_secret)?;
    enable_totp(&state.pool, user_id, &body.code)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))
}

pub async fn auth_totp_disable(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<TotpCodeBody>,
) -> Result<Json<UserProfile>, (StatusCode, String)> {
    let user_id = extract_bearer_user_id(&headers, &state.config.jwt_secret)?;
    disable_totp(&state.pool, user_id, &body.code)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))
}

pub async fn auth_refresh(
    State(state): State<AppState>,
    Json(body): Json<RefreshBody>,
) -> Result<Json<AuthTokens>, (StatusCode, String)> {
    rotate_refresh_token(&state.pool, &body.refresh_token, &state.config.jwt_secret)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::UNAUTHORIZED, e.to_string()))
}

pub async fn auth_logout(
    State(state): State<AppState>,
    Json(body): Json<RefreshBody>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    revoke_refresh_token(&state.pool, &body.refresh_token)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::json!({ "status": "logged_out" })))
}

pub async fn auth_me(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<UserProfile>, (StatusCode, String)> {
    let user_id = extract_bearer_user_id(&headers, &state.config.jwt_secret)?;
    get_user_by_id(&state.pool, user_id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map(Json)
        .ok_or((StatusCode::NOT_FOUND, "user not found".to_string()))
}
