use chrono::Utc;
use erandil_domain::{MarketTick, Order, OrderStatus, OrderType, ProductType, Side, SymbolId};
use erandil_engine::MatchingEngine;
use rust_decimal::Decimal;
use rust_decimal_macros::dec;
use std::time::Instant;
use uuid::Uuid;

fn percentile(sorted: &[u64], pct: f64) -> u64 {
    if sorted.is_empty() {
        return 0;
    }
    let idx = ((sorted.len() as f64 - 1.0) * pct).round() as usize;
    sorted[idx.min(sorted.len() - 1)]
}

#[tokio::main]
async fn main() {
    println!("=== Erandil Stage 6 Engine Benchmark ===");
    let engine = MatchingEngine::new();
    let symbols: Vec<SymbolId> = (1..=8).map(SymbolId).collect();

    // Seed initial quotes across 8 symbols (4 shards)
    for &sid in &symbols {
        engine.on_tick(MarketTick {
            symbol_id: sid,
            ltp: dec!(45000.00),
            bid: dec!(44999.50),
            ask: dec!(45000.50),
            bid_qty: dec!(100),
            ask_qty: dec!(100),
            last_qty: dec!(1),
            volume_24h: None,
            open_interest: None,
            timestamp: Utc::now(),
            ingest_ts_ns: 0,
        });
    }
    tokio::time::sleep(std::time::Duration::from_millis(20)).await;

    // 1. Tick ingestion throughput (50,000 ticks)
    let tick_count = 50_000usize;
    let tick_start = Instant::now();
    for i in 0..tick_count {
        let sid = symbols[i % symbols.len()];
        let delta = Decimal::from((i % 20) as i64) * dec!(0.10);
        let ltp = dec!(45000.00) + delta;
        engine.on_tick(MarketTick {
            symbol_id: sid,
            ltp,
            bid: ltp - dec!(0.50),
            ask: ltp + dec!(0.50),
            bid_qty: dec!(100),
            ask_qty: dec!(100),
            last_qty: dec!(1),
            volume_24h: None,
            open_interest: None,
            timestamp: Utc::now(),
            ingest_ts_ns: 0,
        });
    }
    let tick_elapsed = tick_start.elapsed();
    let ticks_per_sec = tick_count as f64 / tick_elapsed.as_secs_f64();
    println!(
        "Tick Ingestion: {tick_count} ticks in {:.2?} ({:.0} ticks/sec)",
        tick_elapsed, ticks_per_sec
    );

    // 2. Order matching latency & throughput (5,000 orders across 4 shards)
    let order_count = 5_000usize;
    let mut latencies_us = Vec::with_capacity(order_count);
    let acc_id = Uuid::new_v4();
    let order_start = Instant::now();

    for i in 0..order_count {
        let sid = symbols[i % symbols.len()];
        let now = Utc::now();
        let ord = Order {
            id: Uuid::new_v4(),
            account_id: acc_id,
            symbol_id: sid,
            idempotency_key: Uuid::new_v4(),
            side: if i % 2 == 0 { Side::Buy } else { Side::Sell },
            order_type: OrderType::Market,
            product_type: ProductType::Spot,
            qty: dec!(0.5),
            filled_qty: Decimal::ZERO,
            limit_price: None,
            trigger_price: None,
            avg_fill_price: None,
            time_in_force: erandil_domain::TimeInForce::Day,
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
            status: OrderStatus::Open,
            reject_reason: None,
            created_at: now,
            updated_at: now,
        };
        let t0 = Instant::now();
        let _ = engine.submit_order(ord).await.expect("submit");
        latencies_us.push(t0.elapsed().as_micros() as u64);
    }

    let order_elapsed = order_start.elapsed();
    latencies_us.sort_unstable();
    let orders_per_sec = order_count as f64 / order_elapsed.as_secs_f64();

    println!(
        "Order Matching: {order_count} orders in {:.2?} ({:.0} orders/sec)",
        order_elapsed, orders_per_sec
    );
    println!(
        "Latency (us):   p50={}us | p95={}us | p99={}us | max={}us",
        percentile(&latencies_us, 0.50),
        percentile(&latencies_us, 0.95),
        percentile(&latencies_us, 0.99),
        latencies_us.last().copied().unwrap_or(0)
    );
}
