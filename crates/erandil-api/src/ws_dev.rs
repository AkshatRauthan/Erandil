use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Query, State,
    },
    response::Response,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use std::collections::HashSet;

use crate::state::AppState;

#[derive(Deserialize)]
pub struct DevWsQuery {
    pub api_key: Option<String>,
}

#[derive(Deserialize)]
struct WsClientCmd {
    op: String,
    channels: Option<Vec<String>>,
}

pub async fn ws_dev_stream(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    Query(q): Query<DevWsQuery>,
) -> Response {
    ws.on_upgrade(move |socket| handle_dev_socket(socket, state, q.api_key))
}

async fn handle_dev_socket(socket: WebSocket, state: AppState, api_key: Option<String>) {
    let (mut sender, mut receiver) = socket.split();
    let mut tick_rx = state.tick_tx.subscribe();
    let mut dev_rx = state.dev_ws_tx.subscribe();
    let mut subs: HashSet<String> = HashSet::new();

    let _ = sender
        .send(Message::Text(
            serde_json::json!({
                "type": "welcome",
                "service": "erandil-dev-ws-v1",
                "authenticated": api_key.is_some(),
                "channels_hint": ["ticks.BINANCE:BTCUSDT", "orders.{account_id}", "strategies.{deployment_id}"]
            })
            .to_string()
            .into(),
        ))
        .await;

    loop {
        tokio::select! {
            msg = receiver.next() => {
                match msg {
                    Some(Ok(Message::Text(txt))) => {
                        if let Ok(cmd) = serde_json::from_str::<WsClientCmd>(&txt) {
                            match cmd.op.as_str() {
                                "subscribe" => {
                                    for ch in cmd.channels.unwrap_or_default() {
                                        subs.insert(ch);
                                    }
                                    let list: Vec<String> = subs.iter().cloned().collect();
                                    let _ = sender.send(Message::Text(serde_json::json!({ "type": "subscribed", "channels": list }).to_string().into())).await;
                                }
                                "unsubscribe" => {
                                    for ch in cmd.channels.unwrap_or_default() {
                                        subs.remove(&ch);
                                    }
                                }
                                "ping" => {
                                    let _ = sender.send(Message::Text(serde_json::json!({ "type": "pong" }).to_string().into())).await;
                                }
                                _ => {}
                            }
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    _ => {}
                }
            }
            Ok(ev) = dev_rx.recv() => {
                if subs.contains("*") || subs.contains(&ev.channel) || subs.iter().any(|s| s.ends_with(".*") && ev.channel.starts_with(&s[..s.len()-2])) {
                    if let Ok(txt) = serde_json::to_string(&ev) {
                        if sender.send(Message::Text(txt.into())).await.is_err() {
                            break;
                        }
                    }
                }
            }
            Ok(tick) = tick_rx.recv() => {
                if let Some(key) = state.interner.resolve(tick.symbol_id) {
                    let ch = format!("ticks.{key}");
                    if subs.contains("*") || subs.contains("ticks.*") || subs.contains(&ch) {
                        let frame = serde_json::json!({
                            "channel": ch,
                            "event_type": "tick",
                            "data": {
                                "symbol_id": tick.symbol_id.0,
                                "ltp": tick.ltp.to_string(),
                                "bid": tick.bid.to_string(),
                                "ask": tick.ask.to_string(),
                                "ts": tick.timestamp,
                            }
                        });
                        if sender.send(Message::Text(frame.to_string().into())).await.is_err() {
                            break;
                        }
                    }
                }
            }
        }
    }
}
