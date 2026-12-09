use futures::future::BoxFuture;
use parking_lot::RwLock;
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::Arc;

use crate::{ApiError, Ctx};

pub type ActionFn = Arc<dyn Fn(Ctx, Value) -> BoxFuture<'static, Result<Value, ApiError>> + Send + Sync>;

/// Describes an action to the AI / automations UI.
#[derive(Debug, Clone, Serialize)]
pub struct ActionSpec {
    /// Dotted id, e.g. `power.lock`, `fans.set_mode`, `miner.start`, `process.kill`.
    pub id: String,
    /// One line, imperative: "Lock the computer".
    pub title: String,
    /// JSON-schema-ish description of args, e.g. `{"mode":"silent|balanced|turbo"}`.
    pub args: Value,
    /// Destructive / disruptive actions require explicit confirmation in the UI and are never
    /// auto-run by the AI.
    pub dangerous: bool,
}

struct Entry {
    spec: ActionSpec,
    f: ActionFn,
}

/// Registry of named operations. Modules register at startup; the AI assistant, automations,
/// shortcuts and `POST /api/v1/actions/{id}` invoke them.
#[derive(Clone, Default)]
pub struct ActionRegistry {
    inner: Arc<RwLock<BTreeMap<String, Entry>>>,
}

impl ActionRegistry {
    pub fn register<F, Fut>(&self, spec: ActionSpec, f: F)
    where
        F: Fn(Ctx, Value) -> Fut + Send + Sync + 'static,
        Fut: std::future::Future<Output = Result<Value, ApiError>> + Send + 'static,
    {
        let f: ActionFn = Arc::new(move |c, v| Box::pin(f(c, v)));
        self.inner.write().insert(spec.id.clone(), Entry { spec, f });
    }

    pub fn specs(&self) -> Vec<ActionSpec> {
        self.inner.read().values().map(|e| e.spec.clone()).collect()
    }

    pub fn spec(&self, id: &str) -> Option<ActionSpec> {
        self.inner.read().get(id).map(|e| e.spec.clone())
    }

    pub async fn run(&self, ctx: Ctx, id: &str, args: Value) -> Result<Value, ApiError> {
        let f = self
            .inner
            .read()
            .get(id)
            .map(|e| e.f.clone())
            .ok_or_else(|| ApiError::NotFound(format!("action {id}")))?;
        f(ctx, args).await
    }
}

/// Convenience builder: `spec("power.lock", "Lock the computer").danger()`.
pub fn spec(id: &str, title: &str) -> ActionSpec {
    ActionSpec { id: id.into(), title: title.into(), args: Value::Object(Default::default()), dangerous: false }
}

impl ActionSpec {
    pub fn args(mut self, args: Value) -> Self {
        self.args = args;
        self
    }
    pub fn danger(mut self) -> Self {
        self.dangerous = true;
        self
    }
}
