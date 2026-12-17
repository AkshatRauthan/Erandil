use crate::india::AngelOneConfig;
use crate::{FeedError, MarketFeed};
use async_trait::async_trait;
use chrono::{DateTime, Duration as ChronoDuration, FixedOffset, Utc};
use dashmap::DashMap;
use erandil_domain::{Candle, MarketTick, SymbolId, SymbolInterner};
use futures_util::{SinkExt, StreamExt};
use hmac::{Hmac, Mac};
use rust_decimal::Decimal;
use rust_decimal::prelude::FromPrimitive;
use rust_decimal_macros::dec;
use serde::Deserialize;
use sha1::Sha1;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::{RwLock, broadcast};
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;
use tracing::{info, warn};

type HmacSha1 = Hmac<Sha1>;

#[derive(Debug, Clone)]
pub struct AngelOneSession {
    pub jwt_token: String,
    pub feed_token: String,
    pub client_id: String,
    pub api_key: String,
}

#[derive(Debug, Clone)]
pub struct AngelTokenMeta {
    pub exchange_type: u8, // 1=NSE, 2=NFO, 3=BSE
    pub exch_seg: String,  // "NSE" | "NFO" | "BSE"
    pub token: String,
}

static ANGEL_SESSION: OnceLock<RwLock<Option<AngelOneSession>>> = OnceLock::new();
static SCRIP_MAP: OnceLock<DashMap<String, AngelTokenMeta>> = OnceLock::new();

fn session_lock() -> &'static RwLock<Option<AngelOneSession>> {
    ANGEL_SESSION.get_or_init(|| RwLock::new(None))
}

fn scrip_map() -> &'static DashMap<String, AngelTokenMeta> {
    SCRIP_MAP.get_or_init(|| {
        let m = DashMap::new();
        // Fast-path seed for core Indian symbols
        for (key, ex_type, seg, tok) in [
            ("NSE:NIFTY50", 1u8, "NSE", "99926000"),
            ("NSE:BANKNIFTY", 1u8, "NSE", "99926009"),
            ("NSE:FINNIFTY", 1u8, "NSE", "99926037"),
            ("BSE:SENSEX", 3u8, "BSE", "99919000"),
            ("NSE:RELIANCE", 1u8, "NSE", "2885"),
            ("NSE:TCS", 1u8, "NSE", "11536"),
            ("NSE:HDFCBANK", 1u8, "NSE", "1333"),
            ("NSE:INFY", 1u8, "NSE", "1594"),
            ("NSE:ICICIBANK", 1u8, "NSE", "4963"),
            ("NSE:SBIN", 1u8, "NSE", "3045"),
        ] {
            m.insert(
                key.to_string(),
                AngelTokenMeta {
                    exchange_type: ex_type,
                    exch_seg: seg.to_string(),
                    token: tok.to_string(),
                },
            );
        }
        m
    })
}

/// Decode Base32 (RFC 4648) and compute 6-digit RFC 6238 TOTP code.
pub fn generate_totp(secret_base32: &str) -> Result<String, FeedError> {
    let key = decode_base32(secret_base32)?;
    let epoch = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| FeedError::Parse(e.to_string()))?
        .as_secs();
    let counter = epoch / 30;

    let mut mac =
        HmacSha1::new_from_slice(&key).map_err(|e| FeedError::Parse(e.to_string()))?;
    mac.update(&counter.to_be_bytes());
    let hash = mac.finalize().into_bytes();

    let offset = (hash[19] & 0x0f) as usize;
    let bin = ((u32::from(hash[offset]) & 0x7f) << 24)
        | (u32::from(hash[offset + 1]) << 16)
        | (u32::from(hash[offset + 2]) << 8)
        | u32::from(hash[offset + 3]);
    Ok(format!("{:06}", bin % 1_000_000))
}

fn decode_base32(input: &str) -> Result<Vec<u8>, FeedError> {
    let mut bits: u32 = 0;
    let mut bit_count: u8 = 0;
    let mut out = Vec::new();
    for ch in input.chars() {
        if ch.is_whitespace() || ch == '=' || ch == '-' {
            continue;
        }
        let val = match ch.to_ascii_uppercase() {
            'A'..='Z' => (ch.to_ascii_uppercase() as u8) - b'A',
            '2'..='7' => (ch.to_ascii_uppercase() as u8) - b'2' + 26,
            _ => return Err(FeedError::Parse(format!("invalid base32 char: {ch}"))),
        };
        bits = (bits << 5) | u32::from(val);
        bit_count += 5;
        if bit_count >= 8 {
            bit_count -= 8;
            out.push(((bits >> bit_count) & 0xff) as u8);
        }
    }
    Ok(out)
}

#[derive(Deserialize)]
struct AngelLoginResp {
    status: bool,
    message: Option<String>,
    data: Option<AngelLoginData>,
}

#[derive(Deserialize)]
struct AngelLoginData {
    #[serde(rename = "jwtToken")]
    jwt_token: String,
    #[serde(rename = "feedToken")]
    feed_token: String,
}

fn smartapi_headers(req: reqwest::RequestBuilder, api_key: &str) -> reqwest::RequestBuilder {
    req.header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .header("X-UserType", "USER")
        .header("X-SourceID", "WEB")
        .header("X-ClientLocalIP", "127.0.0.1")
        .header("X-ClientPublicIP", "117.201.11.186")
        .header("X-MACAddress", "00:00:00:00:00:00")
        .header("X-PrivateKey", api_key)
}

pub async fn get_or_login_session(cfg: &AngelOneConfig) -> Result<AngelOneSession, FeedError> {
    if let Some(existing) = session_lock().read().await.clone() {
        return Ok(existing);
    }
    let session = angelone_login(cfg).await?;
    *session_lock().write().await = Some(session.clone());
    Ok(session)
}

pub async fn angelone_login(cfg: &AngelOneConfig) -> Result<AngelOneSession, FeedError> {
    let totp = generate_totp(&cfg.totp_secret)?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|e| FeedError::Http(e.to_string()))?;

    let req = smartapi_headers(
        client.post(
            "https://apiconnect.angelone.in/rest/auth/angelbroking/user/v1/loginByPassword",
        ),
        &cfg.api_key,
    )
    .json(&serde_json::json!({
        "clientcode": cfg.client_id,
        "password": cfg.pin,
        "totp": totp,
    }));

    let resp = req
        .send()
        .await
        .map_err(|e| FeedError::Http(e.to_string()))?;
    let parsed: AngelLoginResp = resp
        .json()
        .await
        .map_err(|e| FeedError::Parse(e.to_string()))?;

    if !parsed.status {
        return Err(FeedError::Http(
            parsed.message.unwrap_or_else(|| "Angel One login rejected".to_string()),
        ));
    }
    let data = parsed
        .data
        .ok_or_else(|| FeedError::Parse("missing Angel One login data".to_string()))?;

    info!(client_id = %cfg.client_id, "authenticated with Angel One SmartAPI");
    Ok(AngelOneSession {
        jwt_token: data.jwt_token,
        feed_token: data.feed_token,
        client_id: cfg.client_id.clone(),
        api_key: cfg.api_key.clone(),
    })
}

#[derive(Deserialize)]
struct ScripEntry {
    token: String,
    symbol: String,
    name: String,
    exch_seg: String,
    #[serde(default)]
    instrumenttype: String,
}

/// Sync Angel One OpenAPIScripMaster into memory for NSE/NFO/BSE token resolution.
pub async fn sync_angelone_scrip_master() -> Result<usize, FeedError> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|e| FeedError::Http(e.to_string()))?;

    let resp = client
        .get("https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json")
        .send()
        .await
        .map_err(|e| FeedError::Http(e.to_string()))?;

    let entries: Vec<ScripEntry> = resp
        .json()
        .await
        .map_err(|e| FeedError::Parse(e.to_string()))?;

    let map = scrip_map();
    let mut count = 0usize;
    let mut best_nifty_fut: Option<(String, String)> = None;

    for e in entries {
        let ex_type = match e.exch_seg.as_str() {
            "NSE" => 1,
            "NFO" => 2,
            "BSE" => 3,
            _ => continue,
        };
        let clean_sym = e
            .symbol
            .strip_suffix("-EQ")
            .unwrap_or(&e.symbol)
            .to_uppercase();
        let key = format!("{}:{clean_sym}", e.exch_seg);
        map.entry(key).or_insert(AngelTokenMeta {
            exchange_type: ex_type,
            exch_seg: e.exch_seg.clone(),
            token: e.token.clone(),
        });
        if e.exch_seg == "NSE" && !e.name.is_empty() {
            let alias = format!("NSE:{}", e.name.to_uppercase());
            map.entry(alias).or_insert(AngelTokenMeta {
                exchange_type: ex_type,
                exch_seg: e.exch_seg.clone(),
                token: e.token.clone(),
            });
        }
        // Alias Erandil's NFO:NIFTY_FUT and NFO:NIFTY26DEC<strike><CE|PE> to Angel One's active Dec 2026 NFO tokens
        if e.exch_seg == "NFO" && e.name.eq_ignore_ascii_case("NIFTY") {
            let sym_up = e.symbol.to_uppercase();
            if e.instrumenttype == "FUTIDX" && sym_up.contains("DEC26FUT") {
                best_nifty_fut = Some((sym_up.clone(), e.token.clone()));
            } else if e.instrumenttype == "OPTIDX"
                && sym_up.starts_with("NIFTY29DEC26")
                && let Some(rest) = sym_up.strip_prefix("NIFTY29DEC26")
            {
                let alias = format!("NFO:NIFTY26DEC{rest}");
                map.insert(
                    alias,
                    AngelTokenMeta {
                        exchange_type: 2,
                        exch_seg: "NFO".to_string(),
                        token: e.token.clone(),
                    },
                );
            }
        }
        count += 1;
    }

    if let Some((_sym, tok)) = best_nifty_fut {
        map.insert(
            "NFO:NIFTY_FUT".to_string(),
            AngelTokenMeta {
                exchange_type: 2,
                exch_seg: "NFO".to_string(),
                token: tok,
            },
        );
    }

    info!(count, "synced Angel One SmartAPI ScripMaster tokens");
    Ok(count)
}

#[derive(Deserialize)]
struct AngelCandleResp {
    status: bool,
    message: Option<String>,
    data: Option<Vec<Vec<serde_json::Value>>>,
}

/// Fetch historical OHLCV candles from Angel One SmartAPI for any NSE/NFO/BSE symbol.
pub async fn fetch_angelone_candles(
    cfg: &AngelOneConfig,
    instrument_key: &str,
    symbol_id: SymbolId,
    interval: &str,
    days_back: i64,
) -> Result<Vec<Candle>, FeedError> {
    fetch_angelone_candles_before(cfg, instrument_key, symbol_id, interval, days_back, None).await
}

/// Fetch historical OHLCV candles from Angel One SmartAPI ending before `before` (for left-scroll pagination).
pub async fn fetch_angelone_candles_before(
    cfg: &AngelOneConfig,
    instrument_key: &str,
    symbol_id: SymbolId,
    interval: &str,
    days_back: i64,
    before: Option<DateTime<Utc>>,
) -> Result<Vec<Candle>, FeedError> {
    let meta = scrip_map()
        .get(instrument_key)
        .map(|r| r.clone())
        .ok_or_else(|| FeedError::Parse(format!("no Angel One token for {instrument_key}")))?;

    let session = get_or_login_session(cfg).await?;
    let angel_interval = match interval {
        "1m" => "ONE_MINUTE",
        "5m" => "FIVE_MINUTE",
        "15m" => "FIFTEEN_MINUTE",
        "1h" => "ONE_HOUR",
        "1d" => "ONE_DAY",
        _ => "ONE_MINUTE",
    };

    let ist = FixedOffset::east_opt(5 * 3600 + 30 * 60).unwrap();
    let to_dt = before
        .unwrap_or_else(Utc::now)
        .with_timezone(&ist);
    let from_dt = to_dt - ChronoDuration::days(days_back.max(1));

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|e| FeedError::Http(e.to_string()))?;

    let req = smartapi_headers(
        client.post(
            "https://apiconnect.angelone.in/rest/secure/angelbroking/historical/v1/getCandleData",
        ),
        &session.api_key,
    )
    .bearer_auth(&session.jwt_token)
    .json(&serde_json::json!({
        "exchange": meta.exch_seg,
        "symboltoken": meta.token,
        "interval": angel_interval,
        "fromdate": from_dt.format("%Y-%m-%d %H:%M").to_string(),
        "todate": to_dt.format("%Y-%m-%d %H:%M").to_string(),
    }));

    let resp = req
        .send()
        .await
        .map_err(|e| FeedError::Http(e.to_string()))?;
    let parsed: AngelCandleResp = resp
        .json()
        .await
        .map_err(|e| FeedError::Parse(e.to_string()))?;

    if !parsed.status {
        return Err(FeedError::Http(
            parsed.message.unwrap_or_else(|| "Angel One candle fetch failed".to_string()),
        ));
    }

    let mut out = Vec::new();
    for row in parsed.data.unwrap_or_default() {
        if row.len() < 6 {
            continue;
        }
        let Some(ts_str) = row[0].as_str() else {
            continue;
        };
        let Ok(dt) = DateTime::parse_from_rfc3339(ts_str) else {
            continue;
        };
        let to_dec = |v: &serde_json::Value| -> Decimal {
            v.as_f64()
                .and_then(Decimal::from_f64)
                .unwrap_or(Decimal::ZERO)
                .round_dp(4)
        };
        out.push(Candle {
            symbol_id,
            time: dt.with_timezone(&Utc),
            open: to_dec(&row[1]),
            high: to_dec(&row[2]),
            low: to_dec(&row[3]),
            close: to_dec(&row[4]),
            volume: to_dec(&row[5]),
            open_interest: None,
        });
    }
    Ok(out)
}

/// Real-time Angel One SmartAPI WebSocket v2.0 binary market data feed.
pub struct AngelOneFeed {
    config: AngelOneConfig,
    interner: Arc<SymbolInterner>,
    keys: Vec<String>,
}

impl AngelOneFeed {
    pub fn new(config: AngelOneConfig, interner: Arc<SymbolInterner>, keys: Vec<String>) -> Self {
        Self {
            config,
            interner,
            keys,
        }
    }
}

#[async_trait]
impl MarketFeed for AngelOneFeed {
    fn name(&self) -> &'static str {
        "angelone-smartapi-ws"
    }

    async fn run(&self, tx: broadcast::Sender<MarketTick>) -> Result<(), FeedError> {
        let mut backoff_secs = 2u64;
        loop {
            match get_or_login_session(&self.config).await {
                Ok(session) => {
                    let mut req = "wss://smartapisocket.angelone.in/smart-stream"
                        .into_client_request()
                        .map_err(|e| FeedError::WebSocket(e.to_string()))?;
                    let h = req.headers_mut();
                    h.insert(
                        "Authorization",
                        HeaderValue::from_str(&session.jwt_token)
                            .map_err(|e| FeedError::WebSocket(e.to_string()))?,
                    );
                    h.insert(
                        "x-api-key",
                        HeaderValue::from_str(&session.api_key)
                            .map_err(|e| FeedError::WebSocket(e.to_string()))?,
                    );
                    h.insert(
                        "x-client-code",
                        HeaderValue::from_str(&session.client_id)
                            .map_err(|e| FeedError::WebSocket(e.to_string()))?,
                    );
                    h.insert(
                        "x-feed-token",
                        HeaderValue::from_str(&session.feed_token)
                            .map_err(|e| FeedError::WebSocket(e.to_string()))?,
                    );

                    match connect_async(req).await {
                        Ok((ws_stream, _)) => {
                            info!(feed = self.name(), "connected to Angel One SmartAPI WS v2.0");
                            backoff_secs = 2;
                            let (mut write, mut read) = ws_stream.split();

                            let mut token_to_sid: std::collections::HashMap<String, SymbolId> =
                                std::collections::HashMap::new();
                            let mut nse_tokens = Vec::new();
                            let mut nfo_tokens = Vec::new();
                            let mut bse_tokens = Vec::new();

                            for key in &self.keys {
                                if let Some(meta) = scrip_map().get(key) {
                                    let sid = self.interner.intern(key);
                                    token_to_sid.insert(meta.token.clone(), sid);
                                    match meta.exchange_type {
                                        1 => nse_tokens.push(meta.token.clone()),
                                        2 => nfo_tokens.push(meta.token.clone()),
                                        3 => bse_tokens.push(meta.token.clone()),
                                        _ => {}
                                    }
                                }
                            }

                            let mut exchange_list = Vec::new();
                            if !nse_tokens.is_empty() {
                                exchange_list.push(serde_json::json!({
                                    "exchangeType": 1,
                                    "tokens": nse_tokens
                                }));
                            }
                            if !nfo_tokens.is_empty() {
                                exchange_list.push(serde_json::json!({
                                    "exchangeType": 2,
                                    "tokens": nfo_tokens
                                }));
                            }
                            if !bse_tokens.is_empty() {
                                exchange_list.push(serde_json::json!({
                                    "exchangeType": 3,
                                    "tokens": bse_tokens
                                }));
                            }

                            if !exchange_list.is_empty() {
                                let sub = serde_json::json!({
                                    "correlationID": "erandil_sub",
                                    "action": 1,
                                    "params": {
                                        "mode": 2,
                                        "exchangeList": exchange_list
                                    }
                                });
                                let _ = write.send(Message::Text(sub.to_string().into())).await;
                            }

                            let mut ping_iv = tokio::time::interval(Duration::from_secs(25));
                            ping_iv.tick().await;

                            loop {
                                tokio::select! {
                                    _ = ping_iv.tick() => {
                                        if write.send(Message::Text("ping".into())).await.is_err() {
                                            break;
                                        }
                                    }
                                    msg = read.next() => {
                                        match msg {
                                            Some(Ok(Message::Binary(bin))) => {
                                                if let Some(tick) = parse_smartapi_binary(&bin, &token_to_sid) {
                                                    metrics::counter!("erandil_ticks_ingested_total", "exchange" => "NSE")
                                                        .increment(1);
                                                    let _ = tx.send(tick);
                                                }
                                            }
                                            Some(Ok(Message::Close(_))) | None => break,
                                            Some(Err(e)) => {
                                                warn!(feed = self.name(), error = %e, "SmartAPI WS read error");
                                                break;
                                            }
                                            _ => {}
                                        }
                                    }
                                }
                            }
                        }
                        Err(e) => {
                            warn!(feed = self.name(), error = %e, "failed to connect to SmartAPI WS");
                        }
                    }
                }
                Err(e) => {
                    warn!(feed = self.name(), error = %e, "Angel One SmartAPI login failed");
                    *session_lock().write().await = None;
                }
            }
            tokio::time::sleep(Duration::from_secs(backoff_secs)).await;
            backoff_secs = (backoff_secs * 2).min(60);
        }
    }
}

fn parse_smartapi_binary(
    buf: &[u8],
    token_to_sid: &std::collections::HashMap<String, SymbolId>,
) -> Option<MarketTick> {
    if buf.len() < 51 {
        return None;
    }
    let token_raw = &buf[2..27];
    let nul_pos = token_raw.iter().position(|&b| b == 0).unwrap_or(token_raw.len());
    let token = std::str::from_utf8(&token_raw[..nul_pos]).ok()?.trim();
    let symbol_id = *token_to_sid.get(token)?;

    let ltp_paise = i64::from_le_bytes(buf[43..51].try_into().ok()?);
    if ltp_paise <= 0 {
        return None;
    }
    let ltp = Decimal::new(ltp_paise, 2);
    let last_qty = if buf.len() >= 59 {
        let q = i64::from_le_bytes(buf[51..59].try_into().ok()?);
        Decimal::from(q.max(0))
    } else {
        dec!(1)
    };
    let volume_24h = if buf.len() >= 83 {
        let v = i64::from_le_bytes(buf[75..83].try_into().ok()?);
        Some(Decimal::from(v.max(0)))
    } else {
        None
    };

    let now = Utc::now();
    Some(MarketTick {
        symbol_id,
        ltp,
        bid: ltp,
        ask: ltp,
        bid_qty: dec!(100),
        ask_qty: dec!(100),
        last_qty,
        volume_24h,
        open_interest: None,
        timestamp: now,
        ingest_ts_ns: now.timestamp_nanos_opt().unwrap_or(0),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_6_digit_totp_from_base32_secret() {
        let code = generate_totp("JBSWY3DPEHPK3PXP").expect("totp");
        assert_eq!(code.len(), 6);
        assert!(code.chars().all(|c| c.is_ascii_digit()));
    }
}
