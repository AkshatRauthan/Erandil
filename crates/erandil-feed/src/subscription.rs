use dashmap::DashMap;
use erandil_domain::SymbolId;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SubscriptionDelta {
    Subscribe(SymbolId),
    Unsubscribe(SymbolId),
    NoChange,
}

/// Reference-counted subscription manager to stay within free broker/US symbol caps
/// (30 US symbols, ~5,000 India LTPC instruments).
pub struct DynamicSubscriptionManager {
    refs: DashMap<SymbolId, usize>,
    max_symbols: usize,
}

impl DynamicSubscriptionManager {
    pub fn new(max_symbols: usize) -> Self {
        Self {
            refs: DashMap::new(),
            max_symbols,
        }
    }

    pub fn acquire(&self, symbol_id: SymbolId) -> Option<SubscriptionDelta> {
        if let Some(mut entry) = self.refs.get_mut(&symbol_id) {
            *entry += 1;
            return Some(SubscriptionDelta::NoChange);
        }
        if self.refs.len() >= self.max_symbols {
            return None;
        }
        self.refs.insert(symbol_id, 1);
        Some(SubscriptionDelta::Subscribe(symbol_id))
    }

    pub fn release(&self, symbol_id: SymbolId) -> SubscriptionDelta {
        if let Some(mut entry) = self.refs.get_mut(&symbol_id) {
            if *entry > 1 {
                *entry -= 1;
                return SubscriptionDelta::NoChange;
            }
        }
        if self.refs.remove(&symbol_id).is_some() {
            return SubscriptionDelta::Unsubscribe(symbol_id);
        }
        SubscriptionDelta::NoChange
    }

    pub fn active_count(&self) -> usize {
        self.refs.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_cap_and_refcounting() {
        let mgr = DynamicSubscriptionManager::new(2);
        assert_eq!(mgr.acquire(SymbolId(1)), Some(SubscriptionDelta::Subscribe(SymbolId(1))));
        assert_eq!(mgr.acquire(SymbolId(1)), Some(SubscriptionDelta::NoChange));
        assert_eq!(mgr.acquire(SymbolId(2)), Some(SubscriptionDelta::Subscribe(SymbolId(2))));
        // Cap reached for new symbol
        assert_eq!(mgr.acquire(SymbolId(3)), None);
        // Release symbol 1 twice -> unsubscribes on second release
        assert_eq!(mgr.release(SymbolId(1)), SubscriptionDelta::NoChange);
        assert_eq!(mgr.release(SymbolId(1)), SubscriptionDelta::Unsubscribe(SymbolId(1)));
        // Now symbol 3 can acquire slot
        assert_eq!(mgr.acquire(SymbolId(3)), Some(SubscriptionDelta::Subscribe(SymbolId(3))));
    }
}
