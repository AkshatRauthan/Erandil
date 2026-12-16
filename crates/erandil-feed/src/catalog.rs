use crate::FeedError;
use crate::us::AlpacaConfig;
use erandil_domain::{AssetClass, Exchange};
use rust_decimal::Decimal;
use serde::Deserialize;
use std::str::FromStr;
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct CatalogInstrument {
    pub instrument_key: String,
    pub exchange: Exchange,
    pub symbol: String,
    pub asset_class: AssetClass,
    pub lot_size: Decimal,
    pub tick_size: Decimal,
}

#[derive(Debug, Deserialize)]
struct BinanceFilter {
    #[serde(rename = "filterType")]
    filter_type: String,
    #[serde(rename = "tickSize")]
    tick_size: Option<String>,
    #[serde(rename = "stepSize")]
    step_size: Option<String>,
}

#[derive(Debug, Deserialize)]
struct BinanceSymbolInfo {
    symbol: String,
    status: String,
    #[serde(rename = "quoteAsset")]
    quote_asset: String,
    filters: Vec<BinanceFilter>,
}

#[derive(Debug, Deserialize)]
struct BinanceExchangeInfo {
    symbols: Vec<BinanceSymbolInfo>,
}

/// Fetch all active USDT Spot pairs from Binance exchangeInfo (zero key).
pub async fn fetch_binance_spot_catalog() -> Result<Vec<CatalogInstrument>, FeedError> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| FeedError::Http(e.to_string()))?;

    let urls = [
        "https://api.binance.com/api/v3/exchangeInfo",
        "https://data-api.binance.vision/api/v3/exchangeInfo",
    ];

    let mut last_err = String::new();
    for url in urls {
        match client.get(url).send().await {
            Ok(resp) if resp.status().is_success() => {
                let info: BinanceExchangeInfo = resp
                    .json()
                    .await
                    .map_err(|e| FeedError::Parse(e.to_string()))?;

                let mut out = Vec::new();
                for s in info.symbols {
                    if s.status != "TRADING" || s.quote_asset != "USDT" {
                        continue;
                    }
                    let mut tick_size = Decimal::new(1, 2);
                    let mut lot_size = Decimal::new(1, 5);
                    for f in s.filters {
                        if f.filter_type == "PRICE_FILTER" {
                            if let Some(ts) = f.tick_size.and_then(|v| Decimal::from_str(&v).ok()) {
                                if ts > Decimal::ZERO {
                                    tick_size = ts.normalize();
                                }
                            }
                        } else if f.filter_type == "LOT_SIZE" {
                            if let Some(ss) = f.step_size.and_then(|v| Decimal::from_str(&v).ok()) {
                                if ss > Decimal::ZERO {
                                    lot_size = ss.normalize();
                                }
                            }
                        }
                    }
                    out.push(CatalogInstrument {
                        instrument_key: format!("BINANCE:{}", s.symbol.to_uppercase()),
                        exchange: Exchange::Binance,
                        symbol: s.symbol.to_uppercase(),
                        asset_class: AssetClass::Crypto,
                        lot_size,
                        tick_size,
                    });
                }
                return Ok(out);
            }
            Ok(resp) => last_err = format!("HTTP {}", resp.status()),
            Err(e) => last_err = e.to_string(),
        }
    }

    Err(FeedError::Http(last_err))
}

#[derive(Debug, Deserialize)]
struct AlpacaAsset {
    symbol: String,
    #[serde(default)]
    exchange: Option<String>,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    tradable: bool,
}

/// Fetch all active tradable US Equities from Alpaca `/v2/assets`.
pub async fn fetch_alpaca_us_catalog(
    config: &AlpacaConfig,
) -> Result<Vec<CatalogInstrument>, FeedError> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| FeedError::Http(e.to_string()))?;

    let resp = client
        .get("https://paper-api.alpaca.markets/v2/assets?status=active&asset_class=us_equity")
        .header("APCA-API-KEY-ID", &config.api_key)
        .header("APCA-API-SECRET-KEY", &config.api_secret)
        .send()
        .await
        .map_err(|e| FeedError::Http(e.to_string()))?;

    if !resp.status().is_success() {
        return Err(FeedError::Http(format!("Alpaca assets HTTP {}", resp.status())));
    }

    let assets: Vec<AlpacaAsset> = resp
        .json()
        .await
        .map_err(|e| FeedError::Parse(e.to_string()))?;

    let mut out = Vec::new();
    for a in assets {
        if !a.tradable
            || a.status.as_deref() != Some("active")
            || a.symbol.contains('/')
            || a.exchange.as_deref() == Some("OTC")
        {
            continue;
        }
        let exch = match a.exchange.as_deref() {
            Some("NYSE" | "ARCA" | "AMEX") => Exchange::Nyse,
            _ => Exchange::Nasdaq,
        };
        let sym = a.symbol.to_uppercase();
        out.push(CatalogInstrument {
            instrument_key: format!("{exch}:{sym}"),
            exchange: exch,
            symbol: sym,
            asset_class: AssetClass::Equity,
            lot_size: Decimal::ONE,
            tick_size: Decimal::new(1, 2),
        });
    }
    Ok(out)
}
