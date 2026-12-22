#[cfg(test)]
use dashmap::DashMap;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CachedIdempotentResponse {
    pub status: u16,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IdempotencyLookup {
    Proceed,
    InFlight,
    Replay(CachedIdempotentResponse),
}

pub fn validate_idempotency_key(raw: &str) -> bool {
    let trimmed = raw.trim();
    !trimmed.is_empty() && trimmed.len() <= 64 && trimmed.is_ascii()
}

/// Redis-backed idempotency (`SET key "IN_FLIGHT" NX EX 86400`).
pub async fn begin_idempotency_redis(
    conn: &mut redis::aio::ConnectionManager,
    user_id: Uuid,
    key: &str,
) -> IdempotencyLookup {
    let rkey = format!("idem:{user_id}:{key}");
    let acquired: Result<Option<String>, _> = redis::cmd("SET")
        .arg(&rkey)
        .arg("IN_FLIGHT")
        .arg("NX")
        .arg("EX")
        .arg(86_400)
        .query_async(conn)
        .await;

    match acquired {
        Ok(Some(_)) => IdempotencyLookup::Proceed,
        Ok(None) => {
            let existing: Result<Option<String>, _> = redis::cmd("GET")
                .arg(&rkey)
                .query_async(conn)
                .await;
            match existing {
                Ok(Some(val)) if val == "IN_FLIGHT" => IdempotencyLookup::InFlight,
                Ok(Some(val)) => serde_json::from_str::<CachedIdempotentResponse>(&val)
                    .map(IdempotencyLookup::Replay)
                    .unwrap_or(IdempotencyLookup::InFlight),
                _ => IdempotencyLookup::InFlight,
            }
        }
        Err(_) => IdempotencyLookup::Proceed,
    }
}

pub async fn finish_idempotency_redis(
    conn: &mut redis::aio::ConnectionManager,
    user_id: Uuid,
    key: &str,
    resp: &CachedIdempotentResponse,
) {
    let rkey = format!("idem:{user_id}:{key}");
    if let Ok(payload) = serde_json::to_string(resp) {
        let _: Result<(), _> = redis::cmd("SET")
            .arg(&rkey)
            .arg(payload)
            .arg("EX")
            .arg(86_400)
            .query_async(conn)
            .await;
    }
}

/// In-memory idempotency store for unit testing without live Redis.
#[cfg(test)]
#[derive(Default)]
pub struct LocalIdempotencyStore {
    entries: DashMap<String, Option<CachedIdempotentResponse>>,
}

#[cfg(test)]
impl LocalIdempotencyStore {
    pub fn begin(&self, user_id: Uuid, key: &str) -> IdempotencyLookup {
        let rkey = format!("{user_id}:{key}");
        use dashmap::mapref::entry::Entry;
        match self.entries.entry(rkey) {
            Entry::Vacant(v) => {
                v.insert(None);
                IdempotencyLookup::Proceed
            }
            Entry::Occupied(o) => match o.get() {
                None => IdempotencyLookup::InFlight,
                Some(cached) => IdempotencyLookup::Replay(cached.clone()),
            },
        }
    }

    pub fn finish(&self, user_id: Uuid, key: &str, resp: CachedIdempotentResponse) {
        self.entries.insert(format!("{user_id}:{key}"), Some(resp));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_idempotency_prevents_duplicate_order() {
        let store = LocalIdempotencyStore::default();
        let uid = Uuid::new_v4();
        let key = "0193a8b2-1234-7000-8000-000000000001";

        assert_eq!(store.begin(uid, key), IdempotencyLookup::Proceed);
        // Concurrent retry while first is still in flight -> 409 InFlight
        assert_eq!(store.begin(uid, key), IdempotencyLookup::InFlight);

        let cached = CachedIdempotentResponse {
            status: 201,
            body: r#"{"order_id":"ord-1","status":"OPEN"}"#.to_string(),
        };
        store.finish(uid, key, cached.clone());

        // Subsequent retry -> Replay cached response
        assert_eq!(store.begin(uid, key), IdempotencyLookup::Replay(cached));
    }
}
