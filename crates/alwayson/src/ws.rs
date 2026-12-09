//! `/api/v1/ws` – live event stream.
//!
//! Client → server: `{"op":"sub","topics":["system","miner"]}` (`"*"` = everything),
//!                  `{"op":"unsub","topics":[...]}`, `{"op":"ping"}`.
//! Server → client: `{"t":"system","d":{...},"ts":1733780000000}` and `{"t":"pong"}`.
//! On subscribe the cached latest value of each topic is sent immediately.

use ao_core::Ctx;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::response::Response;
use serde::Deserialize;
use serde_json::json;
use std::collections::HashSet;

#[derive(Deserialize)]
struct ClientMsg {
    op: String,
    #[serde(default)]
    topics: Vec<String>,
}

pub async fn handler(State(ctx): State<Ctx>, ws: WebSocketUpgrade) -> Response {
    ws.on_upgrade(move |socket| session(ctx, socket))
}

fn matches(subs: &HashSet<String>, topic: &str) -> bool {
    if subs.contains("*") || subs.contains(topic) {
        return true;
    }
    // prefix subscriptions: "packages" matches "packages.log"
    subs.iter().any(|s| topic.strip_prefix(s.as_str()).map(|r| r.starts_with('.')).unwrap_or(false))
}

async fn session(ctx: Ctx, mut socket: WebSocket) {
    let mut rx = ctx.hub().subscribe();
    let mut subs: HashSet<String> = HashSet::new();
    let mut ping = tokio::time::interval(std::time::Duration::from_secs(20));
    loop {
        tokio::select! {
            msg = socket.recv() => {
                let Some(Ok(msg)) = msg else { break };
                let Message::Text(text) = msg else { continue };
                let Ok(m) = serde_json::from_str::<ClientMsg>(&text) else { continue };
                match m.op.as_str() {
                    "sub" => {
                        let snapshot = ctx.hub().snapshot();
                        for t in &m.topics {
                            subs.insert(t.clone());
                        }
                        for (topic, data) in snapshot {
                            if m.topics.iter().any(|t| t == "*" || *t == topic || topic.starts_with(&format!("{t}."))) {
                                let ev = ctx.hub().latest_event(&topic);
                                let ts = ev.map(|e| e.ts).unwrap_or_default();
                                let s = json!({ "t": topic, "d": &*data, "ts": ts }).to_string();
                                if socket.send(Message::Text(s.into())).await.is_err() { return; }
                            }
                        }
                    }
                    "unsub" => { for t in &m.topics { subs.remove(t); } }
                    "ping" => { let _ = socket.send(Message::Text(r#"{"t":"pong"}"#.into())).await; }
                    _ => {}
                }
            }
            ev = rx.recv() => {
                match ev {
                    Ok(ev) => {
                        if matches(&subs, &ev.topic) {
                            let s = json!({ "t": ev.topic, "d": &*ev.data, "ts": ev.ts }).to_string();
                            if socket.send(Message::Text(s.into())).await.is_err() { break; }
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(_) => break,
                }
            }
            _ = ping.tick() => {
                if socket.send(Message::Ping(Default::default())).await.is_err() { break; }
            }
        }
    }
}
