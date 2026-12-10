//! Power page extras: wake info (+ the AlwaysOn wake timer), restart signals (pending reboot,
//! memory trend), long-running job detection (`GET /power/jobs`) and the Wake-on-LAN self-test.
use std::collections::HashMap;
use std::net::UdpSocket;
use std::time::{Duration, Instant};

use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::State;
use axum::routing::{get, post};
use axum::Json;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::platform::{self, RebootSys, WakeSys};
use crate::util::round;

const OWN_TIMER_LABEL: &str = "AlwaysOn wake timer";

static WAKE: Lazy<Mutex<Option<WakeSys>>> = Lazy::new(|| Mutex::new(None));
static REBOOT: Lazy<Mutex<Option<RebootSys>>> = Lazy::new(|| Mutex::new(None));
/// Our own armed wake timer (ms).
static OWN_TIMER: Mutex<Option<i64>> = Mutex::new(None);
/// Working set by process name when first seen (bytes) and the current top growers.
static MEM_BASE: Lazy<Mutex<HashMap<String, u64>>> = Lazy::new(|| Mutex::new(HashMap::new()));
static MEM_TOP: Lazy<Mutex<Vec<(String, f64)>>> = Lazy::new(|| Mutex::new(Vec::new()));

// ───────────────────────────── parsers ─────────────────────────────

/// `powercfg /query … RTCWAKE` → (AC index, DC index).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn parse_rtc_setting(text: &str) -> (Option<u32>, Option<u32>) {
    let mut ac = None;
    let mut dc = None;
    for l in text.lines() {
        let l = l.trim();
        let Some((k, v)) = l.rsplit_once(':') else { continue };
        let v = u32::from_str_radix(v.trim().trim_start_matches("0x"), 16).ok();
        if k.contains("Current AC Power Setting Index") {
            ac = v;
        } else if k.contains("Current DC Power Setting Index") {
            dc = v;
        }
    }
    (ac, dc)
}

/// `powercfg /devicequery wake_armed` → device names.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn parse_armed(text: &str) -> Vec<String> {
    text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.eq_ignore_ascii_case("NONE")).map(String::from).collect()
}

/// A JSON string or array of strings (PowerShell `ConvertTo-Json` of 0/1/n titles).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn parse_titles(text: &str) -> Vec<String> {
    let mut v: Vec<String> = match serde_json::from_str::<Value>(text.trim()) {
        Ok(Value::Array(a)) => a.into_iter().filter_map(|x| x.as_str().map(String::from)).collect(),
        Ok(Value::String(s)) => vec![s],
        _ => vec![],
    };
    v.retain(|s| !s.trim().is_empty());
    v.dedup();
    v
}

/// The first wake source in `powercfg /lastwake`: (type, detail lines).
pub fn parse_lastwake(text: &str) -> Option<(String, Vec<String>)> {
    let mut lines = text.lines().map(str::trim).skip_while(|l| !l.starts_with("Wake Source [0]"));
    lines.next()?;
    let mut kind = None;
    let mut rest = Vec::new();
    for l in lines {
        if l.starts_with("Wake Source [") || l.starts_with("Wake History [") || l.is_empty() {
            break;
        }
        if let Some(t) = l.strip_prefix("Type:") {
            kind = Some(t.trim().to_string());
        } else {
            rest.push(l.to_string());
        }
    }
    Some((kind?, rest))
}

fn field<'a>(lines: &'a [String], key: &str) -> Option<&'a str> {
    lines.iter().find_map(|l| l.strip_prefix(key)).map(str::trim).filter(|s| !s.is_empty())
}

/// Short owner name: `[SERVICE] \Device\…\svchost.exe (SystemEventsBroker)` → `SystemEventsBroker`,
/// `[PROCESS] \Device\…\foo.exe` → `foo.exe`.
fn owner_name(owner: &str) -> String {
    let o = owner.trim();
    if let (Some(a), true) = (o.rfind('('), o.ends_with(')')) {
        return o[a + 1..o.len() - 1].to_string();
    }
    let o = o.split_once(']').map(|(_, r)| r).unwrap_or(o).trim();
    o.rsplit(['\\', '/']).next().unwrap_or(o).to_string()
}

/// `… execute 'NT TASK\Microsoft\Windows\UpdateOrchestrator\Universal Orchestrator Start' scheduled task …`
/// → `UpdateOrchestrator · Universal Orchestrator Start`.
fn task_name(reason: &str) -> Option<String> {
    if !reason.contains("scheduled task") {
        return None;
    }
    let a = reason.find('\'')?;
    let b = reason[a + 1..].find('\'')? + a + 1;
    let path: Vec<&str> = reason[a + 1..b].split('\\').filter(|s| !s.is_empty()).collect();
    match path.as_slice() {
        [] => None,
        [one] => Some(one.to_string()),
        [.., folder, name] => Some(format!("{folder} · {name}")),
    }
}

pub fn timer_label(owner: &str, reason: &str) -> String {
    task_name(reason).unwrap_or_else(|| owner_name(owner))
}

/// Map a wake source (powercfg type + details, or the event log's WakeSourceText) to the UI enum.
pub fn classify_wake(kind: &str, details: &[String]) -> (&'static str, Option<String>) {
    let all = details.join(" ");
    let low = format!("{kind} {all}").to_ascii_lowercase();
    if low.contains("wake timer") || low.starts_with("timer") {
        let owner = field(details, "Owner:").unwrap_or("");
        if low.contains("alwayson") {
            return ("wake_timer", Some(OWN_TIMER_LABEL.into()));
        }
        let reason = field(details, "Owner Supplied Reason:").unwrap_or(&all);
        if let Some(t) = task_name(reason) {
            return ("scheduled_task", Some(t));
        }
        return ("wake_timer", (!owner.is_empty()).then(|| owner_name(owner)));
    }
    if low.contains("power button") || low.contains("sleep button") {
        return ("power_button", None);
    }
    if low.contains("lid") {
        return ("lid", None);
    }
    let name = field(details, "Friendly Name:")
        .or_else(|| field(details, "Description:"))
        .map(String::from)
        .or_else(|| {
            let t = all.trim().trim_start_matches("Device").trim_start_matches(" -").trim();
            (!t.is_empty()).then(|| t.to_string())
        });
    let n = name.as_deref().unwrap_or("").to_ascii_lowercase();
    let src = if n.contains("keyboard") {
        "keyboard"
    } else if n.contains("mouse") || n.contains("touchpad") || n.contains("pointing") {
        "mouse"
    } else if ["ethernet", "network", "gbe", "wi-fi", "wireless", "wlan", " lan", "controller family"].iter().any(|k| n.contains(k)) {
        "wol"
    } else if n.contains("usb") || n.contains("hub") || n.contains("composite") {
        "usb"
    } else {
        "unknown"
    };
    (src, name)
}

/// Least-squares slope of (ms, value) per day.
pub fn slope_per_day(pts: &[(i64, f64)]) -> Option<f64> {
    if pts.len() < 2 {
        return None;
    }
    let t0 = pts[0].0;
    let xs: Vec<f64> = pts.iter().map(|p| (p.0 - t0) as f64 / 86_400_000.0).collect();
    let n = pts.len() as f64;
    let mx = xs.iter().sum::<f64>() / n;
    let my = pts.iter().map(|p| p.1).sum::<f64>() / n;
    let (mut num, mut den) = (0.0, 0.0);
    for (x, p) in xs.iter().zip(pts) {
        num += (x - mx) * (p.1 - my);
        den += (x - mx) * (x - mx);
    }
    (den > 0.0).then(|| num / den)
}

// ───────────────────────────── wake info ─────────────────────────────

fn plugged() -> bool {
    crate::telemetry::latest().and_then(|s| s.battery.map(|b| b.plugged)).unwrap_or(true)
}

pub fn own_timer() -> Option<i64> {
    let mut g = OWN_TIMER.lock();
    if g.map(|t| t <= now_ms()).unwrap_or(false) {
        *g = None;
    }
    *g
}

/// Arm / disarm the AlwaysOn wake timer (validated by the caller).
pub fn arm_timer(at_ms: Option<i64>) -> Result<(), ApiError> {
    let resumes = platform::set_wake_timer(at_ms)?;
    if at_ms.is_some() && !resumes {
        let _ = platform::set_wake_timer(None);
        *OWN_TIMER.lock() = None;
        return Err(ApiError::unsupported("this PC can't wake from a timer (the firmware doesn't support it)"));
    }
    *OWN_TIMER.lock() = at_ms;
    Ok(())
}

pub fn validate_wake_at(at_ms: i64, after_ms: i64) -> Result<(), ApiError> {
    let now = now_ms();
    if at_ms < now.max(after_ms) + 60_000 || at_ms > now + 7 * 86_400_000 {
        return Err(ApiError::bad("Pick a wake time between 1 minute and 7 days from now"));
    }
    Ok(())
}

fn from_off(w: &WakeSys) -> bool {
    // Windows documents Wake-on-LAN from hybrid shutdown (Fast Startup on) for armed adapters;
    // wake from full S5 depends on the BIOS, which Windows can't read.
    w.nic.as_ref().map(|n| n.armed && n.magic != Some(false)).unwrap_or(false) && w.fast_startup == Some(true)
}

pub fn wake_json() -> Value {
    let g = WAKE.lock();
    let Some(w) = g.as_ref() else { return Value::Null };
    let now = now_ms();
    let last_wake = w.last_wake_event.as_ref().map(|(ts, text)| {
        let (src, detail) = w
            .last_wake_text
            .as_deref()
            .and_then(parse_lastwake)
            .map(|(k, d)| classify_wake(&k, &d))
            .filter(|(s, _)| *s != "unknown")
            .unwrap_or_else(|| classify_wake("", std::slice::from_ref(text)));
        json!({ "ts": ts, "source": src, "detail": detail })
    });
    let (ac, dc) = w.timers_allowed;
    let idx = if plugged() { ac } else { dc.or(ac) };
    let own = own_timer();
    let mut others: Vec<Value> = w
        .timers
        .iter()
        .filter(|t| t.at_ms > now && !t.owner.to_ascii_lowercase().contains("alwayson"))
        .map(|t| json!({ "at_ms": t.at_ms, "label": timer_label(&t.owner, &t.reason) }))
        .collect();
    others.sort_by_key(|v| v["at_ms"].as_i64());
    json!({
        "last_wake": last_wake,
        "last_sleep_ms": w.last_sleep_ms,
        "wol": {
            "supported": w.nic.as_ref().map(|n| n.magic != Some(false)).unwrap_or(false),
            "armed": w.nic.as_ref().map(|n| n.armed).unwrap_or(false),
            "iface": w.nic.as_ref().map(|n| n.iface.clone()),
            "mac": w.nic.as_ref().map(|n| n.mac.clone()),
            "from_off": from_off(w),
            "relay": null,
        },
        "timers_allowed": idx == Some(1),
        "timer": own.map(|t| json!({ "at_ms": t, "label": OWN_TIMER_LABEL })),
        "others": others,
    })
}

async fn refresh_wake() -> bool {
    let w = platform::wake_sys().await;
    let ok = w.is_some();
    *WAKE.lock() = w;
    ok
}

// ───────────────────────────── restart signals ─────────────────────────────

pub fn reboot_json() -> Value {
    match REBOOT.lock().as_ref() {
        Some(r) => json!({ "pending": !r.reasons.is_empty(), "reasons": r.reasons, "since_ms": r.since_ms, "updates": r.updates }),
        None => Value::Null,
    }
}

pub(crate) fn boot_ms() -> i64 {
    sysinfo::System::boot_time().map(crate::util::secs_to_ms).unwrap_or(0)
}

pub fn mem_trend_json() -> Value {
    let now = now_ms();
    let since = boot_ms().max(now - 7 * 86_400_000);
    let pts: Vec<(i64, f64)> = crate::telemetry::long_points(since).iter().map(|p| (p.ts, p.mem)).collect();
    let (Some(first), Some(last)) = (pts.first(), pts.last()) else { return Value::Null };
    if pts.len() < 6 || last.0 - first.0 < 6 * 3_600_000 {
        return Value::Null;
    }
    let Some(slope) = slope_per_day(&pts) else { return Value::Null };
    let now_pct = crate::telemetry::latest().map(|s| s.mem.percent).unwrap_or(last.1);
    let top: Vec<Value> = MEM_TOP.lock().iter().map(|(n, mb)| json!({ "name": n, "grew_mb": mb })).collect();
    json!({ "pct_per_day": round(slope, 2), "since_ms": first.0, "now_pct": round(now_pct, 1), "top": top })
}

fn update_mem_top() {
    let Ok(list) = crate::processes::snapshot() else { return };
    let mut cur: HashMap<String, u64> = HashMap::new();
    for p in &list {
        *cur.entry(p.name.clone()).or_default() += p.mem;
    }
    let mut base = MEM_BASE.lock();
    let mut grew: Vec<(String, f64)> = Vec::new();
    for (name, mem) in &cur {
        let b = *base.entry(name.clone()).or_insert(*mem);
        if *mem > b + 50 * 1_048_576 {
            grew.push((name.clone(), ((*mem - b) / 1_048_576) as f64));
        }
    }
    base.retain(|n, _| cur.contains_key(n));
    grew.sort_by(|a, b| b.1.total_cmp(&a.1));
    grew.truncate(3);
    *MEM_TOP.lock() = grew;
}

// ───────────────────────────── jobs ─────────────────────────────

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Job {
    pub id: String,
    pub kind: &'static str,
    pub app: String,
    pub title: String,
    pub detail: String,
    pub progress: Option<f64>,
    pub eta_s: Option<u64>,
}

/// (group id, kind, title, process names without extension, lower-case).
const JOB_RULES: &[(&str, &str, &str, &[&str])] = &[
    ("blender", "render", "Blender render", &["blender"]),
    ("c4d", "render", "Cinema 4D render", &["cinema 4d", "commandline"]),
    ("aftereffects", "render", "After Effects render", &["afterfx", "aerender"]),
    ("resolve", "render", "DaVinci Resolve render", &["resolve"]),
    ("premiere", "render", "Premiere Pro export", &["adobe premiere pro"]),
    ("mediaencoder", "encode", "Media Encoder export", &["adobe media encoder"]),
    ("houdini", "render", "Houdini render", &["hython", "husk", "mantra", "karma"]),
    ("maya", "render", "Maya render", &["render", "mayabatch"]),
    ("ffmpeg", "encode", "FFmpeg encode", &["ffmpeg"]),
    ("handbrake", "encode", "HandBrake encode", &["handbrake", "handbrakecli"]),
    ("cargo", "build", "Rust build", &["cargo", "rustc"]),
    ("msbuild", "build", "Visual Studio build", &["msbuild", "cl", "link", "vbcscompiler"]),
    ("unrealbuild", "build", "Unreal build", &["unrealbuildtool", "shadercompileworker"]),
    ("make", "build", "Build", &["make", "ninja", "cmake", "cc1plus", "cc1"]),
    ("steam", "download", "Steam download", &["steam", "steamservice"]),
    ("epic", "download", "Epic Games download", &["epicgameslauncher"]),
    ("battlenet", "download", "Battle.net download", &["battle.net", "agent"]),
    ("ea", "download", "EA app download", &["eadesktop", "eabackgroundservice"]),
    ("gog", "download", "GOG Galaxy download", &["galaxyclient"]),
    ("torrent", "download", "Torrent download", &["qbittorrent", "utorrent", "transmission-qt", "transmission-daemon"]),
    ("winupdate", "other", "Windows Update install", &["tiworker", "trustedinstaller", "mousocoreworker"]),
    ("installer", "other", "Installer", &["msiexec", "winget"]),
    ("archive", "other", "Archive extraction", &["7zg", "7z", "winrar"]),
];

#[derive(Default, Clone, Copy)]
struct JobStat {
    cpu: f64,
    gpu: f64,
    rx: u64,
    disk_w: u64,
}

fn stem(name: &str) -> String {
    let n = name.to_ascii_lowercase();
    n.strip_suffix(".exe").map(String::from).unwrap_or(n)
}

/// Pure: group process samples (name, cpu %, gpu %, net rx B/s, disk write B/s) into active jobs.
pub fn detect_jobs(samples: &[(String, f64, f64, u64, u64)]) -> Vec<Job> {
    let mut found: Vec<(usize, String, JobStat)> = Vec::new();
    for (name, cpu, gpu, rx, dw) in samples {
        let s = stem(name);
        let Some(i) = JOB_RULES.iter().position(|r| r.3.contains(&s.as_str())) else { continue };
        match found.iter_mut().find(|f| f.0 == i) {
            Some(f) => {
                f.2.cpu += cpu;
                f.2.gpu = f.2.gpu.max(*gpu);
                f.2.rx += rx;
                f.2.disk_w += dw;
                // Prefer the "main" app name (first in the rule) for display.
                if s == JOB_RULES[i].3[0] {
                    f.1 = name.clone();
                }
            }
            None => found.push((i, name.clone(), JobStat { cpu: *cpu, gpu: *gpu, rx: *rx, disk_w: *dw })),
        }
    }
    let mut jobs: Vec<Job> = found
        .into_iter()
        .filter_map(|(i, app, st)| {
            let (id, kind, title, _) = JOB_RULES[i];
            let active = if kind == "download" {
                st.rx >= 500_000 || st.disk_w >= 2_000_000
            } else {
                st.cpu >= 5.0 || st.gpu >= 15.0
            };
            if !active {
                return None;
            }
            let mb = |b: u64| format!("{:.1} MB/s", b as f64 / 1_000_000.0);
            let detail = if kind == "download" {
                if st.rx > 0 {
                    format!("Downloading {}", mb(st.rx))
                } else {
                    format!("Writing {} to disk", mb(st.disk_w))
                }
            } else if st.gpu >= 15.0 {
                format!("CPU {:.0}% · GPU {:.0}%", st.cpu, st.gpu)
            } else {
                format!("CPU {:.0}%", st.cpu)
            };
            Some(Job { id: format!("proc:{id}"), kind, app, title: title.into(), detail, progress: None, eta_s: None })
        })
        .collect();
    jobs.sort_by(|a, b| a.id.cmp(&b.id));
    jobs
}

pub fn jobs() -> Vec<Job> {
    let Ok(list) = crate::processes::snapshot() else { return vec![] };
    let samples: Vec<(String, f64, f64, u64, u64)> = list
        .iter()
        .map(|p| {
            let rx = crate::netextra::app_rates_for_pid(p.pid).map(|r| r.0).unwrap_or(0);
            (p.name.clone(), p.cpu, p.gpu.unwrap_or(0.0), rx, p.disk_write_bytes_s.unwrap_or(0))
        })
        .collect();
    detect_jobs(&samples)
}

/// Whether a process called `app` (case-insensitive, `.exe` optional) is running.
pub fn process_running(app: &str) -> bool {
    let want = stem(app);
    crate::telemetry::with_sys(|s| s.sys.processes().values().any(|p| stem(&p.name().to_string_lossy()) == want)).unwrap_or(true)
}

// ───────────────────────────── Wake-on-LAN self-test ─────────────────────────────

fn magic_packet(mac: &[u8; 6]) -> Vec<u8> {
    let mut p = vec![0xFFu8; 6];
    for _ in 0..16 {
        p.extend_from_slice(mac);
    }
    p
}

fn parse_mac(s: &str) -> Option<[u8; 6]> {
    let parts: Vec<u8> = s.split([':', '-']).filter_map(|h| u8::from_str_radix(h, 16).ok()).collect();
    parts.try_into().ok()
}

/// Send a magic packet for `mac` to the broadcast address and listen on UDP 9 for it.
/// Err = couldn't listen; Ok(None) = sent but not seen; Ok(Some(ms)) = seen after ms.
fn loopback_packet(mac: [u8; 6]) -> Result<Option<u64>, String> {
    let rx = UdpSocket::bind("0.0.0.0:9").map_err(|e| e.to_string())?;
    rx.set_read_timeout(Some(Duration::from_millis(300))).map_err(|e| e.to_string())?;
    let tx = UdpSocket::bind("0.0.0.0:0").map_err(|e| e.to_string())?;
    tx.set_broadcast(true).map_err(|e| e.to_string())?;
    let pkt = magic_packet(&mac);
    let t0 = Instant::now();
    tx.send_to(&pkt, "255.255.255.255:9").map_err(|e| e.to_string())?;
    let mut buf = [0u8; 256];
    while t0.elapsed() < Duration::from_millis(1500) {
        if let Ok((n, _)) = rx.recv_from(&mut buf) {
            if buf[..n].windows(pkt.len()).any(|w| w == pkt.as_slice()) {
                return Ok(Some(t0.elapsed().as_millis() as u64));
            }
        }
    }
    Ok(None)
}

#[derive(Serialize)]
struct Check {
    id: &'static str,
    label: &'static str,
    ok: Option<bool>,
    detail: String,
}

pub async fn wol_test() -> Result<Value, ApiError> {
    let w = platform::wake_sys().await.ok_or_else(|| ApiError::unsupported("Wake-on-LAN checks aren't available on this OS"))?;
    *WAKE.lock() = Some(w.clone());
    let mut checks = Vec::new();
    let Some(nic) = w.nic.clone() else {
        checks.push(Check {
            id: "nic",
            label: "Adapter listens for magic packets",
            ok: Some(false),
            detail: "No wired Ethernet adapter found. Wake-on-LAN needs one (or a USB/dock adapter that supports it).".into(),
        });
        return Ok(json!({ "ok": false, "checks": checks, "packet": null, "ts": now_ms() }));
    };
    checks.push(Check {
        id: "nic",
        label: "Adapter listens for magic packets",
        ok: nic.magic,
        detail: match nic.magic {
            Some(true) => format!("{} · “Wake on Magic Packet” is on", nic.iface),
            Some(false) => format!("{} · “Wake on Magic Packet” is off in the adapter's Power Management settings", nic.iface),
            None => format!("{} · the driver doesn't report its magic-packet setting", nic.iface),
        },
    });
    checks.push(Check {
        id: "armed",
        label: "Windows lets it wake the PC",
        ok: Some(nic.armed),
        detail: if nic.armed {
            "Armed (powercfg /devicequery wake_armed)".into()
        } else {
            "Not armed: Device Manager → adapter → Power Management → “Allow this device to wake the computer”".into()
        },
    });
    checks.push(Check {
        id: "fast_startup",
        label: "Fast Startup",
        ok: match w.fast_startup {
            Some(false) => Some(true),
            _ => None,
        },
        detail: match w.fast_startup {
            Some(true) => "On. Windows supports waking from this hybrid shutdown, but some boards ignore magic packets after Shut Down with it on.".into(),
            Some(false) => "Off. Waking from Shut Down depends only on the BIOS.".into(),
            None => "Unknown".into(),
        },
    });
    checks.push(Check {
        id: "from_off",
        label: "Wakes from Shut Down",
        ok: None,
        detail: "Windows can't read the BIOS setting (often “Power On by PCI-E”). Test it once from your phone.".into(),
    });
    checks.push(Check { id: "relay", label: "Relay reachable", ok: None, detail: "No relay set up. Your phone sends packets directly when it's on the same network.".into() });
    let packet = match parse_mac(&nic.mac) {
        Some(mac) => {
            let r = crate::util::blocking(move || Ok(loopback_packet(mac))).await?;
            match r {
                Ok(seen) => {
                    checks.push(Check {
                        id: "packet",
                        label: "Test packet arrived",
                        ok: seen.map(|_| true),
                        detail: match seen {
                            Some(ms) => format!("Broadcast to {} and received on UDP 9 in {ms} ms", nic.mac),
                            None => "Sent, but it didn't loop back to this PC. That doesn't rule out Wake-on-LAN; test it from your phone.".into(),
                        },
                    });
                    json!({ "sent_via": "this PC (broadcast)", "received": seen.is_some(), "ms": seen })
                }
                Err(e) => {
                    checks.push(Check { id: "packet", label: "Test packet arrived", ok: None, detail: format!("Couldn't listen on UDP 9: {e}") });
                    Value::Null
                }
            }
        }
        None => Value::Null,
    };
    let ok = checks.iter().all(|c| c.ok != Some(false));
    Ok(json!({ "ok": ok, "checks": checks, "packet": packet, "ts": now_ms() }))
}

// ───────────────────────────── HTTP ─────────────────────────────

#[derive(Deserialize)]
struct WakeTimerBody {
    at_ms: Option<i64>,
}

pub async fn set_timer(ctx: &Ctx, at_ms: Option<i64>) -> Result<Value, ApiError> {
    if let Some(t) = at_ms {
        validate_wake_at(t, 0)?;
    }
    arm_timer(at_ms)?;
    match at_ms {
        Some(t) => ctx.timeline().info("power", format!("Wake timer set for {}", crate::util::fmt_local(t))),
        None => ctx.timeline().info("power", "Wake timer cleared"),
    }
    Ok(crate::power::publish(ctx))
}

async fn post_wake_timer(State(ctx): State<Ctx>, Json(b): Json<WakeTimerBody>) -> ApiResult<Json<Value>> {
    Ok(Json(set_timer(&ctx, b.at_ms).await?))
}

async fn get_wake() -> ApiResult<Json<Value>> {
    if !refresh_wake().await {
        return Err(ApiError::unsupported("wake info on this OS"));
    }
    Ok(Json(wake_json()))
}

async fn get_jobs() -> ApiResult<Json<Value>> {
    let v = crate::util::blocking(|| Ok(jobs())).await?;
    Ok(Json(json!({ "jobs": v })))
}

async fn post_wol_test() -> ApiResult<Json<Value>> {
    Ok(Json(wol_test().await?))
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/power/wake", get(get_wake))
        .route("/power/wake-timer", post(post_wake_timer))
        .route("/power/jobs", get(get_jobs))
        .route("/power/wol/test", post(post_wol_test))
}

pub fn start(ctx: &Ctx) {
    ctx.set_cap("power_wake", cfg!(windows) || (cfg!(target_os = "linux") && std::path::Path::new("/sys/class/rtc/rtc0/wakealarm").exists()));
    ctx.actions().register(
        ao_core::actions::spec("power.wake_timer", "Set a wake timer (wakes the PC from sleep/hibernate)")
            .args(json!({ "at_ms": "number|null: when to wake (1 min to 7 days ahead); null clears it" })),
        |ctx, v| async move {
            let b: WakeTimerBody = crate::util::args(v)?;
            set_timer(&ctx, b.at_ms).await
        },
    );
    let c = ctx.clone();
    tokio::spawn(async move {
        let mut tick: u64 = 0;
        loop {
            let before = (wake_json(), reboot_json(), MEM_TOP.lock().clone());
            if !refresh_wake().await && tick == 0 {
                c.set_cap("power_wake", false);
            }
            if tick.is_multiple_of(6) {
                let r = platform::reboot_pending().await;
                *REBOOT.lock() = r;
            }
            let _ = tokio::task::spawn_blocking(update_mem_top).await;
            if before != (wake_json(), reboot_json(), MEM_TOP.lock().clone()) {
                crate::power::publish(&c);
            }
            tick += 1;
            tokio::time::sleep(Duration::from_secs(300)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const LASTWAKE_DEV: &str = "Wake History Count - 1\r\nWake History [0]\r\n  Wake Source Count - 1\r\n  Wake Source [0]\r\n    Type: Device\r\n    Instance Path: HID\\VID_0B05&PID_19B6&MI_00\\7&1a2b\r\n    Friendly Name: HID Keyboard Device\r\n    Description: HID Keyboard Device\r\n    Manufacturer: (Standard keyboards)\r\n";
    const LASTWAKE_TIMER: &str = "Wake History Count - 1\nWake History [0]\n  Wake Source Count - 1\n  Wake Source [0]\n    Type: Wake Timer\n    Owner: [SERVICE] \\Device\\HarddiskVolume3\\Windows\\System32\\svchost.exe (SystemEventsBroker)\n    Owner Supplied Reason: Windows will execute 'NT TASK\\Microsoft\\Windows\\UpdateOrchestrator\\Universal Orchestrator Start' scheduled task that requested waking the computer.\n";

    #[test]
    fn lastwake() {
        let (k, d) = parse_lastwake(LASTWAKE_DEV).unwrap();
        assert_eq!(k, "Device");
        assert_eq!(classify_wake(&k, &d), ("keyboard", Some("HID Keyboard Device".into())));
        let (k, d) = parse_lastwake(LASTWAKE_TIMER).unwrap();
        assert_eq!(classify_wake(&k, &d), ("scheduled_task", Some("UpdateOrchestrator · Universal Orchestrator Start".into())));
        let pb = "Wake History Count - 1\nWake History [0]\n  Wake Source Count - 1\n  Wake Source [0]\n    Type: Fixed Feature\n    Power Button\n";
        let (k, d) = parse_lastwake(pb).unwrap();
        assert_eq!(classify_wake(&k, &d).0, "power_button");
        assert!(parse_lastwake("Wake History Count - 0\n").is_none());
        // Event-log WakeSourceText fallback.
        assert_eq!(classify_wake("", &["Device -Intel(R) Ethernet Connection I219-V".into()]).0, "wol");
        assert_eq!(classify_wake("", &["Device -USB Composite Device".into()]).0, "usb");
        assert_eq!(classify_wake("", &["Unknown".into()]).0, "unknown");
    }

    #[test]
    fn powercfg_bits() {
        let rtc = "    Power Setting GUID: bd3b718a-0680-4d9d-8ab2-e1d2b4ac806d  (Allow wake timers)\r\n      Possible Setting Index: 000\r\n    Current AC Power Setting Index: 0x00000001\r\n    Current DC Power Setting Index: 0x00000002\r\n";
        assert_eq!(parse_rtc_setting(rtc), (Some(1), Some(2)));
        assert_eq!(parse_armed("HID Keyboard Device\r\nRealtek PCIe GbE Family Controller\r\n\r\n"), vec!["HID Keyboard Device", "Realtek PCIe GbE Family Controller"]);
        assert!(parse_armed("NONE\r\n").is_empty());
        assert_eq!(parse_titles("\"KB1\""), vec!["KB1"]);
        assert_eq!(parse_titles("[\"KB1\",\"KB2\"]"), vec!["KB1", "KB2"]);
        assert!(parse_titles("").is_empty());
        assert_eq!(timer_label("[PROCESS] \\Device\\HarddiskVolume3\\Apps\\backup.exe", ""), "backup.exe");
        assert_eq!(timer_label("[SERVICE] \\Device\\X\\svchost.exe (SystemEventsBroker)", "nothing"), "SystemEventsBroker");
    }

    #[test]
    fn slope() {
        let pts: Vec<(i64, f64)> = (0..10).map(|i| (i * 8_640_000, 50.0 + i as f64 * 0.4)).collect();
        assert!((slope_per_day(&pts).unwrap() - 4.0).abs() < 1e-9);
        assert!(slope_per_day(&pts[..1]).is_none());
    }

    #[test]
    fn job_detection() {
        let s = |n: &str, cpu: f64, gpu: f64, rx: u64, dw: u64| (n.to_string(), cpu, gpu, rx, dw);
        let jobs = detect_jobs(&[
            s("rustc.exe", 20.0, 0.0, 0, 0),
            s("cargo.exe", 1.0, 0.0, 0, 0),
            s("rustc.exe", 15.0, 0.0, 0, 0),
            s("blender.exe", 2.0, 90.0, 0, 0),
            s("steam.exe", 1.0, 0.0, 12_000_000, 0),
            s("ffmpeg", 1.0, 0.0, 0, 0),
            s("chrome.exe", 50.0, 10.0, 9_000_000, 0),
        ]);
        let ids: Vec<&str> = jobs.iter().map(|j| j.id.as_str()).collect();
        assert_eq!(ids, ["proc:blender", "proc:cargo", "proc:steam"]);
        assert_eq!(jobs[1].app, "cargo.exe");
        assert_eq!(jobs[1].detail, "CPU 36%");
        assert_eq!(jobs[0].kind, "render");
        assert_eq!(jobs[2].detail, "Downloading 12.0 MB/s");
    }

    #[test]
    fn magic() {
        let mac = parse_mac("3C:7C:3F:A1:5E:09").unwrap();
        let p = magic_packet(&mac);
        assert_eq!(p.len(), 102);
        assert_eq!(&p[6..12], &mac);
        assert!(parse_mac("3C-7C-3F-A1-5E").is_none());
    }
}
