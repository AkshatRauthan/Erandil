use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ApiScope {
    #[serde(rename = "read:market")]
    ReadMarket,
    #[serde(rename = "read:portfolio")]
    ReadPortfolio,
    #[serde(rename = "trade:equity")]
    TradeEquity,
    #[serde(rename = "trade:fno")]
    TradeFno,
    #[serde(rename = "trade:crypto")]
    TradeCrypto,
    #[serde(rename = "admin:webhooks")]
    AdminWebhooks,
}

impl ApiScope {
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "read:market" => Some(Self::ReadMarket),
            "read:portfolio" => Some(Self::ReadPortfolio),
            "trade:equity" => Some(Self::TradeEquity),
            "trade:fno" => Some(Self::TradeFno),
            "trade:crypto" => Some(Self::TradeCrypto),
            "admin:webhooks" => Some(Self::AdminWebhooks),
            _ => None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct AuthenticatedApiKey {
    pub key_id: Uuid,
    pub user_id: Uuid,
    pub scopes: Vec<ApiScope>,
    pub rate_limit_rps: u32,
    pub order_limit_rps: u32,
}

impl AuthenticatedApiKey {
    pub fn require_scope(&self, required: ApiScope) -> Result<(), (StatusCode, String)> {
        if self.scopes.contains(&required) {
            Ok(())
        } else {
            Err((
                StatusCode::FORBIDDEN,
                format!("INSUFFICIENT_SCOPE: missing {:?}", required),
            ))
        }
    }

    pub fn require_trade_scope_for_segment(&self, segment: &str) -> Result<(), (StatusCode, String)> {
        let required = match segment.trim().to_ascii_uppercase().as_str() {
            "EQUITY_IN" | "EQUITY_US" | "EQUITY" => ApiScope::TradeEquity,
            "FNO_IN" | "FNO" => ApiScope::TradeFno,
            "CRYPTO" => ApiScope::TradeCrypto,
            _ => {
                return Err((
                    StatusCode::BAD_REQUEST,
                    format!("unknown segment for scope check: {segment}"),
                ));
            }
        };
        self.require_scope(required)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_rbac_segment_isolation() {
        let key = AuthenticatedApiKey {
            key_id: Uuid::new_v4(),
            user_id: Uuid::new_v4(),
            scopes: vec![ApiScope::ReadMarket, ApiScope::TradeCrypto],
            rate_limit_rps: 10,
            order_limit_rps: 5,
        };

        assert!(key.require_trade_scope_for_segment("CRYPTO").is_ok());
        let fno_err = key.require_trade_scope_for_segment("FNO_IN").unwrap_err();
        assert_eq!(fno_err.0, StatusCode::FORBIDDEN);
        assert!(fno_err.1.contains("INSUFFICIENT_SCOPE"));
    }
}
