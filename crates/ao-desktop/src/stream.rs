//! Streaming WebSocket plumbing shared by camera / mic / talkback / input:
//! liveness (client must send something – e.g. `{"type":"ping"}` – at least every 10 s; we close
//! after 25 s of silence), plus a viewer-counted shared capture source.

use axum::extract::ws::{Message, WebSocket};
use bytes::Bytes;
use futures::{Stream, StreamExt};
use parking_lot::Mutex;
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use tokio::sync::broadcast;

pub const IDLE_TIMEOUT: Duration = Duration::from_secs(25);

#[derive(Clone, Debug)]
pub enum Msg {
    Frame(Bytes),
    Info(Value),
    Error(String),
}

/// What the client sent.
pub enum Incoming {
    Text(String),
    Binary(Bytes),
}

/// Drive a socket: forward `out` to the client, hand client messages to `on_msg`, enforce
/// liveness. Returns when either side ends. `on_msg` returning `false` closes the socket.
pub async fn pump<S, F>(mut socket: WebSocket, mut out: S, mut on_msg: F)
where
    S: Stream<Item = Msg> + Unpin,
    F: FnMut(Incoming) -> bool,
{
    let mut last_rx = Instant::now();
    let mut tick = tokio::time::interval(Duration::from_secs(2));
    loop {
        tokio::select! {
            item = out.next() => match item {
                None => break,
                Some(Msg::Frame(b)) => {
                    match tokio::time::timeout(Duration::from_secs(10), socket.send(Message::Binary(b))).await {
                        Ok(Ok(())) => {}
                        _ => break,
                    }
                }
                Some(Msg::Info(v)) => {
                    if socket.send(Message::Text(v.to_string().into())).await.is_err() { break; }
                }
                Some(Msg::Error(e)) => {
                    let _ = socket.send(Message::Text(serde_json::json!({"type":"error","error":e}).to_string().into())).await;
                    break;
                }
            },
            m = socket.recv() => match m {
                None | Some(Err(_)) => break,
                Some(Ok(m)) => {
                    last_rx = Instant::now();
                    match m {
                        Message::Close(_) => break,
                        Message::Text(t) => {
                            let t = t.to_string();
                            if t.contains("\"ping\"") || t == "ping" {
                                let _ = socket.send(Message::Text(r#"{"type":"pong"}"#.into())).await;
                                continue;
                            }
                            if !on_msg(Incoming::Text(t)) { break; }
                        }
                        Message::Binary(b) => { if !on_msg(Incoming::Binary(b)) { break; } }
                        _ => {}
                    }
                }
            },
            _ = tick.tick() => {
                if last_rx.elapsed() > IDLE_TIMEOUT {
                    let _ = socket.send(Message::Text(r#"{"type":"error","error":"ping timeout"}"#.into())).await;
                    break;
                }
            }
        }
    }
    let _ = socket.send(Message::Close(None)).await;
}

/// Turn a broadcast receiver into a stream, skipping over lag (slow client ⇒ dropped frames).
pub fn broadcast_stream(rx: broadcast::Receiver<Msg>) -> impl Stream<Item = Msg> + Unpin {
    Box::pin(futures::stream::unfold(rx, |mut rx| async move {
        loop {
            match rx.recv().await {
                Ok(m) => return Some((m, rx)),
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => return None,
            }
        }
    }))
}

/// Handed to the capture thread.
pub struct CaptureCtx {
    pub stop: Arc<AtomicBool>,
    pub tx: broadcast::Sender<Msg>,
    pub info: Arc<Mutex<Option<Value>>>,
}

impl CaptureCtx {
    pub fn stopped(&self) -> bool {
        self.stop.load(Ordering::Relaxed) || self.tx.receiver_count() == 0
    }
    pub fn set_info(&self, v: Value) {
        *self.info.lock() = Some(v.clone());
        let _ = self.tx.send(Msg::Info(v));
    }
}

struct Running {
    tx: broadcast::Sender<Msg>,
    stop: Arc<AtomicBool>,
    info: Arc<Mutex<Option<Value>>>,
    viewers: usize,
}

/// A capture device shared by all viewers: opened by the first, closed right after the last
/// leaves. A new capture thread always waits for the previous one to fully release the device.
pub struct Shared {
    capacity: usize,
    state: Mutex<Option<Running>>,
    prev: Mutex<Option<JoinHandle<()>>>,
}

pub struct Joined {
    pub rx: broadcast::Receiver<Msg>,
    pub first: bool,
    pub info: Option<Value>,
}

impl Shared {
    pub const fn new(capacity: usize) -> Self {
        Self { capacity, state: Mutex::new(None), prev: Mutex::new(None) }
    }

    pub fn join<F>(&'static self, name: &str, start: F) -> (Joined, SharedGuard)
    where
        F: FnOnce(CaptureCtx) + Send + 'static,
    {
        let mut st = self.state.lock();
        if let Some(r) = st.as_mut() {
            r.viewers += 1;
            let j = Joined { rx: r.tx.subscribe(), first: false, info: r.info.lock().clone() };
            return (j, SharedGuard { shared: self, stop: r.stop.clone(), released: false });
        }
        let (tx, rx) = broadcast::channel(self.capacity);
        let stop = Arc::new(AtomicBool::new(false));
        let info = Arc::new(Mutex::new(None));
        let cctx = CaptureCtx { stop: stop.clone(), tx: tx.clone(), info: info.clone() };
        let old = self.prev.lock().take();
        let me: &'static Shared = self;
        let session = stop.clone();
        let h = std::thread::Builder::new()
            .name(format!("ao-{name}"))
            .spawn(move || {
                if let Some(o) = old {
                    let _ = o.join();
                }
                start(cctx);
                // Capture ended (stopped or failed): forget the session so the next viewer
                // starts fresh; remaining receivers see the channel close.
                let mut st = me.state.lock();
                if st.as_ref().map(|r| Arc::ptr_eq(&r.stop, &session)).unwrap_or(false) {
                    *st = None;
                }
            })
            .expect("spawn capture thread");
        *self.prev.lock() = Some(h);
        *st = Some(Running { tx, stop: stop.clone(), info, viewers: 1 });
        (Joined { rx, first: true, info: None }, SharedGuard { shared: self, stop, released: false })
    }
}

/// Dropping the last guard stops the capture thread (device released within one frame).
pub struct SharedGuard {
    shared: &'static Shared,
    stop: Arc<AtomicBool>,
    released: bool,
}

impl SharedGuard {
    /// Leave now; returns true if this was the last viewer (device is being closed).
    pub fn release(mut self) -> bool {
        self.released = true;
        self.leave()
    }

    fn leave(&self) -> bool {
        let mut st = self.shared.state.lock();
        if let Some(r) = st.as_mut() {
            if !Arc::ptr_eq(&r.stop, &self.stop) {
                return false; // a newer session; ours is already gone
            }
            r.viewers = r.viewers.saturating_sub(1);
            if r.viewers == 0 {
                r.stop.store(true, Ordering::SeqCst);
                *st = None;
                return true;
            }
            false
        } else {
            self.stop.store(true, Ordering::SeqCst);
            false
        }
    }
}

impl Drop for SharedGuard {
    fn drop(&mut self) {
        if !self.released {
            self.leave();
        }
    }
}
