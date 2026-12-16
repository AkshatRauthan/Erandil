use erandil_domain::{Order, OrderType, ProductType, Side, TimeInForce};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Deserialize)]
pub struct AccountFilter {
    pub account_id: Option<Uuid>,
    pub symbol_id: Option<u32>,
}

#[derive(Deserialize)]
pub struct CreateOrderBody {
    pub account_id: Uuid,
    pub symbol_id: u32,
    pub idempotency_key: Option<Uuid>,
    pub side: Side,
    pub order_type: OrderType,
    #[serde(default = "default_product")]
    pub product_type: ProductType,
    pub qty: Decimal,
    pub limit_price: Option<Decimal>,
    pub trigger_price: Option<Decimal>,
    #[serde(default)]
    pub time_in_force: TimeInForce,
    #[serde(default)]
    pub post_only: bool,
    #[serde(default)]
    pub reduce_only: bool,
    #[serde(default)]
    pub trail_offset: Option<Decimal>,
    #[serde(default)]
    pub trail_is_percent: bool,
    #[serde(default)]
    pub disclosed_qty: Option<Decimal>,
    #[serde(default)]
    pub bracket_target_price: Option<Decimal>,
    #[serde(default)]
    pub bracket_sl_price: Option<Decimal>,
    #[serde(default)]
    pub leverage: Option<Decimal>,
}

#[derive(Deserialize)]
pub struct CreateGttBody {
    pub account_id: Uuid,
    pub symbol_id: u32,
    pub side: Side,
    pub order_type: OrderType,
    #[serde(default = "default_product")]
    pub product_type: ProductType,
    pub qty: Decimal,
    pub trigger_price: Decimal,
    pub limit_price: Option<Decimal>,
    pub trigger_direction: String,
    #[serde(default = "default_gtt_days")]
    pub expires_in_days: i64,
}

#[derive(Deserialize, Clone)]
pub struct BasketLegBody {
    pub symbol_id: u32,
    pub side: Side,
    pub order_type: OrderType,
    #[serde(default = "default_product")]
    pub product_type: ProductType,
    pub qty: Decimal,
    pub limit_price: Option<Decimal>,
    pub trigger_price: Option<Decimal>,
}

#[derive(Deserialize)]
pub struct BasketOrderBody {
    pub account_id: Uuid,
    pub legs: Vec<BasketLegBody>,
}

#[derive(Serialize)]
pub struct BasketOrderResponse {
    pub account_id: Uuid,
    pub executed_legs: Vec<Order>,
    pub hedge_margin_relief_applied: bool,
}

pub fn default_gtt_days() -> i64 {
    365
}

pub fn default_product() -> ProductType {
    ProductType::Spot
}
