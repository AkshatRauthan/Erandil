use crate::state::AppState;
use axum::{
    extract::{
        Query, State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
};
use erandil_domain::{MarketTick, Order, SymbolId};
use erandil_engine::EngineEvent;
use erandil_storage::{list_accounts_for_user, verify_jwt};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use tokio::sync::broadcast;
use uuid::Uuid;

#[derive(Deserialize)]
pub struct WsQuery {
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub token: Option<String>,
}

#[derive(Deserialize)]
struct WsClientCmd {
    op: String,
    #[serde(default)]
    symbols: Vec<String>,
}

#[derive(Serialize)]
struct WsTickBatch<'a> {
    #[serde(rename = "type")]
    msg_type: &'static str,
    data: Vec<&'a MarketTick>,
}

#[derive(Serialize)]
struct WsOrderUpdate<'a> {
    #[serde(rename = "type")]
    msg_type: &'static str,
    order: &'a Order,
}

pub async fn ws_stream(
    ws: WebSocketUpgrade,
    Query(q): Query<WsQuery>,
    headers: HeaderMap,
    State(state): State<AppState>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let bearer = headers
        .get("Authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .map(|s| s.to_string())
        .or(q.token);

    let allowed_accounts: Option<HashSet<Uuid>> = match bearer {
        Some(tok) => {
            let claims = verify_jwt(&tok, &state.config.jwt_secret)
                .map_err(|e| (StatusCode::UNAUTHORIZED, e.to_string()))?;
            let accs = list_accounts_for_user(&state.pool, claims.sub)
                .await
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            Some(accs.into_iter().map(|a| a.id).collect())
        }
        None => {
            if state.config.require_auth {
                return Err((StatusCode::UNAUTHORIZED, "missing WebSocket token".to_string()));
            }
            None
        }
    };

    let is_replay = q.mode.as_deref() == Some("replay");
    Ok(ws.on_upgrade(move |socket| handle_ws_client(socket, state, is_replay, allowed_accounts)))
}

/// Edge-conflated (50ms latest-wins) ticks + immediate execution updates over WebSocket.
async fn handle_ws_client(
    socket: WebSocket,
    state: AppState,
    is_replay: bool,
    allowed_accounts: Option<HashSet<Uuid>>,
) {
    metrics::gauge!("erandil_ws_active_connections").increment(1.0);
    let (mut sender, mut receiver) = socket.split();
    let mut tick_rx = if is_replay {
        state.replay_tick_tx.subscribe()
    } else {
        state.tick_tx.subscribe()
    };
    let mut engine_rx = if is_replay {
        state.replay_engine.subscribe_events()
    } else {
        state.engine.subscribe_events()
    };

    let mut subscribed: Option<HashSet<SymbolId>> = None;
    let mut conflated: HashMap<SymbolId, MarketTick> = HashMap::new();
    let mut flush_interval = tokio::time::interval(Duration::from_millis(50));

    loop {
        tokio::select! {
            _ = flush_interval.tick() => {
                if !conflated.is_empty() {
                    let batch = WsTickBatch {
                        msg_type: "ticks",
                        data: conflated.values().collect(),
                    };
                    if let Ok(json) = serde_json::to_string(&batch)
                        && sender.send(Message::Text(json.into())).await.is_err() {
                            break;
                        }
                    metrics::counter!("erandil_ws_conflated_frames_total").increment(1);
                    conflated.clear();
                }
            }
            ev_res = engine_rx.recv() => {
                if let Ok(ev) = ev_res {
                    let ord = match &ev {
                        EngineEvent::OrderFilled { order, .. } => order,
                        EngineEvent::OrderPartiallyFilled { order, .. } => order,
                        EngineEvent::OrderOpened { order } => order,
                        EngineEvent::OrderCancelled { order } => order,
                    };
                    if let Some(ref allowed) = allowed_accounts
                        && !allowed.contains(&ord.account_id)
                    {
                        continue;
                    }
                    let msg = WsOrderUpdate {
                        msg_type: "order_update",
                        order: ord,
                    };
                    if let Ok(json) = serde_json::to_string(&msg)
                        && sender.send(Message::Text(json.into())).await.is_err() {
                            break;
                        }
                }
            }
            tick_res = tick_rx.recv() => {
                match tick_res {
                    Ok(tick) => {
                        let allowed = subscribed
                            .as_ref()
                            .is_none_or(|set| set.contains(&tick.symbol_id));
                        if allowed {
                            conflated.insert(tick.symbol_id, tick);
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(skipped)) => {
                        metrics::counter!("erandil_ws_lagged_ticks_total").increment(skipped);
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            cmd_res = receiver.next() => {
                match cmd_res {
                    Some(Ok(Message::Text(text))) => {
                        if let Ok(cmd) = serde_json::from_str::<WsClientCmd>(&text) {
                            match cmd.op.as_str() {
                                "subscribe" => {
                                    let set = subscribed.get_or_insert_with(HashSet::new);
                                    for sym in cmd.symbols {
                                        set.insert(state.interner.intern(&sym));
                                    }
                                }
                                "unsubscribe" => {
                                    if let Some(set) = subscribed.as_mut() {
                                        for sym in cmd.symbols {
                                            set.remove(&state.interner.intern(&sym));
                                        }
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(_)) => break,
                    _ => {}
                }
            }
        }
    }

    metrics::gauge!("erandil_ws_active_connections").decrement(1.0);
}
