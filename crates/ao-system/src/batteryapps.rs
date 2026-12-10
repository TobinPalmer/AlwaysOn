//! Per-app battery use while unplugged (`GET /battery/apps`).
//!
//! Windows' own per-app battery numbers live in the SRUM database (admin-only ESE file), so this is
//! the agent's own estimate: while the PC runs on battery, every process tick adds each app's
//! activity (CPU % + weighted GPU %) × time, and the foreground app's time; the battery's discharge
//! rate is integrated into the drained Wh. At read time the idle floor (the lowest discharge rate
//! seen — screen, Wi-Fi, the OS) becomes `other_pct` and the rest is split by activity share.
//! The latest session is kept (persisted) after plugging back in.
use std::collections::HashMap;
use std::path::PathBuf;

use ao_core::{ApiResult, Ctx, ModRouter};
use axum::routing::get;
use axum::Json;
use once_cell::sync::{Lazy, OnceCell};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::processes::ProcInfo;
use crate::util::{load_json, round, save_json};

/// Ticks further apart than this aren't attributed (sleep, agent paused).
const MAX_GAP_MS: i64 = 60_000;
/// A persisted live session older than this at startup is treated as ended.
const STALE_MS: i64 = 10 * 60_000;
/// GPU % counts heavier than CPU % (a busy dGPU draws far more than a busy core).
const GPU_WEIGHT: f64 = 1.5;
const SAVE_EVERY_MS: i64 = 60_000;
const MAX_APPS: usize = 8;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
struct AppAcc {
    exe: String,
    name: String,
    /// Activity-seconds (CPU % + GPU_WEIGHT × GPU %) × s.
    weight: f64,
    fg_ms: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Session {
    from_ms: i64,
    to_ms: i64,
    live: bool,
    start_pct: f64,
    end_pct: f64,
    full_wh: Option<f64>,
    /// Integrated discharge (Wh).
    energy_wh: f64,
    /// Lowest discharge rate seen (W).
    floor_w: Option<f64>,
    apps: HashMap<String, AppAcc>,
}

#[derive(Default)]
struct State {
    cur: Option<Session>,
    last_ts: Option<i64>,
    last_save: i64,
}

static STATE: Lazy<Mutex<State>> = Lazy::new(Default::default);
static PATH: OnceCell<PathBuf> = OnceCell::new();

fn is_idle_proc(p: &ProcInfo) -> bool {
    p.pid == 0 || matches!(p.name.to_ascii_lowercase().as_str(), "system idle process" | "idle" | "[idle]")
}

fn display_name(p: &ProcInfo) -> String {
    p.description
        .clone()
        .filter(|d| !d.trim().is_empty())
        .unwrap_or_else(|| p.name.trim_end_matches(".exe").trim_end_matches(".EXE").to_string())
}

/// Called with every process snapshot (the telemetry loop's process tick).
pub fn record(ts: i64, list: &[ProcInfo]) {
    let Some(b) = crate::telemetry::latest().and_then(|s| s.battery) else { return };
    let fg = crate::platform::foreground_pid();
    let mut st = STATE.lock();
    let dt = st.last_ts.map(|t| ts - t).unwrap_or(0);
    st.last_ts = Some(ts);
    if b.plugged {
        if let Some(s) = st.cur.as_mut().filter(|s| s.live) {
            s.live = false;
            s.to_ms = ts;
            s.end_pct = b.percent;
            let snap = s.clone();
            drop(st);
            persist(&snap);
        }
        return;
    }
    let live = st.cur.as_ref().is_some_and(|s| s.live);
    if !live {
        st.cur = Some(Session {
            from_ms: ts,
            to_ms: ts,
            live: true,
            start_pct: b.percent,
            end_pct: b.percent,
            full_wh: b.full_wh,
            ..Default::default()
        });
    }
    let Some(s) = st.cur.as_mut() else { return };
    s.to_ms = ts;
    s.end_pct = b.percent;
    if s.full_wh.is_none() {
        s.full_wh = b.full_wh;
    }
    if (1..=MAX_GAP_MS).contains(&dt) {
        accumulate(s, dt, b.power_w, list, fg);
    }
    if ts - st.last_save >= SAVE_EVERY_MS {
        st.last_save = ts;
        let snap = st.cur.clone();
        drop(st);
        if let Some(snap) = snap {
            persist(&snap);
        }
    }
}

fn accumulate(s: &mut Session, dt_ms: i64, power_w: Option<f64>, list: &[ProcInfo], fg: Option<u32>) {
    let dt_s = dt_ms as f64 / 1000.0;
    if let Some(w) = power_w.filter(|w| *w > 0.5) {
        s.energy_wh += w * dt_s / 3600.0;
        s.floor_w = Some(s.floor_w.map_or(w, |f| f.min(w)));
    }
    for p in list.iter().filter(|p| !is_idle_proc(p)) {
        let act = p.cpu.max(0.0) + GPU_WEIGHT * p.gpu.unwrap_or(0.0).max(0.0);
        let is_fg = fg == Some(p.pid);
        if act <= 0.0 && !is_fg {
            continue;
        }
        let a = s.apps.entry(p.name.to_ascii_lowercase()).or_insert_with(|| AppAcc {
            exe: p.name.clone(),
            name: display_name(p),
            ..Default::default()
        });
        a.weight += act * dt_s;
        if is_fg {
            a.fg_ms += dt_ms;
        }
    }
}

fn persist(s: &Session) {
    if let Some(p) = PATH.get() {
        save_json(p, s);
    }
}

/// The `GET /battery/apps` body for a session.
fn report(s: &Session) -> Value {
    let hours = ((s.to_ms - s.from_ms) as f64 / 3_600_000.0).max(0.0);
    let by_pct = s.full_wh.map(|f| (s.start_pct - s.end_pct).max(0.0) * f / 100.0);
    let drained = if s.energy_wh > 0.05 { s.energy_wh } else { by_pct.unwrap_or(0.0) };
    let avg_w = (hours > 0.0 && drained > 0.0).then(|| drained / hours);
    // The idle floor's share of the average draw is "other" (screen, Wi-Fi, the OS).
    let floor_share = match (s.floor_w, avg_w) {
        (Some(f), Some(a)) if a > 0.0 => (f / a).clamp(0.1, 0.9),
        _ => 0.3,
    };
    let total: f64 = s.apps.values().map(|a| a.weight).sum();
    let mut apps: Vec<&AppAcc> = s.apps.values().filter(|a| a.weight > 0.0).collect();
    apps.sort_by(|a, b| b.weight.total_cmp(&a.weight));
    let rows: Vec<Value> = if total > 0.0 {
        apps.iter()
            .map(|a| (a, (1.0 - floor_share) * a.weight / total * 100.0))
            .filter(|(_, pct)| *pct >= 1.0)
            .take(MAX_APPS)
            .map(|(a, pct)| {
                json!({
                    "exe": a.exe,
                    "name": a.name,
                    "share_pct": pct.round(),
                    "wh": round(drained * pct / 100.0, 1),
                    "fg_min": a.fg_ms / 60_000,
                })
            })
            .collect()
    } else {
        vec![]
    };
    let listed: f64 = rows.iter().filter_map(|r| r["share_pct"].as_f64()).sum();
    json!({
        "session": {
            "from_ms": s.from_ms,
            "to_ms": s.to_ms,
            "live": s.live,
            "start_pct": s.start_pct.round(),
            "end_pct": s.end_pct.round(),
            "drained_wh": round(drained, 1),
            "avg_w": avg_w.map(|w| round(w, 1)),
        },
        "apps": rows,
        "other_pct": (100.0 - listed).max(0.0),
        "estimated": true,
    })
}

async fn get_apps() -> ApiResult<Json<Value>> {
    let cur = STATE.lock().cur.clone();
    Ok(Json(match cur {
        Some(s) => report(&s),
        None => json!({ "session": null, "apps": [], "other_pct": 0, "estimated": true }),
    }))
}

pub fn router() -> ModRouter {
    axum::Router::new().route("/battery/apps", get(get_apps))
}

pub fn start(ctx: &Ctx) {
    let path = ctx.paths().sub("system").join("battery-apps.json");
    if let Some(mut s) = load_json::<Session>(&path) {
        if s.live && ao_core::now_ms() - s.to_ms > STALE_MS {
            s.live = false;
        }
        STATE.lock().cur = Some(s);
    }
    let _ = PATH.set(path);
    let has_battery = crate::telemetry::latest().map(|s| s.battery.is_some());
    ctx.set_cap("battery_apps", has_battery.unwrap_or(true));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn proc(pid: u32, name: &str, cpu: f64, gpu: Option<f64>) -> ProcInfo {
        ProcInfo {
            pid,
            parent: None,
            name: name.into(),
            cpu,
            mem: 0,
            user: None,
            exe: None,
            start_time_ms: None,
            status: "run".into(),
            gpu,
            disk_read_bytes_s: None,
            disk_write_bytes_s: None,
            priority: None,
            description: None,
            efficiency: None,
        }
    }

    #[test]
    fn shares_and_floor() {
        let mut s = Session { from_ms: 0, to_ms: 3_600_000, live: false, start_pct: 80.0, end_pct: 60.0, full_wh: Some(80.0), ..Default::default() };
        let list = [proc(0, "System Idle Process", 90.0, None), proc(10, "chrome.exe", 6.0, None), proc(11, "game.exe", 2.0, Some(4.0))];
        // 360 ticks of 10 s at 16 W, then one at 8 W (the floor) → floor share 8/avg.
        for _ in 0..360 {
            accumulate(&mut s, 10_000, Some(16.0), &list, Some(10));
        }
        accumulate(&mut s, 10_000, Some(8.0), &list, Some(10));
        let r = report(&s);
        let apps = r["apps"].as_array().unwrap();
        assert_eq!(apps.len(), 2);
        assert_eq!(apps[0]["exe"], "game.exe"); // 2 + 1.5×4 = 8 > 6
        assert_eq!(apps[1]["fg_min"], 60);
        let sum: f64 = apps.iter().map(|a| a["share_pct"].as_f64().unwrap()).sum::<f64>() + r["other_pct"].as_f64().unwrap();
        assert!((sum - 100.0).abs() < 0.01);
        assert!(r["other_pct"].as_f64().unwrap() >= 45.0); // floor 8 W of ~16 W
        assert!(r["session"]["drained_wh"].as_f64().unwrap() > 15.0);
    }

    #[test]
    fn empty_session_falls_back_to_percent() {
        let s = Session { from_ms: 0, to_ms: 1_800_000, start_pct: 50.0, end_pct: 45.0, full_wh: Some(80.0), ..Default::default() };
        let r = report(&s);
        assert_eq!(r["session"]["drained_wh"], 4.0);
        assert_eq!(r["session"]["avg_w"], 8.0);
        assert_eq!(r["apps"].as_array().unwrap().len(), 0);
    }
}
