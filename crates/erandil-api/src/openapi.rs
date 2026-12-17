use axum::Json;
use serde_json::{Value, json};
use std::sync::OnceLock;

static OPENAPI_SPEC: OnceLock<Value> = OnceLock::new();

pub fn build_openapi_spec() -> &'static Value {
    OPENAPI_SPEC.get_or_init(|| {
        json!({
            "openapi": "3.1.0",
            "info": {
                "title": "Erandil Institutional Paper Trading & Quant API",
                "version": "1.0.0",
                "description": "Multi-segment (Equity IN/US, F&O NFO, Crypto) paper execution, RMS, Portfolio Analytics, Behavioral Coach, and Developer Webhook API."
            },
            "servers": [
                { "url": "/", "description": "Active Erandil API Server" }
            ],
            "components": {
                "securitySchemes": {
                    "BearerAuth": { "type": "http", "scheme": "bearer", "bearerFormat": "JWT" },
                    "ApiKeyAuth": { "type": "apiKey", "in": "header", "name": "X-Api-Key" }
                }
            },
            "paths": {
                "/api/v1/orders": {
                    "get": { "summary": "List orders", "tags": ["Execution"] },
                    "post": {
                        "summary": "Place order (supports X-Idempotency-Key)",
                        "tags": ["Execution"],
                        "parameters": [
                            { "name": "X-Idempotency-Key", "in": "header", "required": false, "schema": { "type": "string" } }
                        ],
                        "requestBody": {
                            "required": true,
                            "content": {
                                "application/json": {
                                    "schema": {
                                        "type": "object",
                                        "required": ["account_id", "symbol_id", "side", "order_type", "product_type", "qty"],
                                        "properties": {
                                            "account_id": { "type": "string", "format": "uuid" },
                                            "symbol_id": { "type": "integer" },
                                            "side": { "type": "string", "enum": ["BUY", "SELL"] },
                                            "order_type": { "type": "string", "enum": ["MARKET", "LIMIT", "SL", "SL_M", "TRAILING_SL"] },
                                            "product_type": { "type": "string", "enum": ["CNC", "MIS", "NRML", "SPOT", "PERP"] },
                                            "qty": { "type": "string" },
                                            "limit_price": { "type": "string" }
                                        }
                                    }
                                }
                            }
                        }
                    }
                },
                "/api/v1/orders/preview": {
                    "post": { "summary": "Dry-run L2 slippage and segment fee/STT preview", "tags": ["Execution"] }
                },
                "/api/v1/positions": {
                    "get": { "summary": "List open positions", "tags": ["Portfolio"] }
                },
                "/api/v1/rms/status": {
                    "get": { "summary": "Get segment Kill-Switch lock state", "tags": ["RMS"] }
                },
                "/api/v1/rms/cooldown": {
                    "post": { "summary": "Activate 15-minute Tilt Cooldown lock", "tags": ["RMS"] }
                },
                "/api/v1/analytics/coach-snapshot": {
                    "get": { "summary": "Deterministic CoachSnapshot JSON (MFE/MAE, Kelly, Cost of Mistakes)", "tags": ["Coach"] }
                },
                "/api/v1/coach/reports": {
                    "get": { "summary": "List EOD & Weekly AI Coaching Reports", "tags": ["Coach"] }
                },
                "/api/v1/copilot/chat": {
                    "post": { "summary": "Tool-calling Ask Your Ledger Copilot", "tags": ["Coach"] }
                },
                "/api/v1/developer/keys": {
                    "get": { "summary": "List API keys", "tags": ["Developer"] },
                    "post": { "summary": "Create scoped API key", "tags": ["Developer"] }
                },
                "/api/v1/developer/webhooks": {
                    "get": { "summary": "List outbound webhooks", "tags": ["Developer"] },
                    "post": { "summary": "Register outbound webhook", "tags": ["Developer"] }
                },
                "/api/v1/developer/inbound-webhooks": {
                    "get": { "summary": "List TradingView inbound webhook tokens", "tags": ["Developer"] },
                    "post": { "summary": "Create inbound webhook token", "tags": ["Developer"] }
                },
                "/api/v1/developer/inbound/{token}": {
                    "post": { "summary": "Execute inbound TradingView webhook signal", "tags": ["Developer"] }
                }
            }
        })
    })
}

pub async fn get_openapi_json() -> Json<&'static Value> {
    Json(build_openapi_spec())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_openapi_json_valid() {
        let spec = build_openapi_spec();
        assert_eq!(spec["openapi"], "3.1.0");
        assert!(spec["paths"]["/api/v1/orders"].is_object());
        assert!(spec["paths"]["/api/v1/developer/keys"].is_object());
    }
}
