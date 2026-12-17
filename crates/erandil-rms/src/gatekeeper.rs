use crate::{MAX_FEED_STALENESS_MS, RmsError};
use chrono::{DateTime, Utc};
use erandil_domain::{OrderType, PlaceOrderRequest, Side};
use rust_decimal::Decimal;
use rust_decimal_macros::dec;

#[derive(Debug, Clone)]
pub struct RmsSegmentRules {
    pub segment: String,
    pub max_daily_loss_abs: Option<Decimal>,
    pub max_daily_loss_pct: Option<Decimal>,
    pub max_consecutive_losses: i32,
    pub max_order_notional_pct: Decimal,
    pub price_band_pct: Decimal,
    pub max_net_delta_notional: Option<Decimal>,
    pub max_net_vega: Option<Decimal>,
}

impl Default for RmsSegmentRules {
    fn default() -> Self {
        Self {
            segment: "EQUITY_IN".to_string(),
            max_daily_loss_abs: None,
            max_daily_loss_pct: Some(dec!(0.05)),
            max_consecutive_losses: 0,
            max_order_notional_pct: dec!(0.25),
            price_band_pct: dec!(0.05),
            max_net_delta_notional: None,
            max_net_vega: None,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct KillSwitchState {
    pub is_locked: bool,
    pub reason: Option<String>,
    pub triggered_at: Option<DateTime<Utc>>,
    pub unlocks_at: Option<DateTime<Utc>>,
    pub consecutive_losses: i32,
}

impl KillSwitchState {
    pub fn is_actively_locked(&self, now: DateTime<Utc>) -> bool {
        if !self.is_locked {
            return false;
        }
        match self.unlocks_at {
            Some(unlock) => now < unlock,
            None => true,
        }
    }
}

pub struct PreTradeContext<'a> {
    pub order: &'a PlaceOrderRequest,
    pub mark_price: Decimal,
    pub feed_age_ms: i64,
    pub is_replay: bool,
    pub segment_equity: Decimal,
    pub realized_pnl_today: Decimal,
    pub unrealized_pnl: Decimal,
    pub current_position_qty: Decimal, // Signed: +long, -short
    pub rules: &'a RmsSegmentRules,
    pub lock_state: &'a KillSwitchState,
    pub projected_portfolio_delta: Option<Decimal>,
    pub projected_portfolio_vega: Option<Decimal>,
    pub now: DateTime<Utc>,
}

/// Strictly true only if the order reduces an existing open position without flipping sides.
pub fn is_reducing_position(side: Side, qty: Decimal, current_position_qty: Decimal) -> bool {
    if qty <= Decimal::ZERO {
        return false;
    }
    (current_position_qty > Decimal::ZERO && side == Side::Sell && qty <= current_position_qty)
        || (current_position_qty < Decimal::ZERO
            && side == Side::Buy
            && qty <= current_position_qty.abs())
}

/// Deterministic sub-millisecond pre-trade gatekeeper.
pub fn validate_pre_trade(ctx: &PreTradeContext<'_>) -> Result<(), RmsError> {
    let reducing = is_reducing_position(
        ctx.order.side,
        ctx.order.qty,
        ctx.current_position_qty,
    );

    // 1. Feed staleness check (exempt in replay mode and for reduce_only exits)
    if !ctx.is_replay && !reducing && ctx.feed_age_ms > MAX_FEED_STALENESS_MS {
        return Err(RmsError::StaleFeed {
            staleness_ms: ctx.feed_age_ms,
        });
    }

    // 2. Kill-Switch gate: when locked, only strictly reducing orders are permitted
    if ctx.lock_state.is_actively_locked(ctx.now) && !reducing {
        return Err(RmsError::KillSwitchLocked {
            segment: ctx.rules.segment.clone(),
            reason: ctx
                .lock_state
                .reason
                .clone()
                .unwrap_or_else(|| "RISK_LOCK".to_string()),
            unlocks_at: ctx
                .lock_state
                .unlocks_at
                .map(|t| t.to_rfc3339())
                .unwrap_or_else(|| "NEXT_SESSION".to_string()),
        });
    }

    // Reducing orders bypass opening fat-finger notional & Greek caps so traders are never trapped
    if reducing {
        return Ok(());
    }

    // 3. Price-band check for Limit / Stop-Limit orders
    if matches!(ctx.order.order_type, OrderType::Limit | OrderType::Sl)
        && let Some(limit_px) = ctx.order.limit_price
        && ctx.mark_price > Decimal::ZERO
        && ctx.rules.price_band_pct > Decimal::ZERO
    {
        let dev = ((limit_px - ctx.mark_price).abs() / ctx.mark_price).round_dp(6);
        if dev > ctx.rules.price_band_pct {
            return Err(RmsError::PriceBandBreach {
                limit_price: limit_px,
                mark_price: ctx.mark_price,
                dev_pct: (dev * dec!(100)).round_dp(2),
                band_pct: (ctx.rules.price_band_pct * dec!(100)).round_dp(2),
            });
        }
    }

    // 4. Fat-finger notional check against segment equity
    if ctx.segment_equity > Decimal::ZERO && ctx.rules.max_order_notional_pct > Decimal::ZERO {
        let px = ctx.order.limit_price.unwrap_or(ctx.mark_price);
        let notional = (ctx.order.qty * px).abs();
        let limit = (ctx.segment_equity * ctx.rules.max_order_notional_pct).round_dp(4);
        if notional > limit {
            return Err(RmsError::FatFingerNotional {
                notional: notional.round_dp(2),
                max_pct: (ctx.rules.max_order_notional_pct * dec!(100)).round_dp(2),
                limit: limit.round_dp(2),
            });
        }
    }

    // 5. Portfolio Greeks guardrails (NFO / Crypto)
    if let (Some(proj_delta), Some(cap_delta)) = (
        ctx.projected_portfolio_delta,
        ctx.rules.max_net_delta_notional,
    ) && proj_delta.abs() > cap_delta.abs()
    {
        return Err(RmsError::GreekOrMarginBreach {
            metric: "NetDeltaNotional".to_string(),
            projected: proj_delta.round_dp(2),
            cap: cap_delta.round_dp(2),
        });
    }

    if let (Some(proj_vega), Some(cap_vega)) =
        (ctx.projected_portfolio_vega, ctx.rules.max_net_vega)
        && proj_vega.abs() > cap_vega.abs()
    {
        return Err(RmsError::GreekOrMarginBreach {
            metric: "NetVega".to_string(),
            projected: proj_vega.round_dp(2),
            cap: cap_vega.round_dp(2),
        });
    }

    Ok(())
}

/// Evaluates whether current daily PnL or consecutive losses should trigger a hard kill-switch lock.
pub fn should_trigger_kill_switch(
    rules: &RmsSegmentRules,
    segment_equity: Decimal,
    realized_pnl_today: Decimal,
    unrealized_pnl: Decimal,
    consecutive_losses: i32,
) -> Option<&'static str> {
    let total_daily_pnl = realized_pnl_today + unrealized_pnl;
    if let Some(max_abs) = rules.max_daily_loss_abs
        && max_abs > Decimal::ZERO
        && total_daily_pnl <= -max_abs
    {
        return Some("DAILY_LOSS_LIMIT");
    }
    if let Some(max_pct) = rules.max_daily_loss_pct
        && max_pct > Decimal::ZERO
        && segment_equity > Decimal::ZERO
        && total_daily_pnl <= -(segment_equity * max_pct)
    {
        return Some("DAILY_LOSS_LIMIT");
    }
    if rules.max_consecutive_losses > 0 && consecutive_losses >= rules.max_consecutive_losses {
        return Some("CONSECUTIVE_LOSSES");
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Duration;
    use erandil_domain::{ProductType, SymbolId, TimeInForce};
    use uuid::Uuid;

    fn mk_req(side: Side, qty: Decimal, order_type: OrderType, limit_price: Option<Decimal>) -> PlaceOrderRequest {
        PlaceOrderRequest {
            account_id: Uuid::new_v4(),
            symbol_id: SymbolId(1),
            idempotency_key: Uuid::new_v4(),
            side,
            order_type,
            product_type: ProductType::Mis,
            qty,
            limit_price,
            trigger_price: None,
            time_in_force: TimeInForce::Day,
            post_only: false,
            reduce_only: false,
            trail_offset: None,
            trail_is_percent: false,
            disclosed_qty: None,
            leverage: None,
        }
    }

    #[test]
    fn test_kill_switch_blocks_open_allows_close() {
        let now = Utc::now();
        let rules = RmsSegmentRules::default();
        let lock = KillSwitchState {
            is_locked: true,
            reason: Some("DAILY_LOSS_LIMIT".to_string()),
            triggered_at: Some(now - Duration::minutes(5)),
            unlocks_at: Some(now + Duration::hours(4)),
            consecutive_losses: 3,
        };

        // 1. New Buy while Long 50 -> rejected
        let buy_req = mk_req(Side::Buy, dec!(10), OrderType::Market, None);
        let res_buy = validate_pre_trade(&PreTradeContext {
            order: &buy_req,
            mark_price: dec!(100),
            feed_age_ms: 100,
            is_replay: false,
            segment_equity: dec!(100000),
            realized_pnl_today: dec!(-2500),
            unrealized_pnl: dec!(0),
            current_position_qty: dec!(50),
            rules: &rules,
            lock_state: &lock,
            projected_portfolio_delta: None,
            projected_portfolio_vega: None,
            now,
        });
        assert!(matches!(res_buy, Err(RmsError::KillSwitchLocked { .. })));

        // 2. Flip Sell 100 while Long 50 -> rejected
        let flip_req = mk_req(Side::Sell, dec!(100), OrderType::Market, None);
        let res_flip = validate_pre_trade(&PreTradeContext {
            order: &flip_req,
            mark_price: dec!(100),
            feed_age_ms: 100,
            is_replay: false,
            segment_equity: dec!(100000),
            realized_pnl_today: dec!(-2500),
            unrealized_pnl: dec!(0),
            current_position_qty: dec!(50),
            rules: &rules,
            lock_state: &lock,
            projected_portfolio_delta: None,
            projected_portfolio_vega: None,
            now,
        });
        assert!(matches!(res_flip, Err(RmsError::KillSwitchLocked { .. })));

        // 3. Closing Sell 50 while Long 50 -> allowed
        let close_req = mk_req(Side::Sell, dec!(50), OrderType::Market, None);
        let res_close = validate_pre_trade(&PreTradeContext {
            order: &close_req,
            mark_price: dec!(100),
            feed_age_ms: 100,
            is_replay: false,
            segment_equity: dec!(100000),
            realized_pnl_today: dec!(-2500),
            unrealized_pnl: dec!(0),
            current_position_qty: dec!(50),
            rules: &rules,
            lock_state: &lock,
            projected_portfolio_delta: None,
            projected_portfolio_vega: None,
            now,
        });
        assert!(res_close.is_ok());
    }

    #[test]
    fn test_fat_finger_and_price_band() {
        let now = Utc::now();
        let rules = RmsSegmentRules {
            price_band_pct: dec!(0.05),
            max_order_notional_pct: dec!(0.25),
            ..Default::default()
        };
        let lock = KillSwitchState::default();

        // +8% above LTP with 5% band -> PriceBandBreach
        let bad_limit = mk_req(Side::Buy, dec!(10), OrderType::Limit, Some(dec!(108)));
        let res_band = validate_pre_trade(&PreTradeContext {
            order: &bad_limit,
            mark_price: dec!(100),
            feed_age_ms: 100,
            is_replay: false,
            segment_equity: dec!(100000),
            realized_pnl_today: dec!(0),
            unrealized_pnl: dec!(0),
            current_position_qty: dec!(0),
            rules: &rules,
            lock_state: &lock,
            projected_portfolio_delta: None,
            projected_portfolio_vega: None,
            now,
        });
        assert!(matches!(res_band, Err(RmsError::PriceBandBreach { .. })));

        // Order notional 30,000 > 25% of 100,000 -> FatFingerNotional
        let fat_req = mk_req(Side::Buy, dec!(300), OrderType::Market, None);
        let res_fat = validate_pre_trade(&PreTradeContext {
            order: &fat_req,
            mark_price: dec!(100),
            feed_age_ms: 100,
            is_replay: false,
            segment_equity: dec!(100000),
            realized_pnl_today: dec!(0),
            unrealized_pnl: dec!(0),
            current_position_qty: dec!(0),
            rules: &rules,
            lock_state: &lock,
            projected_portfolio_delta: None,
            projected_portfolio_vega: None,
            now,
        });
        assert!(matches!(res_fat, Err(RmsError::FatFingerNotional { .. })));
    }

    #[test]
    fn test_greek_guardrail_nfo() {
        let now = Utc::now();
        let rules = RmsSegmentRules {
            segment: "FNO_IN".to_string(),
            max_net_vega: Some(dec!(5000)),
            ..Default::default()
        };
        let lock = KillSwitchState::default();

        // Opening leg projecting Net Vega 6500 > 5000 -> GreekOrMarginBreach
        let open_req = mk_req(Side::Buy, dec!(50), OrderType::Market, None);
        let res_open = validate_pre_trade(&PreTradeContext {
            order: &open_req,
            mark_price: dec!(100),
            feed_age_ms: 100,
            is_replay: false,
            segment_equity: dec!(500000),
            realized_pnl_today: dec!(0),
            unrealized_pnl: dec!(0),
            current_position_qty: dec!(0),
            rules: &rules,
            lock_state: &lock,
            projected_portfolio_delta: None,
            projected_portfolio_vega: Some(dec!(6500)),
            now,
        });
        assert!(matches!(res_open, Err(RmsError::GreekOrMarginBreach { .. })));

        // Closing leg when Long 50 -> allowed
        let close_req = mk_req(Side::Sell, dec!(50), OrderType::Market, None);
        let res_close = validate_pre_trade(&PreTradeContext {
            order: &close_req,
            mark_price: dec!(100),
            feed_age_ms: 100,
            is_replay: false,
            segment_equity: dec!(500000),
            realized_pnl_today: dec!(0),
            unrealized_pnl: dec!(0),
            current_position_qty: dec!(50),
            rules: &rules,
            lock_state: &lock,
            projected_portfolio_delta: None,
            projected_portfolio_vega: Some(dec!(6500)),
            now,
        });
        assert!(res_close.is_ok());
    }
}
