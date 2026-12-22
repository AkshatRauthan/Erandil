#[cfg(test)]
use dashmap::DashMap;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TokenBucketDecision {
    pub allowed: bool,
    pub limit: u32,
    pub remaining: u32,
    pub retry_after_secs: u64,
}

/// Atomic Redis Lua Token Bucket script.
pub const TOKEN_BUCKET_LUA: &str = r#"
local key = KEYS[1]
local rate = tonumber(ARGV[1])
local now_ms = tonumber(ARGV[2])
local cap = rate

local data = redis.call('HMGET', key, 'tokens', 'ts')
local tokens = tonumber(data[1])
local last_ts = tonumber(data[2])

if tokens == nil then
    tokens = cap
    last_ts = now_ms
else
    local elapsed = math.max(0, now_ms - last_ts) / 1000.0
    tokens = math.min(cap, tokens + elapsed * rate)
    last_ts = now_ms
end

if tokens >= 1.0 then
    tokens = tokens - 1.0
    redis.call('HMSET', key, 'tokens', tokens, 'ts', last_ts)
    redis.call('EXPIRE', key, 60)
    return {1, math.floor(tokens), 0}
else
    redis.call('HMSET', key, 'tokens', tokens, 'ts', last_ts)
    redis.call('EXPIRE', key, 60)
    local retry = math.ceil((1.0 - tokens) / math.max(rate, 1))
    return {0, 0, math.max(1, retry)}
end
"#;

/// Evaluates rate limit via Redis Lua script, falling back to permissive on transient Redis error.
pub async fn check_redis_token_bucket(
    conn: &mut redis::aio::ConnectionManager,
    api_key_id: uuid::Uuid,
    bucket_type: &str,
    rps: u32,
) -> TokenBucketDecision {
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let key = format!("ratelimit:{api_key_id}:{bucket_type}");
    let script = redis::Script::new(TOKEN_BUCKET_LUA);
    let res: Result<(i32, i64, i64), _> = script
        .key(key)
        .arg(rps.max(1))
        .arg(now_ms)
        .invoke_async(conn)
        .await;

    match res {
        Ok((allowed, remaining, retry)) => TokenBucketDecision {
            allowed: allowed == 1,
            limit: rps.max(1),
            remaining: remaining.max(0) as u32,
            retry_after_secs: retry.max(0) as u64,
        },
        Err(_) => TokenBucketDecision {
            allowed: true,
            limit: rps.max(1),
            remaining: rps.max(1).saturating_sub(1),
            retry_after_secs: 0,
        },
    }
}

/// Deterministic in-memory token bucket for unit testing & local burst protection.
#[cfg(test)]
#[derive(Default)]
pub struct LocalTokenBucket {
    buckets: DashMap<String, (f64, u64)>,
}

#[cfg(test)]
impl LocalTokenBucket {
    pub fn check(&self, key: &str, rps: u32, now_ms: u64) -> TokenBucketDecision {
        let rate = rps.max(1) as f64;
        let mut entry = self
            .buckets
            .entry(key.to_string())
            .or_insert((rate, now_ms));
        let (tokens, last_ts) = *entry;
        let elapsed_s = (now_ms.saturating_sub(last_ts)) as f64 / 1000.0;
        let replenished = (tokens + elapsed_s * rate).min(rate);

        if replenished >= 1.0 {
            let left = replenished - 1.0;
            *entry = (left, now_ms);
            TokenBucketDecision {
                allowed: true,
                limit: rps.max(1),
                remaining: left.floor() as u32,
                retry_after_secs: 0,
            }
        } else {
            *entry = (replenished, now_ms);
            let retry = ((1.0 - replenished) / rate).ceil().max(1.0) as u64;
            TokenBucketDecision {
                allowed: false,
                limit: rps.max(1),
                remaining: 0,
                retry_after_secs: retry,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_token_bucket_429_and_headers() {
        let limiter = LocalTokenBucket::default();
        let rps = 5;
        let t0 = 1_000_000u64;

        for i in 0..rps {
            let d = limiter.check("key-1:order", rps, t0 + i as u64 * 10);
            assert!(d.allowed, "request {i} within burst should be allowed");
            assert_eq!(d.limit, 5);
        }

        // Request N+1 in < 100ms -> 429 Too Many Requests with Retry-After >= 1 & Remaining = 0
        let over = limiter.check("key-1:order", rps, t0 + 60);
        assert!(!over.allowed);
        assert_eq!(over.remaining, 0);
        assert!(over.retry_after_secs >= 1);
    }
}
