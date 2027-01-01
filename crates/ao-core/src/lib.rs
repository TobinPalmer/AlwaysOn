//! Shared foundation for every AlwaysOn module.
//!
//! * [`Ctx`] – cheap-to-clone handle passed to every module (config, paths, hub, actions…).
//! * [`hub::Hub`] – topic based pub/sub with "latest value" cache. Everything the PWA shows live
//!   flows through here and is pushed over the WebSocket.
//! * [`actions::ActionRegistry`] – named, JSON-in/JSON-out operations that modules register so the
//!   AI assistant, automations and shortcuts can invoke them without crate-level coupling.
//! * [`timeline::Timeline`] – human readable activity log ("Miner started", "7 packages upgraded").
//! * [`cmd`] – process helpers incl. WSL bridging (Windows host ↔ Ubuntu).
//! * [`os`] – which OS we're on + capability flags so the UI can hide what isn't supported.

pub mod actions;
pub mod cmd;
pub mod config;
pub mod ctx;
pub mod error;
pub mod hub;
pub mod os;
pub mod paths;
pub mod reltime;
pub mod timeline;
pub mod upgrade;

pub use ctx::Ctx;
pub use error::{ApiError, ApiResult};

/// Router type every module returns. Mounted under `/api/v1` behind auth.
pub type ModRouter = axum::Router<Ctx>;

/// Milliseconds since unix epoch.
pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
pub mod workflow;
