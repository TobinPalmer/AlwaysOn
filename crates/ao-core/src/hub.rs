use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::broadcast;

/// A message on the hub. `topic` examples: `system`, `miner`, `media`, `packages`, `timeline`,
/// `ai.briefing`, `alert`. `data` is arbitrary JSON (module-defined schema, see docs/API.md).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Event {
    pub topic: String,
    pub data: Arc<Value>,
    pub ts: i64,
}

/// Topic based pub/sub with a latest-value cache.
///
/// The WebSocket layer forwards every event to subscribed clients and sends the cached latest
/// value immediately on subscribe, so the UI paints instantly.
#[derive(Clone)]
pub struct Hub {
    tx: broadcast::Sender<Event>,
    latest: Arc<RwLock<HashMap<String, Event>>>,
}

impl Default for Hub {
    fn default() -> Self {
        Self::new()
    }
}

impl Hub {
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(1024);
        Self { tx, latest: Default::default() }
    }

    /// Publish and cache.
    pub fn publish(&self, topic: impl Into<String>, data: impl Serialize) {
        let topic = topic.into();
        let data = match serde_json::to_value(data) {
            Ok(v) => v,
            Err(e) => {
                tracing::warn!("hub: failed to serialize {topic}: {e}");
                return;
            }
        };
        let ev = Event { topic: topic.clone(), data: Arc::new(data), ts: crate::now_ms() };
        self.latest.write().insert(topic, ev.clone());
        let _ = self.tx.send(ev);
    }

    /// Publish without caching (one-off notifications, log lines, progress ticks).
    pub fn emit(&self, topic: impl Into<String>, data: impl Serialize) {
        if let Ok(v) = serde_json::to_value(data) {
            let _ = self.tx.send(Event { topic: topic.into(), data: Arc::new(v), ts: crate::now_ms() });
        }
    }

    pub fn latest(&self, topic: &str) -> Option<Arc<Value>> {
        self.latest.read().get(topic).map(|e| e.data.clone())
    }

    pub fn latest_event(&self, topic: &str) -> Option<Event> {
        self.latest.read().get(topic).cloned()
    }

    /// All cached topics (used to build AI context snapshots).
    pub fn snapshot(&self) -> HashMap<String, Arc<Value>> {
        self.latest.read().iter().map(|(k, v)| (k.clone(), v.data.clone())).collect()
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Event> {
        self.tx.subscribe()
    }

    /// Number of live WebSocket subscribers – modules can skip expensive polling when 0.
    pub fn receiver_count(&self) -> usize {
        self.tx.receiver_count()
    }
}
