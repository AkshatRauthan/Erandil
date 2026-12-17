use crate::ExecutionOutcome;
use erandil_domain::Order;
use std::cmp::{Ordering, Reverse};
use std::collections::BinaryHeap;
use tokio::sync::oneshot;

pub struct DelayedOrder {
    pub release_ts_ns: i64,
    pub seq: u64,
    pub order: Order,
    pub reply: oneshot::Sender<ExecutionOutcome>,
}

impl PartialEq for DelayedOrder {
    fn eq(&self, other: &Self) -> bool {
        self.release_ts_ns == other.release_ts_ns && self.seq == other.seq
    }
}

impl Eq for DelayedOrder {}

impl PartialOrd for DelayedOrder {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for DelayedOrder {
    fn cmp(&self, other: &Self) -> Ordering {
        self.release_ts_ns
            .cmp(&other.release_ts_ns)
            .then_with(|| self.seq.cmp(&other.seq))
    }
}

/// Non-blocking per-shard min-heap for simulated network/exchange round-trip latency.
#[derive(Default)]
pub struct LatencyQueue {
    heap: BinaryHeap<Reverse<DelayedOrder>>,
    next_seq: u64,
}

impl LatencyQueue {
    pub fn push(
        &mut self,
        release_ts_ns: i64,
        order: Order,
        reply: oneshot::Sender<ExecutionOutcome>,
    ) {
        let seq = self.next_seq;
        self.next_seq = self.next_seq.wrapping_add(1);
        self.heap.push(Reverse(DelayedOrder {
            release_ts_ns,
            seq,
            order,
            reply,
        }));
    }

    pub fn is_empty(&self) -> bool {
        self.heap.is_empty()
    }

    pub fn len(&self) -> usize {
        self.heap.len()
    }

    pub fn pop_ready(&mut self, now_ns: i64) -> Vec<(Order, oneshot::Sender<ExecutionOutcome>)> {
        let mut ready = Vec::new();
        while let Some(Reverse(top)) = self.heap.peek() {
            if top.release_ts_ns <= now_ns {
                if let Some(Reverse(item)) = self.heap.pop() {
                    ready.push((item.order, item.reply));
                }
            } else {
                break;
            }
        }
        ready
    }
}

/// Deterministic jitter seeded from `order_id` so replay sessions are reproducible.
pub fn compute_deterministic_delay_ms(order_id: uuid::Uuid, min_ms: u64, max_ms: u64) -> u64 {
    if max_ms <= min_ms {
        return min_ms;
    }
    let span = max_ms - min_ms + 1;
    let hash = (order_id.as_u128() as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    min_ms + (hash % span)
}
