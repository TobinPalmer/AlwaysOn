//! Output routing on top of `audio`:
//! * per-app output device (`POST /audio/session/output`, action `audio.route_app`) — Windows'
//!   per-app "App volume and device preferences" via the undocumented `IAudioPolicyConfig`
//!   (cap `audio_app_output`);
//! * auto-switch rules (`GET/PUT /audio/auto-switch`, action `audio.auto_switch`): when an output
//!   device with an enabled rule connects, it becomes the default output; when it disconnects the
//!   previous default comes back. Detection runs inside the `audio` poll loop
//!   ([`Switcher::observe`]). Custom rules add two more triggers ([`TriggerSwitcher`]):
//!   `call` (a call app — Teams, Zoom, Discord, a browser for Meet… — is recording from a mic)
//!   and `app` (an app has an audio session); the output returns when the trigger ends;
//! * `/mic/alerts` (background sound recognition) → 501, cap `mic_alerts` false.

use crate::platform::{self, AudioDevice, AudioSession};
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
const MAX_CUSTOM: usize = 32;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Trigger {
    #[default]
    Connect,
    Call,
    App,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Rule {
    /// Learned rules: the output device id (as in the `audio` topic's `devices`). Custom rules:
    /// `{device_id}:{trigger}[:{app}]`.
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub enabled: bool,
    /// Custom rules only (absent = `connect`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trigger: Option<Trigger>,
    /// Custom rules only: the output device (absent = `id`, a learned per-device rule).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_id: Option<String>,
    /// Trigger `app`: the app (session name or exe, e.g. "Discord" / "Discord.exe").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
}

impl Rule {
    pub fn device(&self) -> &str {
        self.device_id.as_deref().unwrap_or(&self.id)
    }
    pub fn trig(&self) -> Trigger {
        self.trigger.unwrap_or_default()
    }
    fn custom(&self) -> bool {
        self.device_id.is_some()
    }
}

/// Lower-case, `.exe` stripped, non-alphanumerics → `-` (also the UI's rule-id slug).
fn slug(s: &str) -> String {
    let s = s.trim().to_lowercase();
    let s = s.strip_suffix(".exe").unwrap_or(&s);
    let mut out = String::new();
    for c in s.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_matches('-').to_string()
}

/// Does an audio session belong to `app` (session display name or exe, case/`.exe`-insensitive)?
pub fn app_matches(s: &AudioSession, app: &str) -> bool {
    let want = slug(app);
    !want.is_empty() && s.app != "system" && (slug(&s.name) == want || slug(&s.app) == want)
}

/// Apps whose mic use means "a call": desktop call / chat apps, and browsers (Meet, Teams /
/// Zoom web). Matched on the exe stem.
const CALL_APPS: &[&str] = &[
    "teams", "ms-teams", "msteams", "lync", "zoom", "discord", "discordptb", "discordcanary", "slack", "skype", "skypeapp", "webex", "webexhost",
    "ciscocollabhost", "atmgr", "whatsapp", "telegram", "signal", "viber", "ringcentral", "gotomeeting", "g2mcomm", "chrome", "msedge", "firefox",
    "brave", "opera", "vivaldi", "arc",
];

pub fn is_call_app(exe: &str) -> bool {
    let s = slug(exe);
    CALL_APPS.contains(&s.as_str())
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
    fn wants(&self, t: Trigger) -> bool {
        self.rules.iter().any(|r| r.enabled && r.trig() == t)
    }
    /// Adds rules (disabled) for output devices never seen before and refreshes names.
    /// Returns true when something changed.
    pub fn learn(&mut self, devices: &[AudioDevice]) -> bool {
        let mut changed = false;
        for d in devices {
            let full = self.rules.iter().filter(|r| !r.custom()).count() >= MAX_RULES;
            for r in self.rules.iter_mut().filter(|r| r.custom() && r.device() == d.id) {
                if r.name != d.name && !d.name.is_empty() {
                    r.name = d.name.clone();
                    changed = true;
                }
            }
            match self.rules.iter_mut().find(|r| !r.custom() && r.id == d.id) {
                Some(r) if r.name != d.name && !d.name.is_empty() => {
                    r.name = d.name.clone();
                    changed = true;
                }
                Some(_) => {}
                None if !full => {
                    self.rules.push(Rule { id: d.id.clone(), name: d.name.clone(), ..Default::default() });
                    changed = true;
                }
                None => {}
            }
        }
        changed
    }
    /// PUT semantics (like the PWA mock): learned per-device rules get `enabled` per listed id
    /// (unlisted → disabled); custom rules (entries with `device_id`) are replaced by the listed
    /// ones, so the list adds and deletes them.
    pub fn apply(&mut self, rules: Option<&[RuleIn]>, ask: Option<bool>) -> ApiResult<()> {
        if let Some(rs) = rules {
            let mut custom: Vec<Rule> = Vec::new();
            for x in rs.iter().filter(|x| x.device_id.as_deref().is_some_and(|d| !d.is_empty())) {
                let r = x.to_custom()?;
                if !custom.iter().any(|c| c.id == r.id) {
                    custom.push(r);
                }
            }
            if custom.len() > MAX_CUSTOM {
                return Err(ApiError::bad(format!("at most {MAX_CUSTOM} custom rules")));
            }
            self.rules.retain(|r| !r.custom());
            for r in &mut self.rules {
                r.enabled = rs.iter().any(|x| x.id == r.id && x.enabled);
            }
            self.rules.extend(custom);
        }
        if let Some(a) = ask {
            self.ask = a;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Decision {
    /// Make `id` the default output (`back` = returning to the previous default).
    Switch { id: String, name: String, back: bool },
    /// `ask` mode: offer the switch on the phone.
    Ask { id: String, name: String },
    /// `ask` mode for a call / app trigger (`why` = "A call started in Teams").
    AskFor { id: String, name: String, why: String },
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
            if !cfg.rules.iter().any(|r| r.enabled && r.trig() == Trigger::Connect && r.device() == d.id) {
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

/// What the call / app triggers look at on each audio poll.
#[derive(Debug, Default)]
pub struct Signals<'a> {
    /// Call apps (exe names) recording from a mic right now.
    pub calls: &'a [String],
    pub sessions: &'a [AudioSession],
}

/// Call / app trigger tracking (pure). The first enabled custom rule whose trigger holds and whose
/// device is connected wins; when no rule holds any more, the previous default comes back (unless
/// the default was changed in the meantime).
#[derive(Debug, Default)]
pub struct TriggerSwitcher {
    /// Rule currently in effect.
    active: Option<String>,
    /// (default before we switched, device we switched to).
    prev: Option<(String, String)>,
}

impl TriggerSwitcher {
    fn holds(r: &Rule, sig: &Signals) -> Option<String> {
        match r.trig() {
            Trigger::Connect => None,
            Trigger::Call => sig.calls.first().map(|exe| {
                let s = sig.sessions.iter().find(|s| s.app.eq_ignore_ascii_case(exe)).map(|s| s.name.clone());
                format!("A call started in {}", s.unwrap_or_else(|| exe.trim_end_matches(".exe").to_string()))
            }),
            Trigger::App => {
                let app = r.app.as_deref().unwrap_or_default();
                sig.sessions.iter().find(|s| app_matches(s, app)).map(|s| format!("{} is playing", s.name))
            }
        }
    }

    pub fn observe(&mut self, devices: &[AudioDevice], sig: &Signals, cfg: &AutoSwitch) -> Vec<Decision> {
        let firing = cfg.rules.iter().filter(|r| r.enabled && r.trig() != Trigger::Connect).find_map(|r| {
            let dev = devices.iter().find(|d| d.id == r.device())?;
            Self::holds(r, sig).map(|why| (r.id.clone(), dev, why))
        });
        let default = devices.iter().find(|d| d.default);
        match firing {
            Some((id, _, _)) if self.active.as_deref() == Some(id.as_str()) => vec![],
            Some((id, dev, why)) => {
                self.active = Some(id);
                if dev.default {
                    return vec![];
                }
                if cfg.ask {
                    return vec![Decision::AskFor { id: dev.id.clone(), name: dev.name.clone(), why }];
                }
                if let Some(def) = default {
                    let orig = self.prev.as_ref().map(|p| p.0.clone()).unwrap_or_else(|| def.id.clone());
                    self.prev = Some((orig, dev.id.clone()));
                }
                vec![Decision::Switch { id: dev.id.clone(), name: dev.name.clone(), back: false }]
            }
            None => {
                self.active = None;
                let Some((prev, to)) = self.prev.take() else { return vec![] };
                // Only go back if our device is still the default (nobody changed it since).
                if default.map(|d| d.id != to).unwrap_or(true) {
                    return vec![];
                }
                match devices.iter().find(|d| d.id == prev) {
                    Some(p) => vec![Decision::Switch { id: p.id.clone(), name: p.name.clone(), back: true }],
                    None => vec![],
                }
            }
        }
    }

    pub fn manual(&mut self) {
        self.prev = None;
    }
}

fn run_decisions(ctx: &Ctx, ds: Vec<Decision>) {
    for d in ds {
        match d {
            Decision::Switch { id, name, back } => match platform::set_default_output(&id) {
                Ok(()) => {
                    let title = if back { format!("Audio returned to {name}") } else { format!("Audio switched to {name}") };
                    ctx.timeline().info("audio", title);
                }
                Err(e) => tracing::warn!("audio auto-switch to {name}: {e}"),
            },
            Decision::Ask { id, name } => ask(ctx, &id, format!("{name} connected"), &name),
            Decision::AskFor { id, name, why } => ask(ctx, &id, why, &name),
        }
    }
}

fn ask(ctx: &Ctx, id: &str, title: String, name: &str) {
    ctx.hub().emit(
        "alert",
        json!({
            "level": "info",
            "title": title,
            "body": format!("Switch the PC's audio to {name}?"),
            "source": "audio",
            "action": { "action": "audio.set_device", "args": { "id": id }, "title": "Switch" },
        }),
    );
}

/// Runs inside the `audio` poll thread on every sample: call / app triggers.
pub fn on_tick(ctx: &Ctx, sw: &mut TriggerSwitcher, st: &platform::AudioState) {
    let cfg = AutoSwitch::load(ctx);
    if !cfg.wants(Trigger::Call) && !cfg.wants(Trigger::App) && sw.prev.is_none() && sw.active.is_none() {
        return;
    }
    let calls: Vec<String> = if cfg.wants(Trigger::Call) {
        platform::capture_apps().unwrap_or_default().into_iter().filter(|e| is_call_app(e)).collect()
    } else {
        vec![]
    };
    let ds = sw.observe(&st.devices, &Signals { calls: &calls, sessions: &st.sessions }, &cfg);
    run_decisions(ctx, ds);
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
        run_decisions(ctx, vec![d]);
    }
}

// ------------------------------------------------------------------------------------------ HTTP

#[derive(Debug, Clone, Default, Deserialize)]
pub struct RuleIn {
    pub id: String,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub trigger: Option<Trigger>,
    #[serde(default)]
    pub device_id: Option<String>,
    #[serde(default)]
    pub app: Option<String>,
}

impl RuleIn {
    fn to_custom(&self) -> ApiResult<Rule> {
        let dev = self.device_id.clone().unwrap_or_default();
        let trigger = self.trigger.unwrap_or_default();
        let app = self.app.as_deref().map(str::trim).filter(|a| !a.is_empty()).map(str::to_string);
        if trigger == Trigger::App && app.is_none() {
            return Err(ApiError::bad("Pick the app for this rule"));
        }
        let app = if trigger == Trigger::App { app } else { None };
        let id = match self.id.trim() {
            "" => match (&trigger, &app) {
                (Trigger::App, Some(a)) => format!("{dev}:app:{}", slug(a)),
                (Trigger::Call, _) => format!("{dev}:call"),
                _ => format!("{dev}:connect"),
            },
            s => s.to_string(),
        };
        let name = self.name.clone().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| dev.clone());
        Ok(Rule { id, name, enabled: self.enabled, trigger: Some(trigger), device_id: Some(dev), app })
    }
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
    if let Some(rs) = &b.rules {
        let uses = |t: Trigger| rs.iter().any(|r| r.device_id.is_some() && r.trigger == Some(t));
        let caps = ctx.caps();
        let has = |c: &str| caps.get(c).copied().unwrap_or(false);
        if uses(Trigger::Call) && !has("audio_switch_call") {
            return Err(ApiError::unsupported("Detecting calls (apps using the mic) isn't available on this computer"));
        }
        if uses(Trigger::App) && !has("audio_switch_app") {
            return Err(ApiError::unsupported("Per-app audio sessions aren't available on this computer"));
        }
    }
    let mut cfg = AutoSwitch::load(&ctx);
    cfg.apply(b.rules.as_deref(), b.ask)?;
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
    ctx.set_cap("audio_switch_call", false);
    ctx.set_cap("audio_switch_app", cfg!(windows));
    ctx.set_cap("mic_alerts", false);
    ctx.set_cap("audio_app_output", false);
    let c = ctx.clone();
    tokio::spawn(async move {
        let ok = blocking(|| Ok(platform::app_output_supported())).await.unwrap_or(false);
        c.set_cap("audio_app_output", ok);
        let calls = blocking(|| Ok(platform::capture_apps().is_ok())).await.unwrap_or(false);
        c.set_cap("audio_switch_call", calls);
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
        AutoSwitch { rules: enabled.iter().map(|id| Rule { id: (*id).into(), enabled: true, ..Default::default() }).collect(), ask }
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
        a.apply(Some(&[RuleIn { id: "pods".into(), enabled: true, ..Default::default() }]), Some(true)).unwrap();
        assert!(a.rules.iter().find(|r| r.id == "pods").unwrap().enabled);
        assert!(!a.rules.iter().find(|r| r.id == "spk").unwrap().enabled);
        assert!(a.ask);
        a.apply(None, None).unwrap();
        assert!(a.any_enabled());
    }

    fn sess(name: &str, app: &str) -> AudioSession {
        AudioSession { id: name.into(), name: name.into(), app: app.into(), pid: 1, volume: 1.0, muted: false, output: None }
    }

    #[test]
    fn custom_rules_apply_and_match() {
        let mut a = AutoSwitch::default();
        a.learn(&[dev("spk", true), dev("pods", false)]);
        let call = RuleIn { id: String::new(), enabled: true, name: Some("Pods".into()), trigger: Some(Trigger::Call), device_id: Some("pods".into()), app: Some("ignored".into()) };
        let app = RuleIn { id: String::new(), enabled: true, name: None, trigger: Some(Trigger::App), device_id: Some("spk".into()), app: Some("Discord.exe".into()) };
        a.apply(Some(&[call.clone(), app, RuleIn { id: "pods".into(), enabled: true, ..Default::default() }]), None).unwrap();
        let ids: Vec<&str> = a.rules.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids, vec!["spk", "pods", "pods:call", "spk:app:discord"]);
        let c = &a.rules[2];
        assert_eq!((c.trig(), c.device(), c.app.as_deref(), c.name.as_str()), (Trigger::Call, "pods", None, "Pods"));
        // Learning keeps custom rules apart from the learned per-device ones.
        // (custom rules pick up the device's current name).
        assert!(a.learn(&[dev("pods", false)]));
        assert!(!a.learn(&[dev("pods", false)]));
        assert_eq!(a.rules[2].name, "pods name");
        assert_eq!(a.rules.len(), 4);
        // Re-PUT without customs deletes them; app rules need an app.
        a.apply(Some(&[call]), None).unwrap();
        assert_eq!(a.rules.len(), 3);
        let bad = RuleIn { trigger: Some(Trigger::App), device_id: Some("spk".into()), ..Default::default() };
        assert!(a.apply(Some(&[bad]), None).is_err());
        // Serialized: learned rules keep the old shape.
        let v = serde_json::to_value(&a.rules).unwrap();
        assert_eq!(v[0], json!({ "id": "spk", "name": "spk name", "enabled": false }));
        assert_eq!(v[2]["trigger"], "call");

        assert!(app_matches(&sess("Discord", "Discord.exe"), "discord"));
        assert!(app_matches(&sess("Spotify Premium", "Spotify.exe"), "Spotify.exe"));
        assert!(app_matches(&sess("Spotify Premium", "Spotify.exe"), "spotify-premium"));
        assert!(!app_matches(&sess("System sounds", "system"), "system"));
        assert!(!app_matches(&sess("Discord", "Discord.exe"), ""));
        assert!(is_call_app("ms-teams.exe") && is_call_app("Zoom.exe") && is_call_app("chrome.exe"));
        assert!(!is_call_app("obs64.exe") && !is_call_app("alwayson.exe"));
    }

    fn custom(id: &str, trigger: Trigger, device: &str, app: Option<&str>) -> Rule {
        Rule { id: id.into(), name: device.into(), enabled: true, trigger: Some(trigger), device_id: Some(device.into()), app: app.map(Into::into) }
    }

    #[test]
    fn call_and_app_triggers() {
        let c = AutoSwitch { rules: vec![custom("pods:call", Trigger::Call, "pods", None), custom("hdmi:app", Trigger::App, "hdmi", Some("Steam"))], ask: false };
        let devs = |def: &str| vec![dev("spk", def == "spk"), dev("pods", def == "pods"), dev("hdmi", def == "hdmi")];
        let teams = vec!["ms-teams.exe".to_string()];
        let none: Vec<String> = vec![];
        let mut s = TriggerSwitcher::default();
        assert!(s.observe(&devs("spk"), &Signals { calls: &none, sessions: &[] }, &c).is_empty());
        let d = s.observe(&devs("spk"), &Signals { calls: &teams, sessions: &[] }, &c);
        assert_eq!(d, vec![Decision::Switch { id: "pods".into(), name: "pods name".into(), back: false }]);
        // Still in the call: nothing more.
        assert!(s.observe(&devs("pods"), &Signals { calls: &teams, sessions: &[] }, &c).is_empty());
        // Call over → back to the speakers.
        let d = s.observe(&devs("pods"), &Signals { calls: &none, sessions: &[] }, &c);
        assert_eq!(d, vec![Decision::Switch { id: "spk".into(), name: "spk name".into(), back: true }]);

        // App trigger; the user moves the output by hand meanwhile → no return.
        let steam = vec![sess("Steam", "steam.exe")];
        let d = s.observe(&devs("spk"), &Signals { calls: &none, sessions: &steam }, &c);
        assert_eq!(d, vec![Decision::Switch { id: "hdmi".into(), name: "hdmi name".into(), back: false }]);
        assert!(s.observe(&devs("pods"), &Signals { calls: &none, sessions: &[] }, &c).is_empty());

        // Ask mode: one prompt per start, never a return.
        let ask = AutoSwitch { ask: true, ..c.clone() };
        let mut s = TriggerSwitcher::default();
        let d = s.observe(&devs("spk"), &Signals { calls: &teams, sessions: &[sess("Microsoft Teams", "ms-teams.exe")] }, &ask);
        assert_eq!(d, vec![Decision::AskFor { id: "pods".into(), name: "pods name".into(), why: "A call started in Microsoft Teams".into() }]);
        assert!(s.observe(&devs("spk"), &Signals { calls: &teams, sessions: &[] }, &ask).is_empty());
        assert!(s.observe(&devs("spk"), &Signals { calls: &none, sessions: &[] }, &ask).is_empty());

        // Target device not connected → rule doesn't fire.
        let mut s = TriggerSwitcher::default();
        assert!(s.observe(&[dev("spk", true)], &Signals { calls: &teams, sessions: &[] }, &c).is_empty());
    }
}
