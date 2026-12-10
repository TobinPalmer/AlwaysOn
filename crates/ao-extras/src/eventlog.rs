//! Event log for automation backtests: app starts/exits, window focus, idle/active and
//! network / VPN / Bluetooth / power connection changes, derived from hub topics. A persisted
//! ring (`<data>/extras/event_log.json`, 30 days / 20 000 events); `GET /automations/events`.
use ao_core::{now_ms, ApiResult, Ctx};
use axum::extract::Query;
use axum::Json;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeSet, VecDeque};
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;

const KEEP_MS: i64 = 30 * 86_400_000;
const KEEP_N: usize = 20_000;
/// No input for this long = idle; input again (idle_s below ACTIVE_BELOW_S) = active.
pub const IDLE_AFTER_S: u64 = 300;
pub const ACTIVE_BELOW_S: u64 = 30;
pub const KINDS: [&str; 7] = ["app", "focus", "idle", "network", "vpn", "bluetooth", "power"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LogEvent {
    pub ts: i64,
    /// `app` | `focus` | `idle` | `network` | `vpn` | `bluetooth` | `power`
    pub kind: String,
    /// app: `start`/`exit`; focus: `focus`; idle: `idle`/`active`; network/vpn/bluetooth:
    /// `connected`/`disconnected`; power: `plugged`/`unplugged`.
    pub event: String,
    /// App / exe name, Wi-Fi SSID or interface, VPN server, Bluetooth device ("" when unknown).
    #[serde(default)]
    pub name: String,
    /// Window title (focus), idle seconds (idle), location (vpn)…
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

fn ev(ts: i64, kind: &str, event: &str, name: &str, detail: Option<String>) -> LogEvent {
    LogEvent { ts, kind: kind.into(), event: event.into(), name: name.into(), detail }
}

/// Last-seen state per source, so each topic update turns into edge events only.
#[derive(Default)]
pub struct Watch {
    focus: Option<String>,
    idle: Option<bool>,
    net: Option<(bool, String)>,
    vpn: Option<bool>,
    bt: Option<BTreeSet<String>>,
    plugged: Option<bool>,
}

impl Watch {
    /// Turn one hub message into log events (pure; first sight of a topic only records state).
    pub fn feed(&mut self, topic: &str, d: &Value, ts: i64) -> Vec<LogEvent> {
        let mut out = vec![];
        match topic {
            "process" => {
                let e = d["event"].as_str().unwrap_or("");
                if e == "start" || e == "exit" {
                    out.push(ev(ts, "app", e, d["name"].as_str().unwrap_or(""), None));
                }
            }
            "windows" => {
                let f = d["windows"].as_array().and_then(|a| a.iter().find(|w| w["focused"].as_bool() == Some(true)));
                let app = f.and_then(|w| w["app"].as_str().or(w["exe"].as_str())).unwrap_or("").to_string();
                if !app.is_empty() && self.focus.as_deref() != Some(&app) {
                    if self.focus.is_some() {
                        out.push(ev(ts, "focus", "focus", &app, f.and_then(|w| w["title"].as_str()).map(String::from)));
                    }
                    self.focus = Some(app);
                }
            }
            "system" => {
                if let Some(s) = d["idle_s"].as_u64() {
                    let now = match self.idle {
                        Some(true) => s >= ACTIVE_BELOW_S,
                        _ => s >= IDLE_AFTER_S,
                    };
                    if self.idle.is_some_and(|p| p != now) {
                        // stamp idle at when input actually stopped
                        let at = if now { ts - s as i64 * 1000 } else { ts };
                        out.push(ev(at, "idle", if now { "idle" } else { "active" }, "", now.then(|| s.to_string())));
                    }
                    self.idle = Some(now);
                }
                if let Some(p) = d["battery"]["plugged"].as_bool() {
                    if self.plugged.is_some_and(|x| x != p) {
                        out.push(ev(ts, "power", if p { "plugged" } else { "unplugged" }, "", None));
                    }
                    self.plugged = Some(p);
                }
            }
            "network" => {
                let online = d["online"].as_bool().unwrap_or(true);
                let name = d["wifi"]["ssid"].as_str().or(d["ssid"].as_str()).or(d["default_interface"].as_str()).unwrap_or("").to_string();
                let cur = (online, if online { name } else { String::new() });
                if let Some(prev) = &self.net {
                    if *prev != cur {
                        if prev.0 && (!cur.0 || prev.1 != cur.1) {
                            out.push(ev(ts, "network", "disconnected", &prev.1, None));
                        }
                        if cur.0 {
                            out.push(ev(ts, "network", "connected", &cur.1, None));
                        }
                    }
                }
                self.net = Some(cur);
            }
            "vpn" => {
                if let Some(c) = d["connected"].as_bool() {
                    if self.vpn.is_some_and(|p| p != c) {
                        let loc = d["location"].as_str().or(d["city"].as_str()).map(String::from);
                        out.push(ev(ts, "vpn", if c { "connected" } else { "disconnected" }, d["name"].as_str().unwrap_or(""), if c { loc } else { None }));
                    }
                    self.vpn = Some(c);
                }
            }
            "bluetooth" => {
                if let Some(a) = d["devices"].as_array() {
                    let cur: BTreeSet<String> = a.iter().filter(|x| x["connected"].as_bool() == Some(true)).filter_map(|x| x["name"].as_str().map(String::from)).collect();
                    if let Some(prev) = &self.bt {
                        out.extend(cur.difference(prev).map(|n| ev(ts, "bluetooth", "connected", n, None)));
                        out.extend(prev.difference(&cur).map(|n| ev(ts, "bluetooth", "disconnected", n, None)));
                    }
                    self.bt = Some(cur);
                }
            }
            _ => {}
        }
        out
    }
}

struct St {
    events: Mutex<VecDeque<LogEvent>>,
    file: PathBuf,
    dirty: Mutex<bool>,
}

static STATE: OnceLock<St> = OnceLock::new();

fn push(s: &St, e: LogEvent) {
    let mut q = s.events.lock();
    q.push_back(e);
    let cutoff = now_ms() - KEEP_MS;
    while q.len() > KEEP_N || q.front().is_some_and(|x| x.ts < cutoff) {
        q.pop_front();
    }
    *s.dirty.lock() = true;
}

fn save(s: &St) {
    if !std::mem::take(&mut *s.dirty.lock()) {
        return;
    }
    let v: Vec<LogEvent> = s.events.lock().iter().cloned().collect();
    if let Err(e) = crate::steps::save_json(&s.file, &v) {
        tracing::warn!("event log: save failed: {e}");
    }
}

/// Filter for `GET /automations/events`: newest `limit` matching events, oldest first.
pub fn query<'a>(events: impl DoubleEndedIterator<Item = &'a LogEvent>, since: i64, until: i64, kinds: &[&str], limit: usize) -> Vec<LogEvent> {
    let mut v: Vec<LogEvent> = events.rev().filter(|e| e.ts > since && e.ts <= until && (kinds.is_empty() || kinds.contains(&e.kind.as_str()))).take(limit).cloned().collect();
    v.reverse();
    v
}

#[derive(Deserialize)]
pub struct EventsQ {
    since: Option<i64>,
    until: Option<i64>,
    /// comma-separated kinds
    kind: Option<String>,
    limit: Option<usize>,
}

/// `GET /automations/events?since=&until=&kind=app,focus&limit=` → `{events, kinds, oldest_ms}`.
pub async fn h_events(Query(q): Query<EventsQ>) -> ApiResult<Json<Value>> {
    let s = STATE.get().ok_or_else(|| ao_core::ApiError::unsupported("event log not started"))?;
    let kinds: Vec<&str> = q.kind.as_deref().unwrap_or("").split(',').map(str::trim).filter(|k| !k.is_empty()).collect();
    if let Some(bad) = kinds.iter().find(|k| !KINDS.contains(k)) {
        return Err(ao_core::ApiError::bad(format!("unknown kind {bad} (kinds: {})", KINDS.join(", "))));
    }
    let q2 = s.events.lock();
    let events = query(q2.iter(), q.since.unwrap_or(0), q.until.unwrap_or(i64::MAX), &kinds, q.limit.unwrap_or(1000).clamp(1, 5000));
    Ok(Json(json!({"events": events, "kinds": KINDS, "oldest_ms": q2.front().map(|e| e.ts)})))
}

pub fn start(ctx: &Ctx) {
    let file = ctx.paths().sub("extras").join("event_log.json");
    let mut list: VecDeque<LogEvent> = std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    let cutoff = now_ms() - KEEP_MS;
    list.retain(|e| e.ts >= cutoff);
    if STATE.set(St { events: Mutex::new(list), file, dirty: Mutex::new(false) }).is_err() {
        return;
    }
    ctx.set_cap("automation_events", true);
    let ctx2 = ctx.clone();
    tokio::spawn(async move {
        let mut rx = ctx2.hub().subscribe();
        let mut w = Watch::default();
        let mut tick = tokio::time::interval(Duration::from_secs(60));
        loop {
            tokio::select! {
                r = rx.recv() => match r {
                    Ok(e) => {
                        if let Some(s) = STATE.get() {
                            for x in w.feed(&e.topic, &e.data, e.ts) {
                                push(s, x);
                            }
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(_) => return,
                },
                _ = tick.tick() => {
                    if let Some(s) = STATE.get() {
                        save(s);
                    }
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edges() {
        let mut w = Watch::default();
        // first sight records state only
        assert!(w.feed("system", &json!({"idle_s": 10, "battery": {"plugged": true}}), 1_000_000).is_empty());
        assert!(w.feed("system", &json!({"idle_s": 299}), 1_001_000).is_empty());
        let e = w.feed("system", &json!({"idle_s": 400, "battery": {"plugged": false}}), 2_000_000);
        assert_eq!(e.len(), 2);
        assert_eq!((e[0].kind.as_str(), e[0].event.as_str(), e[0].ts), ("idle", "idle", 2_000_000 - 400_000));
        assert_eq!(e[1].event, "unplugged");
        // hysteresis: still idle at 40 s, active below 30 s
        assert!(w.feed("system", &json!({"idle_s": 40}), 2_100_000).is_empty());
        assert_eq!(w.feed("system", &json!({"idle_s": 2}), 2_200_000)[0].event, "active");

        assert!(w.feed("windows", &json!({"windows": [{"app": "Code", "focused": true}]}), 1).is_empty());
        assert!(w.feed("windows", &json!({"windows": [{"app": "Code", "focused": true}]}), 2).is_empty());
        let f = w.feed("windows", &json!({"windows": [{"app": "Code"}, {"app": "Steam", "title": "Library", "focused": true}]}), 3);
        assert_eq!((f[0].name.as_str(), f[0].detail.as_deref()), ("Steam", Some("Library")));

        assert_eq!(w.feed("process", &json!({"event": "start", "name": "vlc.exe"}), 4)[0].name, "vlc.exe");

        assert!(w.feed("network", &json!({"online": true, "wifi": {"ssid": "Home"}}), 5).is_empty());
        let n = w.feed("network", &json!({"online": true, "wifi": {"ssid": "Cafe"}}), 6);
        assert_eq!(n.iter().map(|x| (x.event.as_str(), x.name.as_str())).collect::<Vec<_>>(), vec![("disconnected", "Home"), ("connected", "Cafe")]);
        let n = w.feed("network", &json!({"online": false}), 7);
        assert_eq!(n.len(), 1);
        assert_eq!(n[0].event, "disconnected");

        assert!(w.feed("bluetooth", &json!({"devices": [{"name": "Buds", "connected": false}]}), 8).is_empty());
        let b = w.feed("bluetooth", &json!({"devices": [{"name": "Buds", "connected": true}]}), 9);
        assert_eq!((b[0].event.as_str(), b[0].name.as_str()), ("connected", "Buds"));

        assert!(w.feed("vpn", &json!({"connected": false}), 10).is_empty());
        let v = w.feed("vpn", &json!({"connected": true, "name": "IPVanish", "location": "Chicago"}), 11);
        assert_eq!(v[0].detail.as_deref(), Some("Chicago"));
    }

    #[test]
    fn query_filters() {
        let v: Vec<LogEvent> = (0..10).map(|i| ev(i * 10, if i % 2 == 0 { "app" } else { "idle" }, "start", "x", None)).collect();
        let q = query(v.iter(), 15, i64::MAX, &["app"], 2);
        assert_eq!(q.iter().map(|e| e.ts).collect::<Vec<_>>(), vec![60, 80]);
        assert_eq!(query(v.iter(), 0, 50, &[], 100).len(), 5);
    }
}
