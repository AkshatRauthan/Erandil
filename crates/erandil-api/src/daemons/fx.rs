use chrono::{DateTime, Datelike, NaiveDate, TimeZone, Timelike, Utc, Weekday};
use dashmap::DashMap;
use redis::AsyncCommands;
use redis::aio::ConnectionManager;
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde::Deserialize;
use sqlx::{PgPool, Row};
use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::Duration;
use tracing::{info, warn};

#[derive(Debug, Clone)]
pub struct FxSpot {
    pub rate_per_usd: f64,
    pub source: String,
    pub is_stale: bool,
    pub updated_at: DateTime<Utc>,
}

fn live_fx_cache() -> &'static DashMap<String, FxSpot> {
    static CACHE: OnceLock<DashMap<String, FxSpot>> = OnceLock::new();
    CACHE.get_or_init(|| {
        let m = DashMap::new();
        // USD is the mathematical pivot (always 1.0)
        m.insert(
            "USD".to_string(),
            FxSpot {
                rate_per_usd: 1.0,
                source: "PIVOT".to_string(),
                is_stale: false,
                updated_at: Utc::now(),
            },
        );
        m
    })
}

fn currency_names_cache() -> &'static DashMap<String, String> {
    static NAMES: OnceLock<DashMap<String, String>> = OnceLock::new();
    NAMES.get_or_init(|| {
        let m = DashMap::new();
        m.insert("USD".to_string(), "United States Dollar".to_string());
        m.insert("USDT".to_string(), "Tether USD".to_string());
        m
    })
}

pub fn fx_market_status(now: DateTime<Utc>) -> &'static str {
    let wd = now.weekday();
    let hr = now.hour();
    let is_closed = matches!(wd, Weekday::Sat)
        || (wd == Weekday::Fri && hr >= 22)
        || (wd == Weekday::Sun && hr < 22);
    if is_closed {
        "WEEKEND_CARRY"
    } else {
        "LIVE"
    }
}

pub fn is_supported_currency(code: &str) -> bool {
    let cur = code.trim().to_uppercase();
    if cur.len() < 3 || cur.len() > 4 || !cur.chars().all(|c| c.is_ascii_uppercase()) {
        return false;
    }
    cur == "USD" || live_fx_cache().contains_key(&cur)
}

pub fn list_live_currencies() -> Vec<(String, String, FxSpot)> {
    let mut out: Vec<(String, String, FxSpot)> = live_fx_cache()
        .iter()
        .map(|entry| {
            let code = entry.key().clone();
            let name = currency_names_cache()
                .get(&code)
                .map(|v| v.value().clone())
                .unwrap_or_else(|| code.clone());
            (code, name, entry.value().clone())
        })
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

pub fn get_live_rate_per_usd(currency: &str) -> FxSpot {
    let cur = currency.trim().to_uppercase();
    if cur == "USD" {
        return FxSpot {
            rate_per_usd: 1.0,
            source: "PIVOT".to_string(),
            is_stale: false,
            updated_at: Utc::now(),
        };
    }
    if let Some(entry) = live_fx_cache().get(&cur) {
        return entry.clone();
    }
    FxSpot {
        rate_per_usd: 1.0,
        source: "UNAVAILABLE".to_string(),
        is_stale: true,
        updated_at: Utc::now(),
    }
}

/// Returns `(cross_rate, is_stale)` such that `amount_from * cross_rate = amount_to`.
pub fn get_cross_rate_live(from: &str, to: &str, usdt_mode: &str) -> (f64, bool) {
    let f = from.trim().to_uppercase();
    let t = to.trim().to_uppercase();
    let norm_f = if f == "USDT" && usdt_mode.eq_ignore_ascii_case("PARITY") {
        "USD"
    } else {
        f.as_str()
    };
    let norm_t = if t == "USDT" && usdt_mode.eq_ignore_ascii_case("PARITY") {
        "USD"
    } else {
        t.as_str()
    };
    if norm_f == norm_t {
        return (1.0, false);
    }
    let sf = get_live_rate_per_usd(norm_f);
    let st = get_live_rate_per_usd(norm_t);
    let rate = if sf.rate_per_usd > 0.0 {
        st.rate_per_usd / sf.rate_per_usd
    } else {
        1.0
    };
    (rate, sf.is_stale || st.is_stale)
}

/// ASOF lookup against `fx_rates_history` for historical trade attribution (falls back to live).
pub async fn get_rate_per_usd_asof(
    pool: &PgPool,
    ts: DateTime<Utc>,
    currency: &str,
) -> (f64, bool) {
    let cur = currency.trim().to_uppercase();
    if cur == "USD" {
        return (1.0, false);
    }
    let row = sqlx::query(
        r#"
        SELECT rate_per_usd, is_stale
        FROM fx_rates_history
        WHERE currency = $1 AND ts <= $2
        ORDER BY ts DESC
        LIMIT 1
        "#,
    )
    .bind(&cur)
    .bind(ts)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();

    if let Some(r) = row {
        let val = r
            .get::<Decimal, _>("rate_per_usd")
            .to_f64()
            .unwrap_or(1.0);
        let stale: bool = r.get("is_stale");
        if val > 0.0 {
            return (val, stale);
        }
    }
    let live = get_live_rate_per_usd(&cur);
    (live.rate_per_usd, live.is_stale)
}

pub async fn get_cross_rate_asof(
    pool: &PgPool,
    ts: DateTime<Utc>,
    from: &str,
    to: &str,
    usdt_mode: &str,
) -> (f64, bool) {
    let f = from.trim().to_uppercase();
    let t = to.trim().to_uppercase();
    let norm_f = if f == "USDT" && usdt_mode.eq_ignore_ascii_case("PARITY") {
        "USD"
    } else {
        f.as_str()
    };
    let norm_t = if t == "USDT" && usdt_mode.eq_ignore_ascii_case("PARITY") {
        "USD"
    } else {
        t.as_str()
    };
    if norm_f == norm_t {
        return (1.0, false);
    }
    let (rf, sf) = get_rate_per_usd_asof(pool, ts, norm_f).await;
    let (rt, st) = get_rate_per_usd_asof(pool, ts, norm_t).await;
    let rate = if rf > 0.0 { rt / rf } else { 1.0 };
    (rate, sf || st)
}

async fn store_fx_point(
    pool: &PgPool,
    redis: &mut ConnectionManager,
    currency: &str,
    rate_per_usd: f64,
    source: &str,
    ts: DateTime<Utc>,
    is_stale: bool,
) {
    if !rate_per_usd.is_finite() || rate_per_usd <= 0.0 {
        return;
    }
    live_fx_cache().insert(
        currency.to_string(),
        FxSpot {
            rate_per_usd,
            source: source.to_string(),
            is_stale,
            updated_at: ts,
        },
    );

    let dec = Decimal::from_f64_retain(rate_per_usd).unwrap_or(Decimal::ONE);
    let _ = sqlx::query(
        r#"
        INSERT INTO fx_rates_history (ts, currency, rate_per_usd, source, is_stale)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (currency, ts) DO UPDATE
          SET rate_per_usd = EXCLUDED.rate_per_usd,
              source = EXCLUDED.source,
              is_stale = EXCLUDED.is_stale
        "#,
    )
    .bind(ts)
    .bind(currency)
    .bind(dec)
    .bind(source)
    .bind(is_stale)
    .execute(pool)
    .await;

    let rate_str = format!("{rate_per_usd:.8}");
    let _: Result<(), _> = redis.hset("fx:usd_pivot", currency, &rate_str).await;
    let _: Result<(), _> = redis.expire("fx:usd_pivot", 300).await;
    if !is_stale {
        let _: Result<(), _> = redis
            .hset("fx:usd_pivot:last_good", currency, &rate_str)
            .await;
    }
}

#[derive(Deserialize)]
struct FrankfurterLatest {
    rates: HashMap<String, f64>,
}

#[derive(Deserialize)]
struct FrankfurterSeries {
    rates: HashMap<String, HashMap<String, f64>>,
}

#[derive(Deserialize)]
struct CoinbaseTicker {
    price: String,
}

async fn seed_cache_from_db(pool: &PgPool) {
    if let Ok(rows) = sqlx::query(
        r#"
        SELECT DISTINCT ON (currency) currency, rate_per_usd, source, is_stale, ts
        FROM fx_rates_history
        ORDER BY currency, ts DESC
        "#,
    )
    .fetch_all(pool)
    .await
    {
        for r in rows {
            let cur: String = r.get("currency");
            if let Some(val) = r.get::<Decimal, _>("rate_per_usd").to_f64() {
                live_fx_cache().insert(
                    cur,
                    FxSpot {
                        rate_per_usd: val,
                        source: r.get("source"),
                        is_stale: r.get("is_stale"),
                        updated_at: r.get("ts"),
                    },
                );
            }
        }
    }
}

async fn fetch_currency_names(client: &reqwest::Client) {
    let url = "https://api.frankfurter.app/currencies";
    if let Ok(resp) = client.get(url).timeout(Duration::from_secs(8)).send().await
        && resp.status().is_success()
        && let Ok(map) = resp.json::<HashMap<String, String>>().await
    {
        for (code, name) in map {
            currency_names_cache().insert(code.to_uppercase(), name);
        }
        info!(count = currency_names_cache().len(), "loaded dynamic currency names from Frankfurter");
    }
}

async fn backfill_frankfurter(pool: &PgPool, client: &reqwest::Client) {
    let distinct_curs: i64 = sqlx::query_scalar(
        "SELECT COUNT(DISTINCT currency) FROM fx_rates_history WHERE currency <> 'USDT'",
    )
    .fetch_one(pool)
    .await
    .unwrap_or(0);
    if distinct_curs >= 20 {
        return;
    }

    let start = (Utc::now() - chrono::TimeDelta::days(365)).format("%Y-%m-%d");
    let url = format!("https://api.frankfurter.app/{start}..?from=USD");
    match client.get(&url).timeout(Duration::from_secs(15)).send().await {
        Ok(resp) if resp.status().is_success() => {
            if let Ok(body) = resp.json::<FrankfurterSeries>().await {
                let mut inserted = 0usize;
                for (date_str, map) in body.rates {
                    if let Ok(d) = NaiveDate::parse_from_str(&date_str, "%Y-%m-%d") {
                        let ts = Utc.from_utc_datetime(&d.and_hms_opt(16, 0, 0).unwrap());
                        for (cur, rate) in map {
                            let dec = Decimal::from_f64_retain(rate).unwrap_or(Decimal::ONE);
                            if sqlx::query(
                                r#"
                                INSERT INTO fx_rates_history (ts, currency, rate_per_usd, source, is_stale)
                                VALUES ($1, $2, $3, 'FRANKFURTER_EOD', FALSE)
                                ON CONFLICT (currency, ts) DO NOTHING
                                "#,
                            )
                            .bind(ts)
                            .bind(cur.to_uppercase())
                            .bind(dec)
                            .execute(pool)
                            .await
                            .is_ok()
                            {
                                inserted += 1;
                            }
                        }
                    }
                }
                info!(inserted, "backfilled full dynamic FX history from Frankfurter");
            }
        }
        Err(e) => warn!(error = %e, "Frankfurter backfill failed; will retry on live poll"),
        _ => {}
    }
}

async fn poll_frankfurter_latest(
    pool: &PgPool,
    redis: &mut ConnectionManager,
    client: &reqwest::Client,
) -> bool {
    let url = "https://api.frankfurter.app/latest?from=USD";
    match client.get(url).timeout(Duration::from_secs(8)).send().await {
        Ok(resp) if resp.status().is_success() => {
            if let Ok(body) = resp.json::<FrankfurterLatest>().await {
                let now = Utc::now();
                let is_weekend = fx_market_status(now) == "WEEKEND_CARRY";
                let count = body.rates.len();
                for (cur, rate) in body.rates {
                    store_fx_point(
                        pool,
                        redis,
                        &cur.to_uppercase(),
                        rate,
                        if is_weekend {
                            "CARRY_FORWARD"
                        } else {
                            "FRANKFURTER_LIVE"
                        },
                        now,
                        false,
                    )
                    .await;
                }
                info!(count, "polled live FX rates from Frankfurter");
                return true;
            }
        }
        Err(e) => warn!(error = %e, "Frankfurter latest FX poll failed"),
        _ => {}
    }
    false
}

async fn poll_usdt_peg(pool: &PgPool, redis: &mut ConnectionManager, client: &reqwest::Client) {
    let url = "https://api.exchange.coinbase.com/products/USDT-USD/ticker";
    if let Ok(resp) = client.get(url).timeout(Duration::from_secs(6)).send().await
        && resp.status().is_success()
        && let Ok(body) = resp.json::<CoinbaseTicker>().await
        && let Ok(usdt_usd) = body.price.parse::<f64>()
        && usdt_usd > 0.8
        && usdt_usd < 1.2
    {
        let rate_per_usd = 1.0 / usdt_usd;
        store_fx_point(
            pool,
            redis,
            "USDT",
            rate_per_usd,
            "COINBASE_PEG",
            Utc::now(),
            false,
        )
        .await;
    }
}

pub fn spawn_fx_daemon(pool: PgPool, mut redis: ConnectionManager) {
    tokio::spawn(async move {
        let client = reqwest::Client::builder()
            .user_agent("Erandil/0.1 (FX Engine)")
            .build()
            .unwrap_or_default();

        seed_cache_from_db(&pool).await;
        fetch_currency_names(&client).await;
        let _ = poll_frankfurter_latest(&pool, &mut redis, &client).await;
        poll_usdt_peg(&pool, &mut redis, &client).await;
        backfill_frankfurter(&pool, &client).await;

        let mut fiat_tick = tokio::time::interval(Duration::from_secs(120));
        let mut usdt_tick = tokio::time::interval(Duration::from_secs(30));
        fiat_tick.tick().await;
        usdt_tick.tick().await;

        loop {
            tokio::select! {
                _ = fiat_tick.tick() => {
                    if fx_market_status(Utc::now()) == "LIVE" {
                        let _ = poll_frankfurter_latest(&pool, &mut redis, &client).await;
                    }
                }
                _ = usdt_tick.tick() => {
                    poll_usdt_peg(&pool, &mut redis, &client).await;
                }
            }
        }
    });
}
