use chrono::Utc;
use dashmap::DashMap;
use erandil_domain::{
    Fill, MarketTick, Order, OrderStatus, OrderType, Side, SymbolId,
};
use erandil_rms::{DEFAULT_FEE_BPS, compute_fee};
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
    OrderOpened { order: Order },
    OrderCancelled { order: Order },
}

#[derive(Debug, Clone)]
pub enum ExecutionOutcome {
    Filled { order: Order, fill: Fill },
    Opened { order: Order },
    Rejected { order: Order, reason: String },
}

enum ShardCmd {
    Tick(MarketTick),
    SubmitOrder {
        order: Order,
        reply: oneshot::Sender<ExecutionOutcome>,
    },
    CancelOrder {
        order_id: Uuid,
        symbol_id: SymbolId,
        reply: oneshot::Sender<Option<Order>>,
    },
}

#[derive(Default)]
struct SymbolBook {
    latest_tick: Option<MarketTick>,
    resting_buys: BTreeMap<Decimal, VecDeque<Order>>,
    resting_sells: BTreeMap<Decimal, VecDeque<Order>>,
    sl_buys: BTreeMap<Decimal, VecDeque<Order>>,
    sl_sells: BTreeMap<Decimal, VecDeque<Order>>,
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
        let quotes = Arc::new(DashMap::new());
        let (events_tx, _) = broadcast::channel(4096);
        let mut shards = Vec::with_capacity(DEFAULT_SHARDS);

        for shard_id in 0..DEFAULT_SHARDS {
            let (tx, rx) = mpsc::channel(8192);
            shards.push(tx);
            let ev_tx = events_tx.clone();
            tokio::spawn(run_shard(shard_id, rx, ev_tx));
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

    pub fn on_tick(&self, tick: MarketTick) {
        self.quotes.insert(tick.symbol_id, tick.clone());
        let _ = self.shard_for(tick.symbol_id).try_send(ShardCmd::Tick(tick));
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
) {
    let mut books: HashMap<SymbolId, SymbolBook> = HashMap::new();

    while let Some(cmd) = rx.recv().await {
        metrics::gauge!("erandil_shard_queue_depth", "shard_id" => shard_id.to_string())
            .set(rx.len() as f64);

        match cmd {
            ShardCmd::Tick(tick) => {
                let start = Instant::now();
                let book = books.entry(tick.symbol_id).or_default();
                book.latest_tick = Some(tick.clone());
                process_triggers_and_resting(book, &tick, &events_tx);
                metrics::histogram!("erandil_engine_tick_us")
                    .record(start.elapsed().as_micros() as f64);
            }
            ShardCmd::SubmitOrder { order, reply } => {
                let start = Instant::now();
                let book = books.entry(order.symbol_id).or_default();
                let outcome = evaluate_new_order(book, order);
                match &outcome {
                    ExecutionOutcome::Filled { order, fill } => {
                        let _ = events_tx.send(EngineEvent::OrderFilled {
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
                metrics::histogram!("erandil_engine_match_duration_us")
                    .record(start.elapsed().as_micros() as f64);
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

fn build_fill(mut order: Order, exec_price: Decimal) -> (Order, Fill) {
    let now = Utc::now();
    let notional = (order.qty * exec_price).round_dp(8);
    let fee = compute_fee(notional, DEFAULT_FEE_BPS);

    order.filled_qty = order.qty;
    order.avg_fill_price = Some(exec_price);
    order.status = OrderStatus::Filled;
    order.updated_at = now;

    let fill = Fill {
        id: Uuid::new_v4(),
        order_id: order.id,
        account_id: order.account_id,
        symbol_id: order.symbol_id,
        side: order.side,
        qty: order.qty,
        price: exec_price,
        brokerage: fee,
        exchange_fee: Decimal::ZERO,
        taxes: Decimal::ZERO,
        executed_at: now,
    };

    (order, fill)
}

fn evaluate_new_order(book: &mut SymbolBook, mut order: Order) -> ExecutionOutcome {
    let Some(tick) = book.latest_tick.clone() else {
        order.status = OrderStatus::Rejected;
        order.reject_reason = Some("no quote available".to_string());
        return ExecutionOutcome::Rejected {
            order,
            reason: "no quote available".to_string(),
        };
    };

    match order.order_type {
        OrderType::Market => {
            let price = compute_exec_price(order.side, order.qty, &tick);
            let (filled_order, fill) = build_fill(order, price);
            ExecutionOutcome::Filled {
                order: filled_order,
                fill,
            }
        }
        OrderType::Limit => {
            let limit = order.limit_price.unwrap_or(tick.ltp);
            let marketable = match order.side {
                Side::Buy => limit >= tick.ask,
                Side::Sell => limit <= tick.bid,
            };
            if marketable {
                let price = match order.side {
                    Side::Buy => tick.ask,
                    Side::Sell => tick.bid,
                };
                let (filled_order, fill) = build_fill(order, price);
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
                // Promote immediately
                if order.order_type == OrderType::SlM {
                    let price = compute_exec_price(order.side, order.qty, &tick);
                    let (filled_order, fill) = build_fill(order, price);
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
            let (filled, fill) = build_fill(ord, price);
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
                let (filled, fill) = build_fill(ord, tick.ask);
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
                let (filled, fill) = build_fill(ord, tick.bid);
                let _ = events_tx.send(EngineEvent::OrderFilled {
                    order: filled,
                    fill,
                });
            }
        }
    }
}

fn remove_resting_order(book: &mut SymbolBook, order_id: Uuid) -> Option<Order> {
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
                let mut ord = queue.remove(pos)?;
                ord.status = OrderStatus::Cancelled;
                ord.updated_at = Utc::now();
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
    None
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
}
