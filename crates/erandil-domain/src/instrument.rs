use chrono::NaiveDate;
use dashmap::DashMap;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use std::fmt;
use std::sync::atomic::{AtomicU32, Ordering};

/// Compact Copy integer ID used across the hot path (zero String allocations).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub struct SymbolId(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Exchange {
    Nse,
    Nfo,
    Bse,
    Nasdaq,
    Nyse,
    Binance,
}

impl fmt::Display for Exchange {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Exchange::Nse => write!(f, "NSE"),
            Exchange::Nfo => write!(f, "NFO"),
            Exchange::Bse => write!(f, "BSE"),
            Exchange::Nasdaq => write!(f, "NASDAQ"),
            Exchange::Nyse => write!(f, "NYSE"),
            Exchange::Binance => write!(f, "BINANCE"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AssetClass {
    Equity,
    Future,
    Option,
    Crypto,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum OptionType {
    Ce,
    Pe,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Instrument {
    pub symbol_id: SymbolId,
    pub instrument_key: String,
    pub exchange: Exchange,
    pub symbol: String,
    pub asset_class: AssetClass,
    pub lot_size: Decimal,
    pub tick_size: Decimal,
    pub expiry: Option<NaiveDate>,
    pub strike: Option<Decimal>,
    pub option_type: Option<OptionType>,
    #[serde(default)]
    pub circuit_lower: Option<Decimal>,
    #[serde(default)]
    pub circuit_upper: Option<Decimal>,
}

/// Thread-safe bidirectional interner mapping `NSE:RELIANCE` <-> `SymbolId(u32)`.
pub struct SymbolInterner {
    next_id: AtomicU32,
    key_to_id: DashMap<String, SymbolId>,
    id_to_key: DashMap<SymbolId, String>,
}

impl Default for SymbolInterner {
    fn default() -> Self {
        Self::new()
    }
}

impl SymbolInterner {
    pub fn new() -> Self {
        Self {
            next_id: AtomicU32::new(1),
            key_to_id: DashMap::new(),
            id_to_key: DashMap::new(),
        }
    }

    pub fn intern(&self, instrument_key: &str) -> SymbolId {
        if let Some(existing) = self.key_to_id.get(instrument_key) {
            return *existing;
        }
        let id = SymbolId(self.next_id.fetch_add(1, Ordering::Relaxed));
        self.key_to_id.insert(instrument_key.to_string(), id);
        self.id_to_key.insert(id, instrument_key.to_string());
        id
    }

    pub fn register(&self, instrument_key: &str, id: SymbolId) {
        self.key_to_id.insert(instrument_key.to_string(), id);
        self.id_to_key.insert(id, instrument_key.to_string());
        let next = id.0 + 1;
        let _ = self.next_id.fetch_max(next, Ordering::Relaxed);
    }

    pub fn get_id(&self, instrument_key: &str) -> Option<SymbolId> {
        self.key_to_id.get(instrument_key).map(|v| *v)
    }

    pub fn resolve(&self, id: SymbolId) -> Option<String> {
        self.id_to_key.get(&id).map(|v| v.clone())
    }

    pub fn list_all(&self) -> Vec<(SymbolId, String)> {
        self.id_to_key
            .iter()
            .map(|r| (*r.key(), r.value().clone()))
            .collect()
    }
}
