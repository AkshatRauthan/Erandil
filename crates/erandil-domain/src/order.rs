use crate::SymbolId;
use chrono::{DateTime, Utc};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Side {
    Buy,
    Sell,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum OrderType {
    Market,
    Limit,
    Sl,
    SlM,
    TrailingSl,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ProductType {
    Cnc,
    Mis,
    Nrml,
    Spot,
    Perp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum TimeInForce {
    #[default]
    Day,
    Ioc,
    Fok,
    Gtc,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum OrderStatus {
    PendingRms,
    Open,
    PartiallyFilled,
    Filled,
    Cancelled,
    Rejected,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaceOrderRequest {
    pub account_id: Uuid,
    pub symbol_id: SymbolId,
    pub idempotency_key: Uuid,
    pub side: Side,
    pub order_type: OrderType,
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
    pub leverage: Option<Decimal>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModifyOrderRequest {
    pub qty: Option<Decimal>,
    pub limit_price: Option<Decimal>,
    pub trigger_price: Option<Decimal>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Order {
    pub id: Uuid,
    pub account_id: Uuid,
    pub symbol_id: SymbolId,
    pub idempotency_key: Uuid,
    pub side: Side,
    pub order_type: OrderType,
    pub product_type: ProductType,
    pub qty: Decimal,
    pub filled_qty: Decimal,
    pub limit_price: Option<Decimal>,
    pub trigger_price: Option<Decimal>,
    pub avg_fill_price: Option<Decimal>,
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
    pub high_water_mark: Option<Decimal>,
    #[serde(default)]
    pub disclosed_qty: Option<Decimal>,
    #[serde(default)]
    pub parent_order_id: Option<Uuid>,
    #[serde(default)]
    pub oco_group_id: Option<Uuid>,
    #[serde(default)]
    pub leg_role: Option<String>,
    #[serde(default)]
    pub leverage: Option<Decimal>,
    pub status: OrderStatus,
    pub reject_reason: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GttRule {
    pub id: Uuid,
    pub account_id: Uuid,
    pub symbol_id: SymbolId,
    pub side: Side,
    pub order_type: OrderType,
    pub product_type: ProductType,
    pub qty: Decimal,
    pub trigger_price: Decimal,
    pub limit_price: Option<Decimal>,
    pub trigger_direction: String, // "ABOVE" | "BELOW"
    pub status: String,            // "ACTIVE" | "TRIGGERED" | "CANCELLED"
    pub triggered_order_id: Option<Uuid>,
    pub expires_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Fill {
    pub id: Uuid,
    pub order_id: Uuid,
    pub account_id: Uuid,
    pub symbol_id: SymbolId,
    pub side: Side,
    pub qty: Decimal,
    pub price: Decimal,
    pub brokerage: Decimal,
    pub exchange_fee: Decimal,
    pub taxes: Decimal,
    pub executed_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Position {
    pub account_id: Uuid,
    pub symbol_id: SymbolId,
    pub product_type: ProductType,
    pub net_qty: Decimal,
    pub avg_entry_price: Decimal,
    pub realized_pnl: Decimal,
    pub blocked_margin: Decimal,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TradingAccount {
    pub id: Uuid,
    pub user_id: Uuid,
    pub mode: String,
    pub currency: String,
    pub initial_capital: Decimal,
    pub available_cash: Decimal,
    pub blocked_margin: Decimal,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LedgerEntry {
    pub id: i64,
    pub account_id: Uuid,
    pub ref_order_id: Option<Uuid>,
    pub ref_fill_id: Option<Uuid>,
    pub entry_type: String,
    pub amount: Decimal,
    pub balance_after: Decimal,
    pub created_at: DateTime<Utc>,
}
