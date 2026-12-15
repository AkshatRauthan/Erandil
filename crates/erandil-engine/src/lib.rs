use dashmap::DashMap;
use erandil_domain::{MarketTick, SymbolId};

/// In-memory L1 quote cache + sharded matching engine coordinator.
pub struct MatchingEngine {
    quotes: DashMap<SymbolId, MarketTick>,
}

impl Default for MatchingEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl MatchingEngine {
    pub fn new() -> Self {
        Self {
            quotes: DashMap::new(),
        }
    }

    pub fn on_tick(&self, tick: MarketTick) {
        self.quotes.insert(tick.symbol_id, tick);
    }

    pub fn latest_quote(&self, symbol_id: SymbolId) -> Option<MarketTick> {
        self.quotes.get(&symbol_id).map(|v| v.clone())
    }

    pub fn all_quotes(&self) -> Vec<MarketTick> {
        self.quotes.iter().map(|r| r.value().clone()).collect()
    }
}
