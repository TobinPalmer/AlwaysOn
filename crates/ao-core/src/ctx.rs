use parking_lot::RwLock;
use serde::de::DeserializeOwned;
use serde::Serialize;
use std::collections::BTreeMap;
use std::sync::Arc;

use crate::actions::ActionRegistry;
use crate::config::Config;
use crate::hub::Hub;
use crate::paths::Paths;
use crate::timeline::Timeline;

/// Shared handle passed to every module and axum handler (`State<Ctx>`).
#[derive(Clone)]
pub struct Ctx {
    inner: Arc<Inner>,
}

struct Inner {
    paths: Paths,
    config: RwLock<Config>,
    hub: Hub,
    actions: ActionRegistry,
    timeline: Timeline,
    http: reqwest::Client,
    caps: RwLock<BTreeMap<String, bool>>,
    notifier: RwLock<Option<Arc<dyn Notifier>>>,
    started_ms: i64,
}

/// Desktop notification sink (toast on Windows, Notification Center on macOS). Installed by the
/// binary crate; modules call [`Ctx::notify_desktop`].
pub trait Notifier: Send + Sync {
    fn notify(&self, title: &str, body: &str);
    fn submit(&self, title: &str, body: &str) -> anyhow::Result<()> {
        self.notify(title,body);
        Ok(())
    }
}

impl Ctx {
    pub fn new(paths: Paths) -> Self {
        let config = Config::load(&paths.config_file());
        let hub = Hub::new();
        let timeline = Timeline::load(paths.data.join("timeline.jsonl"), hub.clone());
        let http = reqwest::Client::builder()
            .user_agent(concat!("AlwaysOn/", env!("CARGO_PKG_VERSION")))
            .timeout(std::time::Duration::from_secs(30))
            .connect_timeout(std::time::Duration::from_secs(8))
            .build()
            .expect("http client");
        Self {
            inner: Arc::new(Inner {
                paths,
                config: RwLock::new(config),
                hub,
                actions: ActionRegistry::default(),
                timeline,
                http,
                caps: Default::default(),
                notifier: RwLock::new(None),
                started_ms: crate::now_ms(),
            }),
        }
    }

    pub fn paths(&self) -> &Paths {
        &self.inner.paths
    }
    pub fn hub(&self) -> &Hub {
        &self.inner.hub
    }
    pub fn actions(&self) -> &ActionRegistry {
        &self.inner.actions
    }
    pub fn timeline(&self) -> &Timeline {
        &self.inner.timeline
    }
    pub fn http(&self) -> &reqwest::Client {
        &self.inner.http
    }
    pub fn started_ms(&self) -> i64 {
        self.inner.started_ms
    }

    /// Snapshot of the whole config.
    pub fn config(&self) -> Config {
        self.inner.config.read().clone()
    }

    /// Typed module section, e.g. `ctx.module_config::<MinerConfig>("miner")`.
    pub fn module_config<T: DeserializeOwned + Default>(&self, name: &str) -> T {
        self.inner.config.read().section(name)
    }

    /// Persist a module section.
    pub fn save_module_config<T: Serialize>(&self, name: &str, value: &T) -> anyhow::Result<()> {
        let mut c = self.inner.config.write();
        c.set_section(name, value)?;
        c.save(&self.inner.paths.config_file())
    }

    pub fn update_config(&self, f: impl FnOnce(&mut Config)) -> anyhow::Result<()> {
        let mut c = self.inner.config.write();
        f(&mut c);
        c.save(&self.inner.paths.config_file())
    }

    /// Capability flags (`camera`, `fans`, `miner`, `screen`…) reported to the UI via
    /// `GET /api/v1/info` so unsupported features are hidden rather than broken.
    pub fn set_cap(&self, name: &str, supported: bool) {
        self.inner.caps.write().insert(name.into(), supported);
    }
    pub fn caps(&self) -> BTreeMap<String, bool> {
        self.inner.caps.read().clone()
    }

    pub fn set_notifier(&self, n: Arc<dyn Notifier>) {
        *self.inner.notifier.write() = Some(n);
    }

    pub async fn submit_notification(&self, title: String, body: String) -> crate::ApiResult<()> {
        let sink = self.inner.notifier.read().clone().ok_or_else(||crate::ApiError::unsupported("Desktop notifications"))?;
        tokio::task::spawn_blocking(move || sink.submit(&title,&body)).await.map_err(crate::ApiError::internal)?.map_err(crate::ApiError::internal)
    }

    /// Show a toast on the computer itself (e.g. "Camera is being viewed from iPhone").
    pub fn notify_desktop(&self, title: &str, body: &str) {
        if let Some(n) = self.inner.notifier.read().clone() {
            n.notify(title, body);
        }
    }
}
