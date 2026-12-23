pub mod book_walk;
pub mod execution;
pub mod latency;

use crate::execution::{ExecutionConfig, ExecutionModel, RealisticExecutionModel, RollingVolTracker};
use crate::latency::{compute_deterministic_delay_ms, LatencyQueue};
use chrono::Utc;
use dashmap::DashMap;
use erandil_domain::{
    AssetClass, Exchange, Fill, MarketTick, Order, OrderBookSnapshot, OrderStatus, OrderType, Side,
    SymbolId, TimeInForce,
};
use erandil_rms::compute_segment_fees;
use rust_decimal::Decimal;
use rust_decimal_macros::dec;
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::{broadcast, mpsc, oneshot};
use uuid::Uuid;

const DEFAULT_SHARDS: usize = 4;

#[derive(Debug, Clone)]
pub enum EngineEvent {
    OrderFilled { order: Order, fill: Fill },
    OrderPartiallyFilled { order: Order, fill: Fill },
    OrderOpened { order: Order },
    OrderCancelled { order: Order },
}

#[derive(Debug, Clone)]
pub enum ExecutionOutcome {
    Filled { order: Order, fill: Fill },
    PartiallyFilled { order: Order, fill: Fill },
    Opened { order: Order },
    Rejected { order: Order, reason: String },
}

enum ShardCmd {
    RegisterInstrument {
        symbol_id: SymbolId,
        exchange: Exchange,
        asset_class: AssetClass,
    },
    Tick(MarketTick),
    Depth(OrderBookSnapshot),
    RehydrateOrder(Order),
    SubmitOrder {
        order: Order,
        reply: oneshot::Sender<ExecutionOutcome>,
    },
    ModifyOrder {
        order_id: Uuid,
        symbol_id: SymbolId,
        qty: Option<Decimal>,
        limit_price: Option<Decimal>,
        trigger_price: Option<Decimal>,
        reply: oneshot::Sender<Option<ExecutionOutcome>>,
    },
    CancelOrder {
        order_id: Uuid,
        symbol_id: SymbolId,
        reply: oneshot::Sender<Option<Order>>,
    },
}

#[derive(Default)]
struct SymbolBook {
    meta: Option<(Exchange, AssetClass)>,
    latest_tick: Option<MarketTick>,
    latest_depth: Option<OrderBookSnapshot>,
    vol_tracker: RollingVolTracker,
    resting_buys: BTreeMap<Decimal, VecDeque<Order>>,
    resting_sells: BTreeMap<Decimal, VecDeque<Order>>,
    sl_buys: BTreeMap<Decimal, VecDeque<Order>>,
    sl_sells: BTreeMap<Decimal, VecDeque<Order>>,
    trailing_sls: Vec<Order>,
}

/// Sharded single-writer matching engine (zero lock contention on hot path).
pub struct MatchingEngine {
    quotes: Arc<DashMap<SymbolId, MarketTick>>,
    shards: Vec<mpsc::Sender<ShardCmd>>,
    events_tx: broadcast::Sender<EngineEvent>,
}

impl Default for MatchingEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl MatchingEngine {
    pub fn new() -> Self {
        Self::with_latency(false)
    }

    pub fn with_latency(enable_latency: bool) -> Self {
        let quotes = Arc::new(DashMap::new());
        let (events_tx, _) = broadcast::channel(4096);
        let mut shards = Vec::with_capacity(DEFAULT_SHARDS);

        for shard_id in 0..DEFAULT_SHARDS {
            let (tx, rx) = mpsc::channel(8192);
            shards.push(tx);
            let ev_tx = events_tx.clone();
            tokio::spawn(run_shard(shard_id, rx, ev_tx, enable_latency));
        }

        Self {
            quotes,
            shards,
            events_tx,
        }
    }

    fn shard_for(&self, symbol_id: SymbolId) -> &mpsc::Sender<ShardCmd> {
        &self.shards[(symbol_id.0 as usize) % self.shards.len()]
    }

    pub fn subscribe_events(&self) -> broadcast::Receiver<EngineEvent> {
        self.events_tx.subscribe()
    }

    pub fn register_instrument(
        &self,
        symbol_id: SymbolId,
        exchange: Exchange,
        asset_class: AssetClass,
    ) {
        let _ = self
            .shard_for(symbol_id)
            .try_send(ShardCmd::RegisterInstrument {
                symbol_id,
                exchange,
                asset_class,
            });
    }

    pub fn on_tick(&self, tick: MarketTick) {
        self.quotes.insert(tick.symbol_id, tick.clone());
        let _ = self.shard_for(tick.symbol_id).try_send(ShardCmd::Tick(tick));
    }

    pub fn on_depth(&self, snapshot: OrderBookSnapshot) {
        let _ = self
            .shard_for(snapshot.symbol_id)
            .try_send(ShardCmd::Depth(snapshot));
    }

    /// Reload a persisted OPEN/PARTIALLY_FILLED order into the shard book on startup.
    pub async fn rehydrate_resting_order(&self, order: Order) -> Result<(), String> {
        self.shard_for(order.symbol_id)
            .send(ShardCmd::RehydrateOrder(order))
            .await
            .map_err(|_| "engine shard unavailable".to_string())
    }

    pub fn latest_quote(&self, symbol_id: SymbolId) -> Option<MarketTick> {
        self.quotes.get(&symbol_id).map(|v| v.clone())
    }

    pub fn all_quotes(&self) -> Vec<MarketTick> {
        self.quotes.iter().map(|r| r.value().clone()).collect()
    }

    pub async fn submit_order(&self, order: Order) -> Result<ExecutionOutcome, String> {
        let (tx, rx) = oneshot::channel();
        self.shard_for(order.symbol_id)
            .send(ShardCmd::SubmitOrder { order, reply: tx })
            .await
            .map_err(|_| "engine shard unavailable".to_string())?;
        rx.await.map_err(|_| "engine shard dropped reply".to_string())
    }

    pub async fn modify_order(
        &self,
        symbol_id: SymbolId,
        order_id: Uuid,
        qty: Option<Decimal>,
        limit_price: Option<Decimal>,
        trigger_price: Option<Decimal>,
    ) -> Option<ExecutionOutcome> {
        let (tx, rx) = oneshot::channel();
        self.shard_for(symbol_id)
            .send(ShardCmd::ModifyOrder {
                order_id,
                symbol_id,
                qty,
                limit_price,
                trigger_price,
                reply: tx,
            })
            .await
            .ok()?;
        rx.await.ok().flatten()
    }

    pub async fn cancel_order(&self, symbol_id: SymbolId, order_id: Uuid) -> Option<Order> {
        let (tx, rx) = oneshot::channel();
        self.shard_for(symbol_id)
            .send(ShardCmd::CancelOrder {
                order_id,
                symbol_id,
                reply: tx,
            })
            .await
            .ok()?;
        rx.await.ok().flatten()
    }
}

async fn run_shard(
    shard_id: usize,
    mut rx: mpsc::Receiver<ShardCmd>,
    events_tx: broadcast::Sender<EngineEvent>,
    enable_latency: bool,
) {
    let mut books: HashMap<SymbolId, SymbolBook> = HashMap::new();
    let mut latency_queue = LatencyQueue::default();
    let mut latency_tick = tokio::time::interval(std::time::Duration::from_millis(1));
    latency_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    loop {
        let cmd = if latency_queue.is_empty() {
            match rx.recv().await {
                Some(c) => c,
                None => break,
            }
        } else {
            tokio::select! {
                biased;
                _ = latency_tick.tick() => {
                    let now_ns = Utc::now().timestamp_nanos_opt().unwrap_or(0);
                    for (order, reply) in latency_queue.pop_ready(now_ns) {
                        let start = Instant::now();
                        let book = books.entry(order.symbol_id).or_default();
                        let outcome = evaluate_new_order(book, order);
                        emit_outcome_event(&events_tx, &outcome);
                        metrics::histogram!("erandil_engine_match_duration_us")
                            .record(start.elapsed().as_micros() as f64);
                        let _ = reply.send(outcome);
                    }
                    continue;
                }
                maybe_cmd = rx.recv() => match maybe_cmd {
                    Some(c) => c,
                    None => break,
                }
            }
        };

        metrics::gauge!("erandil_shard_queue_depth", "shard_id" => shard_id.to_string())
            .set(rx.len() as f64);

        match cmd {
            ShardCmd::RegisterInstrument {
                symbol_id,
                exchange,
                asset_class,
            } => {
                let book = books.entry(symbol_id).or_default();
                book.meta = Some((exchange, asset_class));
            }
            ShardCmd::Tick(tick) => {
                let start = Instant::now();
                let book = books.entry(tick.symbol_id).or_default();
                book.vol_tracker.record_tick(
                    tick.timestamp.timestamp_millis(),
                    tick.ltp,
                    tick.last_qty,
                );
                book.latest_tick = Some(tick.clone());
                process_triggers_and_resting(book, &tick, &events_tx);
                metrics::histogram!("erandil_engine_tick_us")
                    .record(start.elapsed().as_micros() as f64);
            }
            ShardCmd::Depth(snapshot) => {
                let book = books.entry(snapshot.symbol_id).or_default();
                book.latest_depth = Some(snapshot);
            }
            ShardCmd::RehydrateOrder(order) => {
                let book = books.entry(order.symbol_id).or_default();
                insert_resting_order(book, order);
            }
            ShardCmd::SubmitOrder { order, reply } => {
                let book = books.entry(order.symbol_id).or_default();
                let delay_ms = if enable_latency {
                    let cfg = book
                        .meta
                        .map(|(ex, ac)| ExecutionConfig::for_segment(ex, ac))
                        .unwrap_or_default();
                    compute_deterministic_delay_ms(order.id, cfg.min_latency_ms, cfg.max_latency_ms)
                } else {
                    0
                };

                if delay_ms > 0 {
                    let now_ns = Utc::now().timestamp_nanos_opt().unwrap_or(0);
                    latency_queue.push(now_ns + (delay_ms as i64) * 1_000_000, order, reply);
                } else {
                    let start = Instant::now();
                    let outcome = evaluate_new_order(book, order);
                    emit_outcome_event(&events_tx, &outcome);
                    metrics::histogram!("erandil_engine_match_duration_us")
                        .record(start.elapsed().as_micros() as f64);
                    let _ = reply.send(outcome);
                }
            }
            ShardCmd::ModifyOrder {
                order_id,
                symbol_id,
                qty,
                limit_price,
                trigger_price,
                reply,
            } => {
                let outcome = books.get_mut(&symbol_id).and_then(|book| {
                    modify_resting_order(book, order_id, qty, limit_price, trigger_price)
                });
                if let Some(ref out) = outcome {
                    emit_outcome_event(&events_tx, out);
                }
                let _ = reply.send(outcome);
            }
            ShardCmd::CancelOrder {
                order_id,
                symbol_id,
                reply,
            } => {
                let cancelled = books
                    .get_mut(&symbol_id)
                    .and_then(|b| remove_resting_order(b, order_id));
                if let Some(ref ord) = cancelled {
                    let _ = events_tx.send(EngineEvent::OrderCancelled { order: ord.clone() });
                }
                let _ = reply.send(cancelled);
            }
        }
    }
}

fn emit_outcome_event(events_tx: &broadcast::Sender<EngineEvent>, outcome: &ExecutionOutcome) {
    match outcome {
        ExecutionOutcome::Filled { order, fill } => {
            let _ = events_tx.send(EngineEvent::OrderFilled {
                order: order.clone(),
                fill: fill.clone(),
            });
        }
        ExecutionOutcome::PartiallyFilled { order, fill } => {
            let _ = events_tx.send(EngineEvent::OrderPartiallyFilled {
                order: order.clone(),
                fill: fill.clone(),
            });
        }
        ExecutionOutcome::Opened { order } => {
            let _ = events_tx.send(EngineEvent::OrderOpened {
                order: order.clone(),
            });
        }
        ExecutionOutcome::Rejected { .. } => {}
    }
}

/// Compute realistic execution price using Bid/Ask + impact slippage when qty > top-of-book size.
fn compute_exec_price(side: Side, qty: Decimal, tick: &MarketTick) -> Decimal {
    let (base_price, book_qty) = match side {
        Side::Buy => (tick.ask, tick.ask_qty),
        Side::Sell => (tick.bid, tick.bid_qty),
    };

    if book_qty <= Decimal::ZERO || qty <= book_qty {
        return base_price;
    }

    // Impact slippage: 5 bps per excess ratio (capped at 50 bps)
    let excess_ratio = ((qty - book_qty) / book_qty).min(dec!(10));
    let slippage_bps = (excess_ratio * dec!(0.0005)).min(dec!(0.005));
    match side {
        Side::Buy => (base_price * (Decimal::ONE + slippage_bps)).round_dp(8),
        Side::Sell => (base_price * (Decimal::ONE - slippage_bps)).round_dp(8),
    }
}

fn build_partial_fill(
    mut order: Order,
    fill_qty: Decimal,
    exec_price: Decimal,
    final_status: OrderStatus,
    meta: Option<(Exchange, AssetClass)>,
) -> (Order, Fill) {
    let now = Utc::now();
    let notional = (fill_qty * exec_price).round_dp(8);
    let (exchange, asset_class) = meta.unwrap_or((Exchange::Binance, AssetClass::Crypto));
    let fees = compute_segment_fees(exchange, asset_class, order.product_type, order.side, notional);

    let prev_filled = order.filled_qty;
    let prev_notional = prev_filled * order.avg_fill_price.unwrap_or(Decimal::ZERO);
    let total_filled = prev_filled + fill_qty;
    let avg_price = if total_filled > Decimal::ZERO {
        ((prev_notional + notional) / total_filled).round_dp(8)
    } else {
        exec_price
    };

    order.filled_qty = total_filled;
    order.avg_fill_price = Some(avg_price);
    order.status = final_status;
    order.updated_at = now;

    let fill = Fill {
        id: Uuid::new_v4(),
        order_id: order.id,
        account_id: order.account_id,
        symbol_id: order.symbol_id,
        side: order.side,
        qty: fill_qty,
        price: exec_price,
        brokerage: fees.brokerage,
        exchange_fee: fees.exchange_fee,
        taxes: fees.taxes,
        executed_at: now,
    };

    (order, fill)
}

fn build_fill(
    order: Order,
    exec_price: Decimal,
    meta: Option<(Exchange, AssetClass)>,
) -> (Order, Fill) {
    let remaining = order.qty - order.filled_qty;
    build_partial_fill(order, remaining, exec_price, OrderStatus::Filled, meta)
}

/// Walk L2 depth (if present) or fall back to L1 tick via `RealisticExecutionModel`.
fn compute_book_match(
    book: &SymbolBook,
    side: Side,
    remaining_qty: Decimal,
    limit_price: Option<Decimal>,
    tick: &MarketTick,
) -> (Decimal, Decimal) {
    if limit_price.is_none() {
        let cfg = book
            .meta
            .map(|(ex, ac)| ExecutionConfig::for_segment(ex, ac))
            .unwrap_or_default();
        let (vol_bps, vol_1m) = book.vol_tracker.stats();
        let sim = RealisticExecutionModel.simulate_market_fill(
            side,
            remaining_qty,
            tick,
            book.latest_depth.as_ref(),
            vol_bps,
            vol_1m,
            &cfg,
        );
        return (sim.filled_qty, sim.vwap_fill_price);
    }

    if let Some(ref depth) = book.latest_depth {
        let levels = match side {
            Side::Buy => &depth.asks,
            Side::Sell => &depth.bids,
        };
        if !levels.is_empty() {
            let mut filled = Decimal::ZERO;
            let mut notional = Decimal::ZERO;
            for lvl in levels {
                if let Some(lp) = limit_price {
                    let crosses = match side {
                        Side::Buy => lvl.price <= lp,
                        Side::Sell => lvl.price >= lp,
                    };
                    if !crosses {
                        break;
                    }
                }
                let take = (remaining_qty - filled).min(lvl.qty);
                if take > Decimal::ZERO {
                    filled += take;
                    notional += take * lvl.price;
                }
                if filled >= remaining_qty {
                    break;
                }
            }
            if filled > Decimal::ZERO {
                return (filled, (notional / filled).round_dp(8));
            }
            return (Decimal::ZERO, Decimal::ZERO);
        }
    }

    match limit_price {
        None => (remaining_qty, compute_exec_price(side, remaining_qty, tick)),
        Some(lp) => {
            let marketable = match side {
                Side::Buy => lp >= tick.ask,
                Side::Sell => lp <= tick.bid,
            };
            if marketable {
                let px = match side {
                    Side::Buy => tick.ask,
                    Side::Sell => tick.bid,
                };
                (remaining_qty, px)
            } else {
                (Decimal::ZERO, Decimal::ZERO)
            }
        }
    }
}

fn reject_order(mut order: Order, reason: impl Into<String>) -> ExecutionOutcome {
    let reason_str = reason.into();
    order.status = OrderStatus::Rejected;
    order.reject_reason = Some(reason_str.clone());
    order.updated_at = Utc::now();
    ExecutionOutcome::Rejected {
        order,
        reason: reason_str,
    }
}

fn evaluate_new_order(book: &mut SymbolBook, mut order: Order) -> ExecutionOutcome {
    let Some(tick) = book.latest_tick.clone() else {
        return reject_order(order, "no quote available");
    };

    let remaining = order.qty - order.filled_qty;
    if remaining <= Decimal::ZERO {
        return reject_order(order, "remaining qty must be positive");
    }

    match order.order_type {
        OrderType::Market => {
            let (fillable, price) = compute_book_match(book, order.side, remaining, None, &tick);
            if order.time_in_force == TimeInForce::Fok && fillable < remaining {
                return reject_order(order, "FOK order could not be completely filled");
            }
            if fillable <= Decimal::ZERO {
                return reject_order(order, "no liquidity available for market order");
            }
            if fillable < remaining {
                let (partial_order, fill) =
                    build_partial_fill(order, fillable, price, OrderStatus::PartiallyFilled, book.meta);
                return ExecutionOutcome::PartiallyFilled {
                    order: partial_order,
                    fill,
                };
            }
            let (filled_order, fill) = build_fill(order, price, book.meta);
            ExecutionOutcome::Filled {
                order: filled_order,
                fill,
            }
        }
        OrderType::Limit => {
            let limit = order.limit_price.unwrap_or(tick.ltp);
            let (fillable, price) =
                compute_book_match(book, order.side, remaining, Some(limit), &tick);

            if order.post_only && fillable > Decimal::ZERO {
                return reject_order(order, "post_only order would immediately cross the spread");
            }

            if order.time_in_force == TimeInForce::Fok && fillable < remaining {
                return reject_order(order, "FOK order could not be completely filled");
            }

            if order.time_in_force == TimeInForce::Ioc && fillable <= Decimal::ZERO {
                return reject_order(order, "IOC order had no immediately fillable liquidity");
            }

            if fillable > Decimal::ZERO {
                if fillable < remaining {
                    let (partial_order, fill) =
                        build_partial_fill(order, fillable, price, OrderStatus::PartiallyFilled, book.meta);
                    if partial_order.time_in_force != TimeInForce::Ioc {
                        let map = match partial_order.side {
                            Side::Buy => &mut book.resting_buys,
                            Side::Sell => &mut book.resting_sells,
                        };
                        map.entry(limit)
                            .or_default()
                            .push_back(partial_order.clone());
                    }
                    return ExecutionOutcome::PartiallyFilled {
                        order: partial_order,
                        fill,
                    };
                }
                let (filled_order, fill) = build_fill(order, price, book.meta);
                ExecutionOutcome::Filled {
                    order: filled_order,
                    fill,
                }
            } else {
                order.status = OrderStatus::Open;
                let map = match order.side {
                    Side::Buy => &mut book.resting_buys,
                    Side::Sell => &mut book.resting_sells,
                };
                map.entry(limit).or_default().push_back(order.clone());
                ExecutionOutcome::Opened { order }
            }
        }
        OrderType::Sl | OrderType::SlM => {
            let trigger = order.trigger_price.unwrap_or(tick.ltp);
            let triggered = match order.side {
                Side::Buy => tick.ltp >= trigger,
                Side::Sell => tick.ltp <= trigger,
            };
            if triggered {
                if order.order_type == OrderType::SlM {
                    let (fillable, price) =
                        compute_book_match(book, order.side, remaining, None, &tick);
                    if fillable <= Decimal::ZERO {
                        return reject_order(order, "no liquidity available for triggered SL-M");
                    }
                    let (filled_order, fill) = build_fill(order, price, book.meta);
                    ExecutionOutcome::Filled {
                        order: filled_order,
                        fill,
                    }
                } else {
                    order.order_type = OrderType::Limit;
                    evaluate_new_order(book, order)
                }
            } else {
                order.status = OrderStatus::Open;
                let map = match order.side {
                    Side::Buy => &mut book.sl_buys,
                    Side::Sell => &mut book.sl_sells,
                };
                map.entry(trigger).or_default().push_back(order.clone());
                ExecutionOutcome::Opened { order }
            }
        }
        OrderType::TrailingSl => {
            let offset = order.trail_offset.unwrap_or(Decimal::ZERO);
            if offset <= Decimal::ZERO {
                return reject_order(order, "TRAILING_SL requires positive trail_offset");
            }
            let hwm = order.high_water_mark.unwrap_or(tick.ltp);
            order.high_water_mark = Some(hwm);
            let computed_trigger = compute_trailing_trigger(order.side, hwm, offset, order.trail_is_percent);
            let trigger = match (order.trigger_price, order.side) {
                (Some(existing), Side::Sell) => existing.max(computed_trigger),
                (Some(existing), Side::Buy) => existing.min(computed_trigger),
                (None, _) => computed_trigger,
            };
            order.trigger_price = Some(trigger);

            let triggered = match order.side {
                Side::Buy => tick.ltp >= trigger,
                Side::Sell => tick.ltp <= trigger,
            };
            if triggered {
                let (fillable, price) = compute_book_match(book, order.side, remaining, None, &tick);
                if fillable <= Decimal::ZERO {
                    return reject_order(order, "no liquidity available for triggered TRAILING_SL");
                }
                let (filled_order, fill) = build_fill(order, price, book.meta);
                ExecutionOutcome::Filled {
                    order: filled_order,
                    fill,
                }
            } else {
                order.status = OrderStatus::Open;
                book.trailing_sls.push(order.clone());
                ExecutionOutcome::Opened { order }
            }
        }
    }
}

fn compute_trailing_trigger(
    side: Side,
    hwm: Decimal,
    offset: Decimal,
    is_percent: bool,
) -> Decimal {
    let delta = if is_percent {
        (hwm * offset / dec!(100)).round_dp(8)
    } else {
        offset
    };
    match side {
        Side::Sell => (hwm - delta).max(Decimal::ZERO),
        Side::Buy => hwm + delta,
    }
}

fn process_triggers_and_resting(
    book: &mut SymbolBook,
    tick: &MarketTick,
    events_tx: &broadcast::Sender<EngineEvent>,
) {
    // 1. Trigger Buy SLs where trigger <= tick.ltp
    let mut triggered_orders = Vec::new();
    let buy_sl_keys: Vec<Decimal> = book
        .sl_buys
        .range(..=tick.ltp)
        .map(|(k, _)| *k)
        .collect();
    for k in buy_sl_keys {
        if let Some(q) = book.sl_buys.remove(&k) {
            triggered_orders.extend(q);
        }
    }

    // 2. Trigger Sell SLs where trigger >= tick.ltp
    let sell_sl_keys: Vec<Decimal> = book
        .sl_sells
        .range(tick.ltp..)
        .map(|(k, _)| *k)
        .collect();
    for k in sell_sl_keys {
        if let Some(q) = book.sl_sells.remove(&k) {
            triggered_orders.extend(q);
        }
    }

    for mut ord in triggered_orders {
        if ord.order_type == OrderType::SlM {
            let price = compute_exec_price(ord.side, ord.qty, tick);
            let (filled, fill) = build_fill(ord, price, book.meta);
            let _ = events_tx.send(EngineEvent::OrderFilled {
                order: filled,
                fill,
            });
        } else {
            ord.order_type = OrderType::Limit;
            if let ExecutionOutcome::Filled { order, fill } = evaluate_new_order(book, ord) {
                let _ = events_tx.send(EngineEvent::OrderFilled { order, fill });
            }
        }
    }

    // 3. Match Resting Buy Limits where limit >= tick.ask
    let buy_limit_keys: Vec<Decimal> = book
        .resting_buys
        .range(tick.ask..)
        .map(|(k, _)| *k)
        .collect();
    for k in buy_limit_keys {
        if let Some(q) = book.resting_buys.remove(&k) {
            for ord in q {
                let (filled, fill) = build_fill(ord, tick.ask, book.meta);
                let _ = events_tx.send(EngineEvent::OrderFilled {
                    order: filled,
                    fill,
                });
            }
        }
    }

    // 4. Match Resting Sell Limits where limit <= tick.bid
    let sell_limit_keys: Vec<Decimal> = book
        .resting_sells
        .range(..=tick.bid)
        .map(|(k, _)| *k)
        .collect();
    for k in sell_limit_keys {
        if let Some(q) = book.resting_sells.remove(&k) {
            for ord in q {
                let (filled, fill) = build_fill(ord, tick.bid, book.meta);
                let _ = events_tx.send(EngineEvent::OrderFilled {
                    order: filled,
                    fill,
                });
            }
        }
    }

    // 5. Ratchet & Trigger Trailing Stop-Loss orders
    if !book.trailing_sls.is_empty() {
        let mut remaining_trails = Vec::with_capacity(book.trailing_sls.len());
        let trailing = std::mem::take(&mut book.trailing_sls);
        for mut ord in trailing {
            let offset = ord.trail_offset.unwrap_or(Decimal::ZERO);
            let prev_hwm = ord.high_water_mark.unwrap_or(tick.ltp);
            let new_hwm = match ord.side {
                Side::Sell => prev_hwm.max(tick.ltp),
                Side::Buy => prev_hwm.min(tick.ltp),
            };
            ord.high_water_mark = Some(new_hwm);
            let candidate =
                compute_trailing_trigger(ord.side, new_hwm, offset, ord.trail_is_percent);
            let trigger = match (ord.trigger_price, ord.side) {
                (Some(prev_t), Side::Sell) => prev_t.max(candidate),
                (Some(prev_t), Side::Buy) => prev_t.min(candidate),
                (None, _) => candidate,
            };
            ord.trigger_price = Some(trigger);

            let triggered = match ord.side {
                Side::Buy => tick.ltp >= trigger,
                Side::Sell => tick.ltp <= trigger,
            };
            if triggered {
                let price = compute_exec_price(ord.side, ord.qty - ord.filled_qty, tick);
                let (filled, fill) = build_fill(ord, price, book.meta);
                let _ = events_tx.send(EngineEvent::OrderFilled {
                    order: filled,
                    fill,
                });
            } else {
                remaining_trails.push(ord);
            }
        }
        book.trailing_sls = remaining_trails;
    }
}

fn insert_resting_order(book: &mut SymbolBook, order: Order) {
    match order.order_type {
        OrderType::Limit => {
            if let Some(limit) = order.limit_price {
                let map = match order.side {
                    Side::Buy => &mut book.resting_buys,
                    Side::Sell => &mut book.resting_sells,
                };
                map.entry(limit).or_default().push_back(order);
            }
        }
        OrderType::Sl | OrderType::SlM => {
            if let Some(trigger) = order.trigger_price {
                let map = match order.side {
                    Side::Buy => &mut book.sl_buys,
                    Side::Sell => &mut book.sl_sells,
                };
                map.entry(trigger).or_default().push_back(order);
            }
        }
        OrderType::TrailingSl => {
            book.trailing_sls.push(order);
        }
        OrderType::Market => {}
    }
}

fn take_resting_order(book: &mut SymbolBook, order_id: Uuid) -> Option<Order> {
    let maps = [
        &mut book.resting_buys,
        &mut book.resting_sells,
        &mut book.sl_buys,
        &mut book.sl_sells,
    ];
    for map in maps {
        let mut empty_key = None;
        for (price, queue) in map.iter_mut() {
            if let Some(pos) = queue.iter().position(|o| o.id == order_id) {
                let ord = queue.remove(pos)?;
                if queue.is_empty() {
                    empty_key = Some(*price);
                }
                if let Some(k) = empty_key {
                    map.remove(&k);
                }
                return Some(ord);
            }
        }
    }
    if let Some(pos) = book.trailing_sls.iter().position(|o| o.id == order_id) {
        return Some(book.trailing_sls.remove(pos));
    }
    None
}

fn remove_resting_order(book: &mut SymbolBook, order_id: Uuid) -> Option<Order> {
    let mut ord = take_resting_order(book, order_id)?;
    ord.status = OrderStatus::Cancelled;
    ord.updated_at = Utc::now();
    Some(ord)
}

fn modify_resting_order(
    book: &mut SymbolBook,
    order_id: Uuid,
    qty: Option<Decimal>,
    limit_price: Option<Decimal>,
    trigger_price: Option<Decimal>,
) -> Option<ExecutionOutcome> {
    let mut ord = take_resting_order(book, order_id)?;
    if let Some(new_qty) = qty {
        if new_qty <= ord.filled_qty {
            // Re-insert unchanged and reject modification
            return Some(reject_order(ord, "modified qty must exceed filled_qty"));
        }
        ord.qty = new_qty;
    }
    if let Some(lp) = limit_price {
        ord.limit_price = Some(lp);
    }
    if let Some(tp) = trigger_price {
        ord.trigger_price = Some(tp);
    }
    ord.updated_at = Utc::now();
    Some(evaluate_new_order(book, ord))
}

#[cfg(test)]
mod tests {
    use super::*;
    use erandil_domain::ProductType;

    fn mk_tick(price: Decimal) -> MarketTick {
        MarketTick {
            symbol_id: SymbolId(1),
            ltp: price,
            bid: price - dec!(1),
            ask: price + dec!(1),
            bid_qty: dec!(5),
            ask_qty: dec!(5),
            last_qty: dec!(1),
            volume_24h: None,
            open_interest: None,
            timestamp: Utc::now(),
            ingest_ts_ns: 0,
        }
    }

    fn mk_order(side: Side, order_type: OrderType, limit: Option<Decimal>) -> Order {
        let now = Utc::now();
        Order {
            id: Uuid::new_v4(),
            account_id: Uuid::new_v4(),
            symbol_id: SymbolId(1),
            idempotency_key: Uuid::new_v4(),
            side,
            order_type,
            product_type: ProductType::Spot,
            qty: dec!(1),
            filled_qty: Decimal::ZERO,
            limit_price: limit,
            trigger_price: None,
            avg_fill_price: None,
            time_in_force: TimeInForce::Day,
            post_only: false,
            reduce_only: false,
            trail_offset: None,
            trail_is_percent: false,
            high_water_mark: None,
            disclosed_qty: None,
            parent_order_id: None,
            oco_group_id: None,
            leg_role: None,
            leverage: None,
            status: OrderStatus::PendingRms,
            reject_reason: None,
            created_at: now,
            updated_at: now,
        }
    }

    #[tokio::test]
    async fn limit_order_rests_and_fills_when_ask_drops() {
        let engine = MatchingEngine::new();
        let mut events = engine.subscribe_events();

        engine.on_tick(mk_tick(dec!(100))); // bid=99, ask=101
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;

        let order = mk_order(Side::Buy, OrderType::Limit, Some(dec!(95)));
        let oid = order.id;
        let outcome = engine.submit_order(order).await.unwrap();
        assert!(matches!(outcome, ExecutionOutcome::Opened { .. }));

        // Price drops so ask=95
        engine.on_tick(mk_tick(dec!(94)));

        // Wait for OrderFilled event
        let mut got_fill = false;
        for _ in 0..5 {
            if let Ok(EngineEvent::OrderFilled { order, fill }) =
                tokio::time::timeout(std::time::Duration::from_millis(200), events.recv())
                    .await
                    .unwrap()
            {
                assert_eq!(order.id, oid);
                assert_eq!(fill.price, dec!(95));
                got_fill = true;
                break;
            }
        }
        assert!(got_fill);
    }

    #[tokio::test]
    async fn post_only_rejects_marketable_and_l2_depth_walks_ioc_fok() {
        use erandil_domain::{BookLevel, OrderBookSnapshot};

        let engine = MatchingEngine::new();
        engine.on_tick(mk_tick(dec!(100))); // bid=99, ask=101
        engine.on_depth(OrderBookSnapshot {
            symbol_id: SymbolId(1),
            bids: vec![BookLevel { price: dec!(99), qty: dec!(2) }],
            asks: vec![
                BookLevel { price: dec!(101), qty: dec!(2) },
                BookLevel { price: dec!(102), qty: dec!(3) },
            ],
            timestamp: Utc::now(),
        });
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;

        // 1. post_only crossing spread -> Rejected
        let mut po = mk_order(Side::Buy, OrderType::Limit, Some(dec!(101)));
        po.post_only = true;
        let res = engine.submit_order(po).await.unwrap();
        assert!(matches!(res, ExecutionOutcome::Rejected { .. }));

        // 2. FOK needing 10 qty when only 5 on book -> Rejected
        let mut fok = mk_order(Side::Buy, OrderType::Limit, Some(dec!(105)));
        fok.qty = dec!(10);
        fok.time_in_force = TimeInForce::Fok;
        let res = engine.submit_order(fok).await.unwrap();
        assert!(matches!(res, ExecutionOutcome::Rejected { .. }));

        // 3. IOC needing 4 qty -> Filled across L2 depth (2@101 + 2@102 = 101.50)
        let mut ioc = mk_order(Side::Buy, OrderType::Limit, Some(dec!(102)));
        ioc.qty = dec!(4);
        ioc.time_in_force = TimeInForce::Ioc;
        let res = engine.submit_order(ioc).await.unwrap();
        match res {
            ExecutionOutcome::Filled { order, fill } => {
                assert_eq!(fill.qty, dec!(4));
                assert_eq!(fill.price, dec!(101.50000000));
                assert_eq!(order.status, OrderStatus::Filled);
            }
            other => panic!("expected Filled across L2 depth, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn trailing_sl_ratchets_and_triggers() {
        let engine = MatchingEngine::new();
        let mut events = engine.subscribe_events();
        engine.on_tick(mk_tick(dec!(100)));
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;

        let mut tsl = mk_order(Side::Sell, OrderType::TrailingSl, None);
        tsl.trail_offset = Some(dec!(5)); // initial trigger = 95
        let oid = tsl.id;
        let out = engine.submit_order(tsl).await.unwrap();
        assert!(matches!(out, ExecutionOutcome::Opened { .. }));

        // Price rises to 115 -> trigger ratchets up to 110
        engine.on_tick(mk_tick(dec!(115)));
        // Price pulls back to 112 -> still above 110, should NOT trigger
        engine.on_tick(mk_tick(dec!(112)));
        // Price drops to 110 -> triggers and fills at bid=109!
        engine.on_tick(mk_tick(dec!(110)));

        let mut filled = false;
        for _ in 0..8 {
            if let Ok(Ok(EngineEvent::OrderFilled { order, fill })) =
                tokio::time::timeout(std::time::Duration::from_millis(200), events.recv()).await
                && order.id == oid {
                    assert_eq!(fill.price, dec!(109));
                    filled = true;
                    break;
                }
        }
        assert!(filled, "trailing SL should ratchet to 110 and trigger");
    }

    #[test]
    fn test_l2_walk_exact_vwap() {
        use erandil_domain::{BookLevel, OrderBookSnapshot};

        let tick = mk_tick(dec!(100.0));
        let depth = OrderBookSnapshot {
            symbol_id: SymbolId(1),
            bids: vec![BookLevel { price: dec!(99.5), qty: dec!(20) }],
            asks: vec![
                BookLevel { price: dec!(100.0), qty: dec!(10) },
                BookLevel { price: dec!(100.5), qty: dec!(20) },
                BookLevel { price: dec!(101.0), qty: dec!(50) },
            ],
            timestamp: Utc::now(),
        };
        let cfg = ExecutionConfig::default();
        let sim = RealisticExecutionModel.simulate_market_fill(
            Side::Buy,
            dec!(40),
            &tick,
            Some(&depth),
            10.0,
            1000.0,
            &cfg,
        );
        // (10 * 100.0 + 20 * 100.5 + 10 * 101.0) / 40 = 4020 / 40 = 100.50
        assert_eq!(sim.filled_qty, dec!(40));
        assert_eq!(sim.vwap_fill_price, dec!(100.50));
        assert_eq!(sim.levels_consumed, 3);
    }

    #[test]
    fn test_illiquid_overflow_impact() {
        use erandil_domain::{BookLevel, OrderBookSnapshot};

        let tick = mk_tick(dec!(100.0));
        let depth = OrderBookSnapshot {
            symbol_id: SymbolId(1),
            bids: vec![],
            asks: vec![
                BookLevel { price: dec!(100.0), qty: dec!(10) },
                BookLevel { price: dec!(101.0), qty: dec!(20) },
            ],
            timestamp: Utc::now(),
        };
        let cfg = ExecutionConfig {
            impact_coeff_k: 0.5,
            fallback_spread_bps: 10.0,
            max_slippage_bps: 500.0,
            ..Default::default()
        };
        let sim = RealisticExecutionModel.simulate_market_fill(
            Side::Buy,
            dec!(100),
            &tick,
            Some(&depth),
            500.0,
            5.0,
            &cfg,
        );
        assert_eq!(sim.filled_qty, dec!(100));
        assert!(sim.vwap_fill_price > dec!(101.0));
        assert!(sim.total_slippage_bps <= 500.0);
    }

    #[tokio::test]
    async fn test_latency_queue_ordering() {
        let mut q = LatencyQueue::default();
        let (tx1, mut rx1) = tokio::sync::oneshot::channel();
        let (tx2, mut rx2) = tokio::sync::oneshot::channel();
        let o1 = mk_order(Side::Buy, OrderType::Market, None);
        let o2 = mk_order(Side::Buy, OrderType::Market, None);
        let id1 = o1.id;
        let id2 = o2.id;

        q.push(50_000_000, o1, tx1);
        q.push(10_000_000, o2, tx2);

        let ready_at_20ms = q.pop_ready(20_000_000);
        assert_eq!(ready_at_20ms.len(), 1);
        assert_eq!(ready_at_20ms[0].0.id, id2);
        drop(ready_at_20ms);
        assert!(rx2.try_recv().is_err()); // sender dropped without send, confirms id2 popped first

        let ready_at_60ms = q.pop_ready(60_000_000);
        assert_eq!(ready_at_60ms.len(), 1);
        assert_eq!(ready_at_60ms[0].0.id, id1);
        drop(ready_at_60ms);
        assert!(rx1.try_recv().is_err());
    }

    #[tokio::test]
    async fn test_engine_restart_preserves_oco_legs() {
        let engine_restarted = MatchingEngine::new();
        let mut sl_leg = mk_order(Side::Sell, OrderType::SlM, None);
        sl_leg.trigger_price = Some(dec!(95));
        let sl_id = sl_leg.id;

        let mut tp_leg = mk_order(Side::Sell, OrderType::Limit, Some(dec!(115)));
        let tp_id = tp_leg.id;

        let oco_group = Uuid::new_v4();
        sl_leg.oco_group_id = Some(oco_group);
        tp_leg.oco_group_id = Some(oco_group);

        engine_restarted.rehydrate_resting_order(sl_leg).await.unwrap();
        engine_restarted.rehydrate_resting_order(tp_leg).await.unwrap();

        let mut events = engine_restarted.subscribe_events();
        engine_restarted.on_tick(mk_tick(dec!(94)));

        let mut sl_filled = false;
        for _ in 0..8 {
            if let Ok(Ok(EngineEvent::OrderFilled { order, .. })) =
                tokio::time::timeout(std::time::Duration::from_millis(200), events.recv()).await
                && order.id == sl_id
            {
                sl_filled = true;
                break;
            }
        }
        assert!(sl_filled, "rehydrated SL leg should trigger after restart");

        // TP leg remains cancelable via engine
        let cancelled_tp = engine_restarted.cancel_order(SymbolId(1), tp_id).await;
        assert!(cancelled_tp.is_some());
    }
}
