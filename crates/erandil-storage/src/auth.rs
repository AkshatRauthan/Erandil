use argon2::{
    Argon2,
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString, rand_core::OsRng},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, TimeDelta, Utc};
use hmac::{Hmac, Mac};
use rust_decimal_macros::dec;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};
use uuid::Uuid;

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserProfile {
    pub id: Uuid,
    pub email: String,
    pub phone: Option<String>,
    pub email_verified: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JwtClaims {
    pub sub: Uuid,
    pub email: String,
    pub exp: i64,
    pub iat: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthTokens {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_in_secs: i64,
    pub user: UserProfile,
}

pub fn hash_password(password: &str) -> anyhow::Result<String> {
    let salt = SaltString::generate(&mut OsRng);
    let hash = Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map_err(|e| anyhow::anyhow!("argon2 hash error: {e}"))?;
    Ok(hash.to_string())
}

pub fn verify_password(password: &str, password_hash: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(password_hash) else {
        return false;
    };
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}

pub fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

pub fn generate_6_digit_otp() -> String {
    let raw = Uuid::new_v4().as_u128() % 1_000_000;
    format!("{raw:06}")
}

pub fn issue_jwt(user_id: Uuid, email: &str, secret: &str, ttl_secs: i64) -> anyhow::Result<String> {
    let now = Utc::now().timestamp();
    let claims = JwtClaims {
        sub: user_id,
        email: email.to_string(),
        iat: now,
        exp: now + ttl_secs,
    };
    let header_b64 = URL_SAFE_NO_PAD.encode(r#"{"alg":"HS256","typ":"JWT"}"#);
    let claims_b64 = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&claims)?);
    let signing_input = format!("{header_b64}.{claims_b64}");

    let mut mac = HmacSha256::new_from_slice(secret.as_bytes())?;
    mac.update(signing_input.as_bytes());
    let sig_b64 = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
    Ok(format!("{signing_input}.{sig_b64}"))
}

pub fn verify_jwt(token: &str, secret: &str) -> anyhow::Result<JwtClaims> {
    let parts: Vec<&str> = token.split('.').collect();
    if parts.len() != 3 {
        anyhow::bail!("malformed JWT");
    }
    let signing_input = format!("{}.{}", parts[0], parts[1]);
    let sig_bytes = URL_SAFE_NO_PAD.decode(parts[2])?;

    let mut mac = HmacSha256::new_from_slice(secret.as_bytes())?;
    mac.update(signing_input.as_bytes());
    mac.verify_slice(&sig_bytes)
        .map_err(|_| anyhow::anyhow!("invalid JWT signature"))?;

    let claims_bytes = URL_SAFE_NO_PAD.decode(parts[1])?;
    let claims: JwtClaims = serde_json::from_slice(&claims_bytes)?;
    if claims.exp < Utc::now().timestamp() {
        anyhow::bail!("token expired");
    }
    Ok(claims)
}

/// Register a new user, hash password with Argon2id, and auto-provision LIVE_PAPER + REPLAY_SANDBOX accounts.
pub async fn register_user(
    pool: &PgPool,
    email: &str,
    phone: Option<&str>,
    password: &str,
) -> anyhow::Result<UserProfile> {
    let email_norm = email.trim().to_lowercase();
    if !email_norm.contains('@') || password.len() < 8 {
        anyhow::bail!("valid email and password (>= 8 chars) required");
    }
    let password_hash = hash_password(password)?;
    let phone_norm = phone.map(|p| p.trim().to_string()).filter(|p| !p.is_empty());

    let mut tx = pool.begin().await?;
    let row = sqlx::query(
        r#"
        INSERT INTO users (email, phone, password_hash, email_verified, phone_verified)
        VALUES ($1, $2, $3, FALSE, FALSE)
        RETURNING id, email, phone, email_verified, created_at
        "#,
    )
    .bind(&email_norm)
    .bind(&phone_norm)
    .bind(&password_hash)
    .fetch_one(&mut *tx)
    .await?;

    let user_id: Uuid = row.get("id");

    // Auto-provision LIVE_PAPER & REPLAY_SANDBOX accounts (INR, USD, USDT)
    for mode in ["LIVE_PAPER", "REPLAY_SANDBOX"] {
        for (currency, initial) in [
            ("USDT", dec!(100000.00000000)),
            ("INR", dec!(1000000.00000000)),
            ("USD", dec!(100000.00000000)),
        ] {
            let acc_id: Uuid = sqlx::query_scalar(
                r#"
                INSERT INTO trading_accounts (user_id, mode, currency, initial_capital, available_cash, blocked_margin)
                VALUES ($1, $2, $3, $4, $4, 0)
                RETURNING id
                "#,
            )
            .bind(user_id)
            .bind(mode)
            .bind(currency)
            .bind(initial)
            .fetch_one(&mut *tx)
            .await?;

            sqlx::query(
                "INSERT INTO ledger_entries (account_id, entry_type, amount, balance_after) VALUES ($1, 'DEPOSIT', $2, $2)",
            )
            .bind(acc_id)
            .bind(initial)
            .execute(&mut *tx)
            .await?;
        }
    }

    tx.commit().await?;

    Ok(UserProfile {
        id: user_id,
        email: row.get("email"),
        phone: row.get("phone"),
        email_verified: row.get("email_verified"),
        created_at: row.get("created_at"),
    })
}

/// Create and store a 6-digit SHA-256 hashed Email OTP challenge (5-minute TTL).
pub async fn create_email_otp(pool: &PgPool, email: &str) -> anyhow::Result<(Uuid, String)> {
    let email_norm = email.trim().to_lowercase();
    let user_id: Uuid = sqlx::query_scalar("SELECT id FROM users WHERE email = $1")
        .bind(&email_norm)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| anyhow::anyhow!("user not found"))?;

    let code = generate_6_digit_otp();
    let code_hash = sha256_hex(&code);
    let expires_at = Utc::now() + TimeDelta::minutes(5);

    sqlx::query(
        r#"
        INSERT INTO otp_challenges (user_id, channel, target, code_hash, expires_at)
        VALUES ($1, 'EMAIL', $2, $3, $4)
        "#,
    )
    .bind(user_id)
    .bind(&email_norm)
    .bind(&code_hash)
    .bind(expires_at)
    .execute(pool)
    .await?;

    Ok((user_id, code))
}

/// Verify an Email OTP challenge (max 5 attempts, 5-min TTL) and mark `email_verified = TRUE`.
pub async fn verify_email_otp(pool: &PgPool, email: &str, code: &str) -> anyhow::Result<UserProfile> {
    let email_norm = email.trim().to_lowercase();
    let mut tx = pool.begin().await?;

    let challenge = sqlx::query(
        r#"
        SELECT id, user_id, code_hash, attempts, expires_at
        FROM otp_challenges
        WHERE target = $1 AND channel = 'EMAIL' AND consumed_at IS NULL
        ORDER BY created_at DESC
        LIMIT 1
        FOR UPDATE
        "#,
    )
    .bind(&email_norm)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| anyhow::anyhow!("no active OTP challenge found"))?;

    let challenge_id: Uuid = challenge.get("id");
    let user_id: Uuid = challenge.get("user_id");
    let expected_hash: String = challenge.get("code_hash");
    let attempts: i32 = challenge.get("attempts");
    let expires_at: DateTime<Utc> = challenge.get("expires_at");

    if attempts >= 5 {
        anyhow::bail!("maximum OTP attempts exceeded; request a new OTP");
    }
    if expires_at < Utc::now() {
        anyhow::bail!("OTP expired");
    }

    if sha256_hex(code.trim()) != expected_hash {
        sqlx::query("UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = $1")
            .bind(challenge_id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        anyhow::bail!("invalid OTP code");
    }

    sqlx::query("UPDATE otp_challenges SET consumed_at = NOW() WHERE id = $1")
        .bind(challenge_id)
        .execute(&mut *tx)
        .await?;

    let urow = sqlx::query(
        "UPDATE users SET email_verified = TRUE, updated_at = NOW() WHERE id = $1 RETURNING id, email, phone, email_verified, created_at",
    )
    .bind(user_id)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;

    Ok(UserProfile {
        id: urow.get("id"),
        email: urow.get("email"),
        phone: urow.get("phone"),
        email_verified: urow.get("email_verified"),
        created_at: urow.get("created_at"),
    })
}

/// Authenticate user by email + password (Argon2id) and issue JWT + rotating refresh token.
pub async fn login_user(
    pool: &PgPool,
    email: &str,
    password: &str,
    jwt_secret: &str,
) -> anyhow::Result<AuthTokens> {
    let email_norm = email.trim().to_lowercase();
    let row = sqlx::query(
        "SELECT id, email, phone, password_hash, email_verified, created_at FROM users WHERE email = $1",
    )
    .bind(&email_norm)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| anyhow::anyhow!("invalid email or password"))?;

    let hash: String = row.get("password_hash");
    if !verify_password(password, &hash) {
        anyhow::bail!("invalid email or password");
    }

    let user = UserProfile {
        id: row.get("id"),
        email: row.get("email"),
        phone: row.get("phone"),
        email_verified: row.get("email_verified"),
        created_at: row.get("created_at"),
    };

    issue_auth_tokens(pool, user, jwt_secret).await
}

pub async fn issue_auth_tokens(
    pool: &PgPool,
    user: UserProfile,
    jwt_secret: &str,
) -> anyhow::Result<AuthTokens> {
    let ttl_secs = 900; // 15 min
    let access_token = issue_jwt(user.id, &user.email, jwt_secret, ttl_secs)?;
    let refresh_token = Uuid::new_v4().to_string();
    let refresh_hash = sha256_hex(&refresh_token);
    let expires_at = Utc::now() + TimeDelta::days(7);

    sqlx::query(
        "INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)",
    )
    .bind(user.id)
    .bind(&refresh_hash)
    .bind(expires_at)
    .execute(pool)
    .await?;

    Ok(AuthTokens {
        access_token,
        refresh_token,
        expires_in_secs: ttl_secs,
        user,
    })
}

/// Rotate refresh token and issue fresh JWT + refresh token.
pub async fn rotate_refresh_token(
    pool: &PgPool,
    refresh_token: &str,
    jwt_secret: &str,
) -> anyhow::Result<AuthTokens> {
    let token_hash = sha256_hex(refresh_token.trim());
    let mut tx = pool.begin().await?;

    let row = sqlx::query(
        "SELECT id, user_id, expires_at, revoked_at FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE",
    )
    .bind(&token_hash)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| anyhow::anyhow!("invalid refresh token"))?;

    let id: Uuid = row.get("id");
    let user_id: Uuid = row.get("user_id");
    let expires_at: DateTime<Utc> = row.get("expires_at");
    let revoked_at: Option<DateTime<Utc>> = row.get("revoked_at");

    if revoked_at.is_some() || expires_at < Utc::now() {
        anyhow::bail!("refresh token revoked or expired");
    }

    sqlx::query("UPDATE refresh_tokens SET revoked_at = NOW() WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;

    let urow = sqlx::query(
        "SELECT id, email, phone, email_verified, created_at FROM users WHERE id = $1",
    )
    .bind(user_id)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;

    let user = UserProfile {
        id: urow.get("id"),
        email: urow.get("email"),
        phone: urow.get("phone"),
        email_verified: urow.get("email_verified"),
        created_at: urow.get("created_at"),
    };

    issue_auth_tokens(pool, user, jwt_secret).await
}

pub async fn revoke_refresh_token(pool: &PgPool, refresh_token: &str) -> anyhow::Result<()> {
    let token_hash = sha256_hex(refresh_token.trim());
    sqlx::query("UPDATE refresh_tokens SET revoked_at = NOW() WHERE token_hash = $1")
        .bind(&token_hash)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn get_user_by_id(pool: &PgPool, user_id: Uuid) -> anyhow::Result<Option<UserProfile>> {
    let row = sqlx::query(
        "SELECT id, email, phone, email_verified, created_at FROM users WHERE id = $1",
    )
    .bind(user_id)
    .fetch_optional(pool)
    .await?;

    Ok(row.map(|r| UserProfile {
        id: r.get("id"),
        email: r.get("email"),
        phone: r.get("phone"),
        email_verified: r.get("email_verified"),
        created_at: r.get("created_at"),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn argon2_hash_and_verify_roundtrip() {
        let hash = hash_password("ErandilSecret#2026").unwrap();
        assert!(verify_password("ErandilSecret#2026", &hash));
        assert!(!verify_password("wrong-pass", &hash));
    }

    #[test]
    fn jwt_sign_and_verify_roundtrip() {
        let uid = Uuid::new_v4();
        let token = issue_jwt(uid, "a@b.com", "super-secret-key", 60).unwrap();
        let claims = verify_jwt(&token, "super-secret-key").unwrap();
        assert_eq!(claims.sub, uid);
        assert_eq!(claims.email, "a@b.com");
        assert!(verify_jwt(&token, "wrong-key").is_err());
    }
}
