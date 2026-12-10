//! Output routing on top of `audio`:
//! * per-app output device (`POST /audio/session/output`, action `audio.route_app`) — Windows'
//!   per-app "App volume and device preferences" via the undocumented `IAudioPolicyConfig`
//!   (cap `audio_app_output`);
//! * auto-switch rules (`GET/PUT /audio/auto-switch`, action `audio.auto_switch`): when an output
//!   device with an enabled rule connects, it becomes the default output; when it disconnects the
//!   previous default comes back. Detection runs inside the `audio` poll loop
//!   ([`Switcher::observe`]);
//! * `/mic/alerts` (background sound recognition) → 501, cap `mic_alerts` false.

use crate::platform::{self, AudioDevice};
use crate::util::blocking;
use ao_core::actions::spec;
use ao_core::{ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

const SECTION: &str = "audio_switch";
const MAX_RULES: usize = 64;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Rule {
    /// Output device id (as in the `audio` topic's `devices`).
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub enabled: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct AutoSwitch {
    #[serde(default)]
    pub rules: Vec<Rule>,
    /// Ask on the phone (an `alert` with a one-tap action) instead of switching.
    #[serde(default)]
    pub ask: bool,
}

impl AutoSwitch {
    pub fn load(ctx: &Ctx) -> Self {
        ctx.module_config(SECTION)
    }
    pub fn any_enabled(&self) -> bool {
        self.rules.iter().any(|r| r.enabled)
    }
    /// Adds rules (disabled) for output devices never seen before and refreshes names.
    /// Returns true when something changed.
    pub fn learn(&mut self, devices: &[AudioDevice]) -> bool {
        let mut changed = false;
        for d in devices {
            let full = self.rules.len() >= MAX_RULES;
            match self.rules.iter_mut().find(|r| r.id == d.id) {
                Some(r) if r.name != d.name && !d.name.is_empty() => {
                    r.name = d.name.clone();
                    changed = true;
                }
                Some(_) => {}
                None if !full => {
                    self.rules.push(Rule { id: d.id.clone(), name: d.name.clone(), enabled: false });
                    changed = true;
                }
                None => {}
            }
        }
        changed
    }
    /// PUT semantics (like the PWA mock): `enabled` per listed id, unlisted rules → disabled.
    pub fn apply(&mut self, rules: Option<&[RuleIn]>, ask: Option<bool>) {
        if let Some(rs) = rules {
            for r in &mut self.rules {
                r.enabled = rs.iter().any(|x| x.id == r.id && x.enabled);
            }
        }
        if let Some(a) = ask {
            self.ask = a;
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Decision {
    /// Make `id` the default output (`back` = returning to the previous default).
    Switch { id: String, name: String, back: bool },
    /// `ask` mode: offer the switch on the phone.
    Ask { id: String, name: String },
}

/// Connection tracking for auto-switch (pure; fed from the audio poll loop).
#[derive(Debug, Default)]
pub struct Switcher {
    seen: Option<HashSet<String>>,
    /// Default output before we auto-switched, and the device we switched to.
    prev: Option<(String, String)>,
}

impl Switcher {
    pub fn observe(&mut self, devices: &[AudioDevice], cfg: &AutoSwitch) -> Vec<Decision> {
        let now: HashSet<String> = devices.iter().map(|d| d.id.clone()).collect();
        let Some(seen) = self.seen.replace(now.clone()) else {
            return vec![]; // first sample: nothing "connected"
        };
        let default = devices.iter().find(|d| d.default).map(|d| d.id.clone());
        let mut out = vec![];
        // Disconnected: the device we switched to went away → return to the previous default.
        if let Some((prev, to)) = self.prev.clone() {
            if !now.contains(&to) {
                self.prev = None;
                if let Some(p) = devices.iter().find(|d| d.id == prev) {
                    if !p.default {
                        out.push(Decision::Switch { id: p.id.clone(), name: p.name.clone(), back: true });
                    }
                }
            }
        }
        // Connected: newly present devices with an enabled rule (first match wins).
        for d in devices.iter().filter(|d| !seen.contains(&d.id) && !d.default) {
            if !cfg.rules.iter().any(|r| r.enabled && r.id == d.id) {
                continue;
            }
            if cfg.ask {
                out.push(Decision::Ask { id: d.id.clone(), name: d.name.clone() });
            } else {
                if let Some(def) = &default {
                    // Keep the original default across chained switches.
                    let orig = self.prev.as_ref().map(|p| p.0.clone()).unwrap_or_else(|| def.clone());
                    self.prev = Some((orig, d.id.clone()));
                }
                out.retain(|x| !matches!(x, Decision::Switch { back: true, .. }));
                out.push(Decision::Switch { id: d.id.clone(), name: d.name.clone(), back: false });
            }
            break;
        }
        out
    }

    /// The user picked a default output by hand: forget the "return to" device.
    pub fn manual(&mut self) {
        self.prev = None;
    }
}

/// Runs inside the `audio` poll thread for each fresh device list.
pub fn on_devices(ctx: &Ctx, sw: &mut Switcher, devices: &[AudioDevice]) {
    if devices.is_empty() {
        return;
    }
    let mut cfg = AutoSwitch::load(ctx);
    if cfg.learn(devices) {
        if let Err(e) = ctx.save_module_config(SECTION, &cfg) {
            tracing::debug!("audio auto-switch: save failed: {e}");
        }
    }
    for d in sw.observe(devices, &cfg) {
        match d {
            Decision::Switch { id, name, back } => match platform::set_default_output(&id) {
                Ok(()) => {
                    let title = if back { format!("Audio returned to {name}") } else { format!("Audio switched to {name}") };
                    ctx.timeline().info("audio", title);
                }
                Err(e) => tracing::warn!("audio auto-switch to {name}: {e}"),
            },
            Decision::Ask { id, name } => {
                ctx.hub().emit(
                    "alert",
                    json!({
                        "level": "info",
                        "title": format!("{name} connected"),
                        "body": format!("Switch the PC's audio to {name}?"),
                        "source": "audio",
                        "action": { "action": "audio.set_device", "args": { "id": id }, "title": "Switch" },
                    }),
                );
            }
        }
    }
}

// ------------------------------------------------------------------------------------------ HTTP

#[derive(Debug, Clone, Deserialize)]
pub struct RuleIn {
    pub id: String,
    #[serde(default)]
    pub enabled: bool,
}

#[derive(Deserialize, Default)]
struct AutoBody {
    rules: Option<Vec<RuleIn>>,
    ask: Option<bool>,
}

fn auto_json(cfg: &AutoSwitch) -> Value {
    json!({ "rules": cfg.rules, "ask": cfg.ask })
}

async fn get_auto(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    Ok(Json(auto_json(&AutoSwitch::load(&ctx))))
}

async fn put_auto(State(ctx): State<Ctx>, Json(b): Json<AutoBody>) -> ApiResult<Json<Value>> {
    let mut cfg = AutoSwitch::load(&ctx);
    cfg.apply(b.rules.as_deref(), b.ask);
    ctx.save_module_config(SECTION, &cfg).map_err(|e| ApiError::internal(format!("saving config: {e}")))?;
    crate::audio::poke();
    Ok(Json(auto_json(&cfg)))
}

fn set_rule(ctx: &Ctx, id: &str, enabled: bool) -> ApiResult<AutoSwitch> {
    let mut cfg = AutoSwitch::load(ctx);
    let r = cfg.rules.iter_mut().find(|r| r.id == id).ok_or_else(|| ApiError::NotFound("No such auto-switch rule".into()))?;
    r.enabled = enabled;
    ctx.save_module_config(SECTION, &cfg).map_err(|e| ApiError::internal(format!("saving config: {e}")))?;
    crate::audio::poke();
    Ok(cfg)
}

#[derive(Deserialize)]
struct RouteBody {
    id: String,
    device_id: Option<String>,
}

pub async fn route_app(id: String, device_id: Option<String>) -> ApiResult<Value> {
    if id.is_empty() {
        return Err(ApiError::bad("id is required"));
    }
    let device_id = device_id.filter(|d| !d.is_empty());
    let (sid, dev) = (id.clone(), device_id.clone());
    let output = blocking(move || {
        if !platform::app_output_supported() {
            return Err(ApiError::unsupported("Per-app output devices aren't supported on this computer"));
        }
        let st = platform::audio_state()?;
        let s = st.sessions.iter().find(|s| s.id == sid).ok_or_else(|| ApiError::NotFound("That app is no longer playing audio".into()))?;
        if s.pid == 0 || s.app == "system" {
            return Err(ApiError::bad("System sounds always use the default output"));
        }
        if let Some(d) = &dev {
            if !st.devices.iter().any(|x| &x.id == d) {
                return Err(ApiError::NotFound(format!("audio device {d}")));
            }
        }
        platform::set_app_output(s.pid, dev.as_deref())?;
        Ok(dev)
    })
    .await?;
    crate::audio::poke();
    Ok(json!({ "ok": true, "id": id, "output": output }))
}

async fn post_route(Json(b): Json<RouteBody>) -> ApiResult<Json<Value>> {
    Ok(Json(route_app(b.id, b.device_id).await?))
}

async fn mic_alerts() -> ApiResult<Json<Value>> {
    Err(ApiError::unsupported("Background sound alerts aren't available: the mic is only opened while someone listens, and the agent has no sound-recognition model"))
}

const POLICY_PREFIX: &str = r"\\?\SWD#MMDEVAPI#";
/// DEVINTERFACE_AUDIO_RENDER
const RENDER_IFACE: &str = "#{e6327cad-dcec-4949-ae8a-991e976a79d2}";

/// MMDevice endpoint id (`{0.0.0.00000000}.{guid}`) → the device-interface path
/// `IAudioPolicyConfig` expects.
pub(crate) fn policy_endpoint_id(mm_id: &str) -> String {
    format!("{POLICY_PREFIX}{mm_id}{RENDER_IFACE}")
}

/// Inverse of [`policy_endpoint_id`] (tolerates any interface suffix); `None` for empty.
pub(crate) fn mm_id_from_policy(s: &str) -> Option<String> {
    let s = s.trim();
    if s.is_empty() {
        return None;
    }
    let rest = s.strip_prefix(POLICY_PREFIX).unwrap_or(s);
    let id = match rest.rfind("#{") {
        Some(i) => &rest[..i],
        None => rest,
    };
    (!id.is_empty()).then(|| id.to_string())
}

pub fn start(ctx: &Ctx) {
    ctx.set_cap("audio_auto_switch", cfg!(any(windows, target_os = "macos")));
    ctx.set_cap("mic_alerts", false);
    ctx.set_cap("audio_app_output", false);
    let c = ctx.clone();
    tokio::spawn(async move {
        let ok = blocking(|| Ok(platform::app_output_supported())).await.unwrap_or(false);
        c.set_cap("audio_app_output", ok);
    });

    let a = ctx.actions();
    a.register(
        spec("audio.auto_switch", "Turn output auto-switch on or off for a device").args(json!({ "id": "output device id (rule id)", "enabled": "bool (default true)" })),
        |c, a: Value| async move {
            let id = a.get("id").and_then(|x| x.as_str()).ok_or_else(|| ApiError::bad("id is required"))?.to_string();
            let cfg = set_rule(&c, &id, a.get("enabled").and_then(|x| x.as_bool()).unwrap_or(true))?;
            Ok(auto_json(&cfg))
        },
    );
    a.register(
        spec("audio.route_app", "Send one app's audio to a specific output device").args(json!({ "id": "session id from the audio topic", "device_id": "output device id (omit to follow the default)" })),
        |_c, a: Value| async move {
            let id = a.get("id").and_then(|x| x.as_str()).unwrap_or_default().to_string();
            route_app(id, a.get("device_id").and_then(|x| x.as_str()).map(str::to_string)).await
        },
    );
}

pub fn routes() -> ModRouter {
    Router::new()
        .route("/audio/session/output", post(post_route))
        .route("/audio/auto-switch", get(get_auto).put(put_auto))
        .route("/mic/alerts", get(mic_alerts).put(mic_alerts))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dev(id: &str, default: bool) -> AudioDevice {
        AudioDevice { id: id.into(), name: format!("{id} name"), default }
    }
    fn cfg(enabled: &[&str], ask: bool) -> AutoSwitch {
        AutoSwitch { rules: enabled.iter().map(|id| Rule { id: (*id).into(), name: String::new(), enabled: true }).collect(), ask }
    }

    #[test]
    fn switch_on_connect_and_back_on_disconnect() {
        let c = cfg(&["pods"], false);
        let mut s = Switcher::default();
        assert!(s.observe(&[dev("spk", true)], &c).is_empty());
        let d = s.observe(&[dev("spk", true), dev("pods", false)], &c);
        assert_eq!(d, vec![Decision::Switch { id: "pods".into(), name: "pods name".into(), back: false }]);
        // Now default; nothing new.
        assert!(s.observe(&[dev("spk", false), dev("pods", true)], &c).is_empty());
        // Pods gone; Windows picked "hdmi" as default → we go back to spk.
        let d = s.observe(&[dev("spk", false), dev("hdmi", true)], &c);
        assert_eq!(d, vec![Decision::Switch { id: "spk".into(), name: "spk name".into(), back: true }]);
        assert!(s.observe(&[dev("spk", true), dev("hdmi", false)], &c).is_empty());
    }

    #[test]
    fn no_rule_no_switch_and_ask_mode() {
        let mut s = Switcher::default();
        s.observe(&[dev("spk", true)], &cfg(&[], false));
        assert!(s.observe(&[dev("spk", true), dev("pods", false)], &cfg(&[], false)).is_empty());
        let mut s = Switcher::default();
        s.observe(&[dev("spk", true)], &cfg(&["pods"], true));
        let d = s.observe(&[dev("spk", true), dev("pods", false)], &cfg(&["pods"], true));
        assert_eq!(d, vec![Decision::Ask { id: "pods".into(), name: "pods name".into() }]);
        // Asking never schedules a return.
        assert!(s.observe(&[dev("spk", true)], &cfg(&["pods"], true)).is_empty());
    }

    #[test]
    fn manual_choice_cancels_return() {
        let c = cfg(&["pods"], false);
        let mut s = Switcher::default();
        s.observe(&[dev("spk", true)], &c);
        s.observe(&[dev("spk", true), dev("pods", false)], &c);
        s.manual();
        assert!(s.observe(&[dev("spk", true)], &c).is_empty());
    }

    #[test]
    fn policy_ids() {
        let mm = "{0.0.0.00000000}.{6f2b1a7e-1c2d-4e5f-8a9b-0c1d2e3f4a5b}";
        let p = policy_endpoint_id(mm);
        assert_eq!(p, r"\\?\SWD#MMDEVAPI#{0.0.0.00000000}.{6f2b1a7e-1c2d-4e5f-8a9b-0c1d2e3f4a5b}#{e6327cad-dcec-4949-ae8a-991e976a79d2}");
        assert_eq!(mm_id_from_policy(&p).as_deref(), Some(mm));
        assert_eq!(mm_id_from_policy(""), None);
        assert_eq!(mm_id_from_policy(mm).as_deref(), Some(mm));
    }

    #[test]
    fn learn_and_apply() {
        let mut a = AutoSwitch::default();
        assert!(a.learn(&[dev("spk", true), dev("pods", false)]));
        assert!(!a.learn(&[dev("pods", false)]));
        assert_eq!(a.rules.len(), 2);
        assert!(!a.any_enabled());
        a.apply(Some(&[RuleIn { id: "pods".into(), enabled: true }]), Some(true));
        assert!(a.rules.iter().find(|r| r.id == "pods").unwrap().enabled);
        assert!(!a.rules.iter().find(|r| r.id == "spk").unwrap().enabled);
        assert!(a.ask);
        a.apply(None, None);
        assert!(a.any_enabled());
    }
}
