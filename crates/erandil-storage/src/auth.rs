use argon2::{
    Argon2,
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString, rand_core::OsRng},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, TimeDelta, Utc};
use hmac::{Hmac, Mac};
use rust_decimal_macros::dec;
use serde::{Deserialize, Serialize};
use sha1::Sha1;
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};
use uuid::Uuid;

type HmacSha1 = Hmac<Sha1>;
type HmacSha256 = Hmac<Sha256>;

const BASE32_ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

pub fn base32_encode(data: &[u8]) -> String {
    let mut out = String::new();
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;
    for &b in data {
        buf = (buf << 8) | (b as u32);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(BASE32_ALPHABET[((buf >> bits) & 0x1f) as usize] as char);
        }
    }
    if bits > 0 {
        out.push(BASE32_ALPHABET[((buf << (5 - bits)) & 0x1f) as usize] as char);
    }
    out
}

pub fn base32_decode(input: &str) -> anyhow::Result<Vec<u8>> {
    let mut out = Vec::new();
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;
    for ch in input.trim().trim_end_matches('=').bytes() {
        let val = match ch.to_ascii_uppercase() {
            b'A'..=b'Z' => ch.to_ascii_uppercase() - b'A',
            b'2'..=b'7' => ch - b'2' + 26,
            b' ' | b'-' => continue,
            _ => anyhow::bail!("invalid base32 char"),
        };
        buf = (buf << 5) | (val as u32);
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Ok(out)
}

pub fn generate_totp_secret() -> String {
    let u1 = Uuid::new_v4();
    let u2 = Uuid::new_v4();
    let mut bytes = [0u8; 20];
    bytes[..16].copy_from_slice(u1.as_bytes());
    bytes[16..].copy_from_slice(&u2.as_bytes()[..4]);
    base32_encode(&bytes)
}

/// RFC 6238 TOTP (HMAC-SHA1, 6 digits, 30-second step).
pub fn totp_code_at(secret_base32: &str, unix_secs: u64) -> anyhow::Result<String> {
    let key = base32_decode(secret_base32)?;
    let counter = unix_secs / 30;
    let mut mac = HmacSha1::new_from_slice(&key)?;
    mac.update(&counter.to_be_bytes());
    let hash = mac.finalize().into_bytes();
    let offset = (hash[19] & 0x0f) as usize;
    let bin = ((hash[offset] as u32 & 0x7f) << 24)
        | ((hash[offset + 1] as u32) << 16)
        | ((hash[offset + 2] as u32) << 8)
        | (hash[offset + 3] as u32);
    Ok(format!("{:06}", bin % 1_000_000))
}

/// Verify TOTP code with ±1 step (30s) clock-skew tolerance.
pub fn verify_totp(secret_base32: &str, code: &str) -> bool {
    let trimmed = code.trim();
    if trimmed.len() != 6 || !trimmed.chars().all(|c| c.is_ascii_digit()) {
        return false;
    }
    let now = Utc::now().timestamp().max(0) as u64;
    for offset in [-30_i64, 0, 30] {
        let t = (now as i64 + offset).max(0) as u64;
        if let Ok(expected) = totp_code_at(secret_base32, t) {
            if expected == trimmed {
                return true;
            }
        }
    }
    false
}

pub fn build_otpauth_uri(email: &str, secret: &str) -> String {
    format!(
        "otpauth://totp/Erandil:{email}?secret={secret}&issuer=Erandil&algorithm=SHA1&digits=6&period=30"
    )
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TotpSetupResponse {
    pub secret: String,
    pub otpauth_uri: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserProfile {
    pub id: Uuid,
    pub email: String,
    pub phone: Option<String>,
    pub email_verified: bool,
    pub totp_enabled: bool,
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
        INSERT INTO users (email, phone, password_hash, email_verified, phone_verified, totp_enabled)
        VALUES ($1, $2, $3, FALSE, FALSE, FALSE)
        RETURNING id, email, phone, email_verified, totp_enabled, created_at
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
        totp_enabled: row.get("totp_enabled"),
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
        "UPDATE users SET email_verified = TRUE, updated_at = NOW() WHERE id = $1 RETURNING id, email, phone, email_verified, totp_enabled, created_at",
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
        totp_enabled: urow.get("totp_enabled"),
        created_at: urow.get("created_at"),
    })
}

/// Generate and store a pending TOTP secret for a user (not enabled until verified).
pub async fn setup_totp(pool: &PgPool, user_id: Uuid) -> anyhow::Result<TotpSetupResponse> {
    let email: String = sqlx::query_scalar("SELECT email FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_one(pool)
        .await?;

    let secret = generate_totp_secret();
    sqlx::query("UPDATE users SET totp_secret = $1, totp_enabled = FALSE, updated_at = NOW() WHERE id = $2")
        .bind(&secret)
        .bind(user_id)
        .execute(pool)
        .await?;

    Ok(TotpSetupResponse {
        otpauth_uri: build_otpauth_uri(&email, &secret),
        secret,
    })
}

/// Confirm user's authenticator app code and enable TOTP MFA.
pub async fn enable_totp(pool: &PgPool, user_id: Uuid, code: &str) -> anyhow::Result<UserProfile> {
    let secret: Option<String> = sqlx::query_scalar("SELECT totp_secret FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_one(pool)
        .await?;

    let secret = secret.ok_or_else(|| anyhow::anyhow!("TOTP not initialized; call setup first"))?;
    if !verify_totp(&secret, code) {
        anyhow::bail!("invalid TOTP code");
    }

    let urow = sqlx::query(
        "UPDATE users SET totp_enabled = TRUE, updated_at = NOW() WHERE id = $1 RETURNING id, email, phone, email_verified, totp_enabled, created_at",
    )
    .bind(user_id)
    .fetch_one(pool)
    .await?;

    Ok(UserProfile {
        id: urow.get("id"),
        email: urow.get("email"),
        phone: urow.get("phone"),
        email_verified: urow.get("email_verified"),
        totp_enabled: urow.get("totp_enabled"),
        created_at: urow.get("created_at"),
    })
}

/// Disable TOTP MFA after verifying current TOTP code.
pub async fn disable_totp(pool: &PgPool, user_id: Uuid, code: &str) -> anyhow::Result<UserProfile> {
    let secret: Option<String> = sqlx::query_scalar("SELECT totp_secret FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_one(pool)
        .await?;

    if let Some(sec) = secret {
        if !verify_totp(&sec, code) {
            anyhow::bail!("invalid TOTP code");
        }
    }

    let urow = sqlx::query(
        "UPDATE users SET totp_enabled = FALSE, totp_secret = NULL, updated_at = NOW() WHERE id = $1 RETURNING id, email, phone, email_verified, totp_enabled, created_at",
    )
    .bind(user_id)
    .fetch_one(pool)
    .await?;

    Ok(UserProfile {
        id: urow.get("id"),
        email: urow.get("email"),
        phone: urow.get("phone"),
        email_verified: urow.get("email_verified"),
        totp_enabled: urow.get("totp_enabled"),
        created_at: urow.get("created_at"),
    })
}

/// Authenticate user by email + password (Argon2id) + optional TOTP MFA code.
pub async fn login_user(
    pool: &PgPool,
    email: &str,
    password: &str,
    totp_code: Option<&str>,
    jwt_secret: &str,
) -> anyhow::Result<AuthTokens> {
    let email_norm = email.trim().to_lowercase();
    let row = sqlx::query(
        "SELECT id, email, phone, password_hash, email_verified, totp_enabled, totp_secret, created_at FROM users WHERE email = $1",
    )
    .bind(&email_norm)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| anyhow::anyhow!("invalid email or password"))?;

    let hash: String = row.get("password_hash");
    if !verify_password(password, &hash) {
        anyhow::bail!("invalid email or password");
    }

    let totp_enabled: bool = row.get("totp_enabled");
    if totp_enabled {
        let code = totp_code.ok_or_else(|| anyhow::anyhow!("MFA_REQUIRED"))?;
        let secret: String = row
            .get::<Option<String>, _>("totp_secret")
            .ok_or_else(|| anyhow::anyhow!("TOTP secret missing"))?;
        if !verify_totp(&secret, code) {
            anyhow::bail!("invalid TOTP code");
        }
    }

    let user = UserProfile {
        id: row.get("id"),
        email: row.get("email"),
        phone: row.get("phone"),
        email_verified: row.get("email_verified"),
        totp_enabled,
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
        "SELECT id, email, phone, email_verified, totp_enabled, created_at FROM users WHERE id = $1",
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
        totp_enabled: urow.get("totp_enabled"),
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
        "SELECT id, email, phone, email_verified, totp_enabled, created_at FROM users WHERE id = $1",
    )
    .bind(user_id)
    .fetch_optional(pool)
    .await?;

    Ok(row.map(|r| UserProfile {
        id: r.get("id"),
        email: r.get("email"),
        phone: r.get("phone"),
        email_verified: r.get("email_verified"),
        totp_enabled: r.get("totp_enabled"),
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

    #[test]
    fn totp_matches_rfc6238_vector_and_verifies() {
        // RFC 6238 SHA1 test secret: "12345678901234567890" -> Base32: GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ
        let secret = base32_encode(b"12345678901234567890");
        assert_eq!(secret, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
        assert_eq!(totp_code_at(&secret, 59).unwrap(), "287082");

        let generated = generate_totp_secret();
        let now = Utc::now().timestamp() as u64;
        let code = totp_code_at(&generated, now).unwrap();
        assert!(verify_totp(&generated, &code));
        assert!(!verify_totp(&generated, "000000"));
    }
}
