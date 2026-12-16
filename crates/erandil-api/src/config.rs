#[derive(Clone, Debug)]
pub struct AppConfig {
    pub database_url: String,
    pub redis_url: String,
    pub bind_addr: String,
    pub jwt_secret: String,
    pub admin_api_key: String,
    pub require_auth: bool,
    pub resend_api_key: Option<String>,
}

impl AppConfig {
    pub fn from_env() -> anyhow::Result<Self> {
        Ok(Self {
            database_url: std::env::var("DATABASE_URL")?,
            redis_url: std::env::var("REDIS_URL")
                .unwrap_or_else(|_| "redis://127.0.0.1:6379".to_string()),
            bind_addr: std::env::var("ERANDIL_BIND")
                .unwrap_or_else(|_| "0.0.0.0:8080".to_string()),
            jwt_secret: std::env::var("ERANDIL_JWT_SECRET")
                .unwrap_or_else(|_| "erandil-dev-jwt-secret-change-in-prod".to_string()),
            admin_api_key: std::env::var("ERANDIL_ADMIN_KEY")
                .unwrap_or_else(|_| "erandil-dev-admin-key".to_string()),
            require_auth: std::env::var("ERANDIL_REQUIRE_AUTH").as_deref() == Ok("true"),
            resend_api_key: std::env::var("RESEND_API_KEY")
                .ok()
                .filter(|s| !s.is_empty()),
        })
    }
}
