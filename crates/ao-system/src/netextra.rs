//! Network extras: speed-test history, data usage by day, per-app bandwidth (Windows ETW) with
//! pause / limit, DNS comparison and traceroute.
use std::collections::{BTreeMap, HashMap};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::time::{Duration, Instant};

use ao_core::actions::spec;
use ao_core::{ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::State;
use axum::routing::{get, post};
use axum::Json;
use once_cell::sync::{Lazy, OnceCell};
use parking_lot::Mutex;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::network::{valid_host, SpeedState};
use crate::platform;
use crate::util::{args, load_json, now_ms, round, save_json};

static DIR: OnceCell<PathBuf> = OnceCell::new();

fn file(name: &str) -> Option<PathBuf> {
    DIR.get().map(|d| d.join(name))
}

fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

// ───────────────────────────── speed-test history ─────────────────────────────

const SPEED_FILE: &str = "speedtest-history.json";
const SPEED_KEEP: usize = 50;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpeedResult {
    pub ts: i64,
    pub down_mbps: f64,
    pub up_mbps: f64,
    pub ping_ms: f64,
    pub jitter_ms: f64,
    pub server: String,
    /// `scheduled` | `manual` (older entries: manual).
    #[serde(default = "manual_trigger")]
    pub trigger: String,
}

fn manual_trigger() -> String {
    "manual".into()
}

static SPEED_HIST: Lazy<Mutex<Option<Vec<SpeedResult>>>> = Lazy::new(|| Mutex::new(None));

fn with_hist<T>(f: impl FnOnce(&mut Vec<SpeedResult>) -> T) -> T {
    let mut g = SPEED_HIST.lock();
    let v = g.get_or_insert_with(|| file(SPEED_FILE).and_then(|p| load_json(&p)).unwrap_or_default());
    f(v)
}

/// Called when a speed test finishes successfully.
pub fn record_speed(s: &SpeedState) {
    let r = SpeedResult {
        ts: s.finished_ms.unwrap_or_else(now_ms),
        down_mbps: s.down_mbps.unwrap_or(0.0),
        up_mbps: s.up_mbps.unwrap_or(0.0),
        ping_ms: s.ping_ms.unwrap_or(0.0),
        jitter_ms: s.jitter_ms.unwrap_or(0.0),
        server: s.server.clone().unwrap_or_else(|| "Cloudflare".into()),
        trigger: s.trigger.unwrap_or("manual").into(),
    };
    with_hist(|v| {
        v.push(r);
        let n = v.len();
        if n > SPEED_KEEP {
            v.drain(..n - SPEED_KEEP);
        }
        if let Some(p) = file(SPEED_FILE) {
            save_json(&p, v);
        }
    });
}

async fn get_speed_history() -> Json<Value> {
    let v = with_hist(|v| v.iter().rev().take(20).rev().cloned().collect::<Vec<_>>());
    Json(json!({ "results": v }))
}

// ───────────────────────────── data usage ─────────────────────────────

const USAGE_FILE: &str = "net-usage.json";
const USAGE_KEEP_DAYS: usize = 400;

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct UsageFile {
    /// Local date → [rx bytes, tx bytes].
    days: BTreeMap<String, [u64; 2]>,
    cap_bytes: Option<u64>,
}

static USAGE: Lazy<Mutex<UsageFile>> = Lazy::new(Default::default);

fn add_usage(date: &str, rx: u64, tx: u64) {
    let mut u = USAGE.lock();
    let e = u.days.entry(date.to_string()).or_default();
    e[0] += rx;
    e[1] += tx;
    while u.days.len() > USAGE_KEEP_DAYS {
        let Some(k) = u.days.keys().next().cloned() else { break };
        u.days.remove(&k);
    }
}

fn save_usage() {
    if let Some(p) = file(USAGE_FILE) {
        save_json(&p, &*USAGE.lock());
    }
}

/// 30 days ending `today`, oldest first, zero-filled.
fn usage_payload(u: &UsageFile, today: chrono::NaiveDate) -> Value {
    let key = |d: chrono::NaiveDate| d.format("%Y-%m-%d").to_string();
    let get = |d: chrono::NaiveDate| u.days.get(&key(d)).copied().unwrap_or([0, 0]);
    let days: Vec<Value> = (0..30)
        .rev()
        .map(|i| {
            let d = today - chrono::Duration::days(i);
            let [rx, tx] = get(d);
            json!({ "date": key(d), "rx_bytes": rx, "tx_bytes": tx })
        })
        .collect();
    let month = today.format("%Y-%m").to_string();
    let (mrx, mtx) = u.days.iter().filter(|(k, _)| k.starts_with(&month)).fold((0u64, 0u64), |a, (_, v)| (a.0 + v[0], a.1 + v[1]));
    let [trx, ttx] = get(today);
    json!({
        "today": { "rx_bytes": trx, "tx_bytes": ttx },
        "month": { "rx_bytes": mrx, "tx_bytes": mtx, "start": format!("{month}-01") },
        "days": days,
        "cap_bytes": u.cap_bytes,
    })
}

async fn get_usage() -> Json<Value> {
    Json(usage_payload(&USAGE.lock(), chrono::Local::now().date_naive()))
}

#[derive(Deserialize)]
struct CapBody {
    cap_bytes: Option<u64>,
}

async fn put_usage(Json(b): Json<CapBody>) -> Json<Value> {
    USAGE.lock().cap_bytes = b.cap_bytes.filter(|c| *c > 0);
    save_usage();
    Json(usage_payload(&USAGE.lock(), chrono::Local::now().date_naive()))
}

fn start_usage_loop() {
    if let Some(p) = file(USAGE_FILE) {
        if let Some(u) = load_json::<UsageFile>(&p) {
            *USAGE.lock() = u;
        }
    }
    tokio::spawn(async move {
        let Ok(mut nets) = sysinfo::Networks::new_with_refreshed_list() else {
            tracing::warn!("network usage: can't read interface counters");
            return;
        };
        let mut tick: u64 = 0;
        loop {
            tokio::time::sleep(Duration::from_secs(30)).await;
            nets.refresh(true);
            let (mut rx, mut tx) = (0u64, 0u64);
            for (name, data) in nets.iter() {
                if crate::telemetry::skip_net_iface(&name.to_string_lossy()) {
                    continue;
                }
                rx += data.received();
                tx += data.transmitted();
            }
            // Guard against counter resets when an adapter comes back (≈10 Gbit/s for 30 s).
            const MAX: u64 = 40_000_000_000;
            if rx < MAX && tx < MAX && (rx > 0 || tx > 0) {
                add_usage(&today(), rx, tx);
            }
            tick += 1;
            if tick.is_multiple_of(10) {
                save_usage();
            }
        }
    });
}

// ───────────────────────────── per-app bandwidth ─────────────────────────────

const APPS_FILE: &str = "net-apps.json";

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct AppsFile {
    date: String,
    /// App name → bytes (rx + tx) today.
    today: BTreeMap<String, u64>,
    /// Paused app → program path of the firewall rule.
    paused: BTreeMap<String, PathBuf>,
    /// App → upload cap in bits/s.
    limits: BTreeMap<String, u64>,
}

#[derive(Default)]
struct Apps {
    file: AppsFile,
    last: Option<Instant>,
    /// pid → smoothed (rx, tx) bytes/s.
    rates: HashMap<u32, (f64, f64)>,
    /// pid → (name, exe).
    names: HashMap<u32, (String, Option<PathBuf>)>,
    /// App name → last pid / exe seen.
    last_pid: HashMap<String, (u32, Option<PathBuf>)>,
    err: Option<String>,
    ok: bool,
}

static APPS: Lazy<Mutex<Apps>> = Lazy::new(Default::default);

fn app_name(raw: &str) -> String {
    let n = raw.trim();
    let lower = n.to_ascii_lowercase();
    if lower.ends_with(".exe") {
        n[..n.len() - 4].to_string()
    } else {
        n.to_string()
    }
}

/// pid -> (process name, exe path) resolver used by `apply_sample`.
type NameLookup = dyn FnMut(&[u32]) -> HashMap<u32, (String, Option<PathBuf>)>;

/// Fold one drained sample into the state. Pure apart from the name lookup callback.
fn apply_sample(
    a: &mut Apps,
    sample: HashMap<u32, (u64, u64)>,
    secs: f64,
    date: &str,
    lookup: &mut NameLookup,
) {
    if a.file.date != date {
        a.file.date = date.to_string();
        a.file.today.clear();
    }
    let unknown: Vec<u32> = sample.keys().filter(|p| !a.names.contains_key(p)).copied().collect();
    if !unknown.is_empty() {
        let found = lookup(&unknown);
        for pid in unknown {
            let v = found.get(&pid).cloned().unwrap_or_else(|| (if pid <= 4 { "System".into() } else { format!("pid {pid}") }, None));
            a.names.insert(pid, v);
        }
    }
    const ALPHA: f64 = 0.6;
    let secs = secs.max(0.5);
    let pids: Vec<u32> = a.rates.keys().chain(sample.keys()).copied().collect::<std::collections::HashSet<_>>().into_iter().collect();
    for pid in pids {
        let (rx, tx) = sample.get(&pid).copied().unwrap_or((0, 0));
        let (nrx, ntx) = (rx as f64 / secs, tx as f64 / secs);
        let (orx, otx) = a.rates.get(&pid).copied().unwrap_or((nrx, ntx));
        let r = (orx + (nrx - orx) * ALPHA, otx + (ntx - otx) * ALPHA);
        if r.0 + r.1 < 1.0 && rx + tx == 0 {
            a.rates.remove(&pid);
        } else {
            a.rates.insert(pid, r);
        }
        if rx + tx > 0 {
            if let Some((name, exe)) = a.names.get(&pid).cloned() {
                *a.file.today.entry(name.clone()).or_default() += rx + tx;
                a.last_pid.insert(name, (pid, exe));
            }
        }
    }
    // Forget names of pids that went quiet, so a reused pid gets looked up again.
    if a.names.len() > 2000 {
        let live: std::collections::HashSet<u32> = a.rates.keys().copied().collect();
        a.names.retain(|p, _| live.contains(p));
    }
}

fn lookup_names(pids: &[u32]) -> HashMap<u32, (String, Option<PathBuf>)> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, UpdateKind};
    let list: Vec<Pid> = pids.iter().map(|p| Pid::from_u32(*p)).collect();
    let Ok(mut sys) = sysinfo::System::new() else { return HashMap::new() };
    sys.refresh_processes_specifics(ProcessesToUpdate::Some(&list), true, ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet));
    pids.iter()
        .filter_map(|p| {
            let pr = sys.process(Pid::from_u32(*p))?;
            Some((*p, (app_name(&pr.name().to_string_lossy()), pr.exe().map(|e| e.to_path_buf()))))
        })
        .collect()
}

fn save_apps() {
    if let Some(p) = file(APPS_FILE) {
        save_json(&p, &APPS.lock().file);
    }
}

fn start_apps_loop(ctx: &Ctx) {
    if let Some(f) = file(APPS_FILE).and_then(|p| load_json::<AppsFile>(&p)) {
        APPS.lock().file = f;
    }
    let ctx = ctx.clone();
    tokio::spawn(async move {
        let mut tick: u64 = 0;
        loop {
            let res = tokio::task::spawn_blocking(platform::net_app_take).await.unwrap_or_else(|e| Err(e.to_string()));
            match res {
                Err(e) => {
                    {
                        let mut a = APPS.lock();
                        a.err = Some(e);
                        a.ok = false;
                    }
                    ctx.set_cap("network_apps", false);
                    ctx.set_cap("network_app_control", false);
                    tokio::time::sleep(Duration::from_secs(300)).await;
                    continue;
                }
                Ok(sample) => {
                    let first = !APPS.lock().ok;
                    if first {
                        ctx.set_cap("network_apps", true);
                        ctx.set_cap("network_app_control", cfg!(windows));
                    }
                    let date = today();
                    tokio::task::spawn_blocking(move || {
                        let mut a = APPS.lock();
                        a.ok = true;
                        a.err = None;
                        let now = Instant::now();
                        let secs = a.last.map(|t| now.duration_since(t).as_secs_f64()).unwrap_or(2.0);
                        a.last = Some(now);
                        apply_sample(&mut a, sample, secs, &date, &mut lookup_names);
                    })
                    .await
                    .ok();
                }
            }
            tick += 1;
            if tick.is_multiple_of(150) {
                save_apps();
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    });
}

/// Current (rx, tx) bytes/s of one process, when per-app accounting is running.
pub fn app_rates_for_pid(pid: u32) -> Option<(u64, u64)> {
    let a = APPS.lock();
    if !a.ok {
        return None;
    }
    Some(a.rates.get(&pid).map(|r| (r.0 as u64, r.1 as u64)).unwrap_or((0, 0)))
}

fn apps_payload(a: &Apps) -> Value {
    #[derive(Default)]
    struct Row {
        pid: u32,
        best: f64,
        rx: f64,
        tx: f64,
    }
    let mut rows: BTreeMap<String, Row> = BTreeMap::new();
    for (pid, (rx, tx)) in &a.rates {
        let Some((name, _)) = a.names.get(pid) else { continue };
        let r = rows.entry(name.clone()).or_default();
        r.rx += rx;
        r.tx += tx;
        if rx + tx >= r.best {
            r.best = rx + tx;
            r.pid = *pid;
        }
    }
    for name in a.file.today.keys().chain(a.file.paused.keys()).chain(a.file.limits.keys()) {
        rows.entry(name.clone()).or_insert_with(|| Row { pid: a.last_pid.get(name).map(|p| p.0).unwrap_or(0), ..Default::default() });
    }
    let mut list: Vec<Value> = rows
        .into_iter()
        .map(|(name, r)| {
            let paused = a.file.paused.contains_key(&name);
            json!({
                "name": name,
                "pid": r.pid,
                "rx_bps": (r.rx * 8.0).round() as u64,
                "tx_bps": (r.tx * 8.0).round() as u64,
                "today_bytes": a.file.today.get(&name).copied().unwrap_or(0),
                "paused": paused,
                "limit_bps": a.file.limits.get(&name),
            })
        })
        .collect();
    let key = |v: &Value| v["rx_bps"].as_u64().unwrap_or(0) + v["tx_bps"].as_u64().unwrap_or(0);
    list.sort_by(|x, y| key(y).cmp(&key(x)).then_with(|| y["today_bytes"].as_u64().cmp(&x["today_bytes"].as_u64())));
    list.truncate(60);
    json!({ "apps": list, "limit_scope": "upload" })
}

async fn get_apps() -> ApiResult<Json<Value>> {
    let a = APPS.lock();
    if !a.ok {
        let msg = a.err.clone().unwrap_or_else(|| "per-app network usage is starting".into());
        return Err(ApiError::unsupported(msg));
    }
    Ok(Json(apps_payload(&a)))
}

fn valid_app(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && name.chars().all(|c| c.is_alphanumeric() || " ._-()+".contains(c))
}

#[derive(Deserialize)]
struct AppBody {
    name: String,
    limit_bps: Option<u64>,
}

fn exe_for(name: &str) -> Result<PathBuf, ApiError> {
    let a = APPS.lock();
    a.last_pid
        .get(name)
        .and_then(|p| p.1.clone())
        .or_else(|| a.names.values().find(|(n, e)| n == name && e.is_some()).and_then(|(_, e)| e.clone()))
        .or_else(|| a.file.paused.get(name).cloned())
        .ok_or_else(|| ApiError::bad(format!("{name} hasn't used the network since the agent started")))
}

async fn app_pause(ctx: &Ctx, name: &str) -> Result<Value, ApiError> {
    if !valid_app(name) {
        return Err(ApiError::bad("invalid app name"));
    }
    let exe = exe_for(name)?;
    platform::net_block_app(name, &exe, true).await?;
    APPS.lock().file.paused.insert(name.to_string(), exe);
    save_apps();
    ctx.timeline().info("network", format!("Paused network for {name}"));
    Ok(json!({ "ok": true, "name": name, "paused": true }))
}

async fn app_resume(ctx: &Ctx, name: &str) -> Result<Value, ApiError> {
    if !valid_app(name) {
        return Err(ApiError::bad("invalid app name"));
    }
    let (paused, limited) = {
        let a = APPS.lock();
        (a.file.paused.get(name).cloned(), a.file.limits.contains_key(name))
    };
    if let Some(exe) = &paused {
        platform::net_block_app(name, exe, false).await?;
    }
    if limited {
        let exe = paused.clone().or_else(|| exe_for(name).ok()).unwrap_or_else(|| PathBuf::from(format!("{name}.exe")));
        platform::net_limit_app(name, &exe, None).await?;
    }
    {
        let mut a = APPS.lock();
        a.file.paused.remove(name);
        a.file.limits.remove(name);
    }
    save_apps();
    if paused.is_some() || limited {
        ctx.timeline().info("network", format!("Resumed network for {name}"));
    }
    Ok(json!({ "ok": true, "name": name, "paused": false, "limit_bps": null }))
}

async fn app_limit(ctx: &Ctx, name: &str, bps: Option<u64>) -> Result<Value, ApiError> {
    if !valid_app(name) {
        return Err(ApiError::bad("invalid app name"));
    }
    if bps == Some(0) {
        return Err(ApiError::bad("limit_bps must be positive"));
    }
    let exe = exe_for(name)?;
    platform::net_limit_app(name, &exe, bps).await?;
    let was_paused = APPS.lock().file.paused.contains_key(name);
    if was_paused {
        platform::net_block_app(name, &exe, false).await?;
    }
    {
        let mut a = APPS.lock();
        a.file.paused.remove(name);
        match bps {
            Some(b) => a.file.limits.insert(name.to_string(), b),
            None => a.file.limits.remove(name),
        };
    }
    save_apps();
    match bps {
        Some(b) => ctx.timeline().info("network", format!("Limited {name} uploads to {:.1} Mbps", b as f64 / 1e6)),
        None => ctx.timeline().info("network", format!("Removed the bandwidth limit for {name}")),
    }
    Ok(json!({ "ok": true, "name": name, "limit_bps": bps, "limit_scope": "upload" }))
}

// ───────────────────────────── DNS ─────────────────────────────

/// A standard recursive A query.
pub fn build_query(id: u16, host: &str) -> Option<Vec<u8>> {
    let mut q = Vec::with_capacity(32 + host.len());
    q.extend_from_slice(&id.to_be_bytes());
    q.extend_from_slice(&[0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0]);
    for label in host.trim_end_matches('.').split('.') {
        if label.is_empty() || label.len() > 63 {
            return None;
        }
        q.push(label.len() as u8);
        q.extend_from_slice(label.as_bytes());
    }
    q.push(0);
    q.extend_from_slice(&[0, 1, 0, 1]);
    Some(q)
}

/// Skip a (possibly compressed) name starting at `i`; returns the index after it.
fn skip_name(b: &[u8], mut i: usize) -> Option<usize> {
    loop {
        let len = *b.get(i)? as usize;
        if len == 0 {
            return Some(i + 1);
        }
        if len & 0xc0 == 0xc0 {
            return Some(i + 2);
        }
        i += 1 + len;
    }
}

/// A records from a DNS response.
pub fn parse_response(id: u16, b: &[u8]) -> Result<Vec<Ipv4Addr>, String> {
    if b.len() < 12 || u16::from_be_bytes([b[0], b[1]]) != id {
        return Err("bad response".into());
    }
    match b[3] & 0x0f {
        0 => {}
        2 => return Err("server failure".into()),
        3 => return Err("no such domain".into()),
        5 => return Err("refused".into()),
        n => return Err(format!("error code {n}")),
    }
    let qd = u16::from_be_bytes([b[4], b[5]]) as usize;
    let an = u16::from_be_bytes([b[6], b[7]]) as usize;
    let mut i = 12;
    for _ in 0..qd {
        i = skip_name(b, i).ok_or("truncated")? + 4;
    }
    let mut out = Vec::new();
    for _ in 0..an {
        i = skip_name(b, i).ok_or("truncated")?;
        let h = b.get(i..i + 10).ok_or("truncated")?;
        let (ty, len) = (u16::from_be_bytes([h[0], h[1]]), u16::from_be_bytes([h[8], h[9]]) as usize);
        i += 10;
        let rd = b.get(i..i + len).ok_or("truncated")?;
        if ty == 1 && len == 4 {
            out.push(Ipv4Addr::new(rd[0], rd[1], rd[2], rd[3]));
        }
        i += len;
    }
    if out.is_empty() {
        return Err("no address".into());
    }
    Ok(out)
}

async fn dns_query(server: IpAddr, host: &str) -> (f64, Result<Vec<String>, String>) {
    let id = (now_ms() as u16) ^ (std::process::id() as u16);
    let Some(q) = build_query(id, host) else { return (0.0, Err("invalid host".into())) };
    let bind: SocketAddr = if server.is_ipv4() { "0.0.0.0:0".parse().unwrap() } else { "[::]:0".parse().unwrap() };
    let t = Instant::now();
    let r: Result<Vec<String>, String> = async {
        let sock = tokio::net::UdpSocket::bind(bind).await.map_err(|e| e.to_string())?;
        sock.send_to(&q, (server, 53)).await.map_err(|e| e.to_string())?;
        let mut buf = [0u8; 1500];
        loop {
            let (n, from) = tokio::time::timeout(Duration::from_secs(2), sock.recv_from(&mut buf))
                .await
                .map_err(|_| "timed out".to_string())?
                .map_err(|e| e.to_string())?;
            if from.ip() == server && n >= 2 && u16::from_be_bytes([buf[0], buf[1]]) == id {
                return parse_response(id, &buf[..n]).map(|v| v.into_iter().map(|a| a.to_string()).collect());
            }
        }
    }
    .await;
    (round(t.elapsed().as_secs_f64() * 1000.0, 1), r)
}

/// System resolvers (labelled "Router" when it's the gateway) + Cloudflare + Google.
fn dns_servers() -> Vec<(IpAddr, String)> {
    let mut v: Vec<(IpAddr, String)> = Vec::new();
    if let Ok(i) = netdev::get_default_interface() {
        let gws: Vec<IpAddr> = i
            .gateway
            .as_ref()
            .map(|g| g.ipv4.iter().map(|x| IpAddr::V4(*x)).chain(g.ipv6.iter().map(|x| IpAddr::V6(*x))).collect())
            .unwrap_or_default();
        for d in i.dns_servers.iter().filter(|d| d.is_ipv4()).take(2) {
            let label = if gws.contains(d) { "Router" } else { "System" };
            v.push((*d, label.into()));
        }
    }
    for (ip, label) in [("1.1.1.1", "Cloudflare"), ("8.8.8.8", "Google")] {
        let ip: IpAddr = ip.parse().unwrap();
        if let Some(e) = v.iter_mut().find(|(a, _)| *a == ip) {
            e.1 = label.into();
        } else {
            v.push((ip, label.into()));
        }
    }
    v
}

#[derive(Deserialize)]
struct HostBody {
    host: String,
}

pub async fn dns_compare(host: &str) -> Result<Value, ApiError> {
    let host = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if !valid_host(&host) {
        return Err(ApiError::bad("invalid host"));
    }
    if host.parse::<IpAddr>().is_ok() {
        return Err(ApiError::bad("that's already an IP address; enter a name like example.com"));
    }
    let servers = dns_servers();
    let res = futures::future::join_all(servers.iter().map(|(ip, _)| dns_query(*ip, &host))).await;
    let results: Vec<Value> = servers
        .iter()
        .zip(res)
        .map(|((ip, label), (ms, r))| match r {
            Ok(a) => json!({ "server": ip.to_string(), "label": label, "ms": ms, "addresses": a, "error": null }),
            Err(e) => json!({ "server": ip.to_string(), "label": label, "ms": null, "addresses": [], "error": e }),
        })
        .collect();
    Ok(json!({ "host": host, "results": results }))
}

async fn post_dns(Json(b): Json<HostBody>) -> ApiResult<Json<Value>> {
    Ok(Json(dns_compare(&b.host).await?))
}

// ───────────────────────────── traceroute ─────────────────────────────

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Hop {
    pub hop: u32,
    pub ip: Option<String>,
    pub host: Option<String>,
    pub rtt_ms: Option<Vec<f64>>,
}

static RE_HOP: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\s*(\d{1,2})\s+(.*)$").unwrap());
static RE_MS: Lazy<Regex> = Lazy::new(|| Regex::new(r"(<)?(\d+(?:\.\d+)?)\s*ms").unwrap());
static RE_DEST: Lazy<Regex> = Lazy::new(|| Regex::new(r"[\[(]([0-9a-fA-F:.]+)[\])]").unwrap());

/// Windows `tracert -d` or Unix `traceroute -n` output → (destination ip, hops).
pub fn parse_traceroute(text: &str) -> (Option<String>, Vec<Hop>) {
    let mut dest = None;
    let mut hops = Vec::new();
    for line in text.lines() {
        let Some(c) = RE_HOP.captures(line) else {
            if dest.is_none() && hops.is_empty() {
                dest = RE_DEST.captures(line).map(|c| c[1].to_string()).filter(|s| s.parse::<IpAddr>().is_ok());
            }
            continue;
        };
        let Ok(n) = c[1].parse::<u32>() else { continue };
        let rest = &c[2];
        let ip = rest.split_whitespace().find(|t| t.parse::<IpAddr>().is_ok()).map(|s| s.to_string());
        let times: Vec<f64> = RE_MS
            .captures_iter(rest)
            .filter_map(|m| m[2].parse::<f64>().ok().map(|v| if m.get(1).is_some() { 0.5 } else { v }))
            .collect();
        hops.push(Hop { hop: n, ip, host: None, rtt_ms: if times.is_empty() { None } else { Some(times) } });
    }
    (dest, hops)
}

pub async fn traceroute(host: &str) -> Result<Value, ApiError> {
    let host = host.trim().to_string();
    if !valid_host(&host) {
        return Err(ApiError::bad("invalid host"));
    }
    let (prog, argv) = platform::traceroute_command(&host);
    let argv: Vec<&str> = argv.iter().map(|s| s.as_str()).collect();
    let out = ao_core::cmd::run(&prog, &argv, Duration::from_secs(90)).await;
    let (dest, mut hops) = parse_traceroute(&out.stdout);
    if hops.is_empty() {
        let msg = format!("{} {}", out.stdout.trim(), out.stderr.trim());
        let msg = msg.trim();
        return Err(ApiError::bad(if msg.is_empty() { format!("{prog} isn't available") } else { msg.to_string() }));
    }
    let ip = dest.or_else(|| host.parse::<IpAddr>().ok().map(|i| i.to_string()));
    let names = futures::future::join_all(hops.iter().map(|h| {
        let ip = h.ip.as_deref().and_then(|s| s.parse::<IpAddr>().ok());
        async move {
            match ip {
                Some(ip) => crate::network::hostname_for(ip, Duration::from_millis(2000)).await,
                None => None,
            }
        }
    }))
    .await;
    for (h, n) in hops.iter_mut().zip(names) {
        h.host = n;
        if h.host.is_none() && h.ip.is_some() && h.ip == ip && host.parse::<IpAddr>().is_err() {
            h.host = Some(host.clone());
        }
    }
    Ok(json!({ "host": host, "ip": ip, "hops": hops }))
}

async fn post_traceroute(Json(b): Json<HostBody>) -> ApiResult<Json<Value>> {
    Ok(Json(traceroute(&b.host).await?))
}

// ───────────────────────────── wiring ─────────────────────────────

async fn post_app_action(State(ctx): State<Ctx>, axum::extract::Path(op): axum::extract::Path<String>, Json(b): Json<AppBody>) -> ApiResult<Json<Value>> {
    let name = b.name.trim().to_string();
    Ok(Json(match op.as_str() {
        "pause" => app_pause(&ctx, &name).await?,
        "resume" => app_resume(&ctx, &name).await?,
        "limit" => app_limit(&ctx, &name, b.limit_bps).await?,
        _ => return Err(ApiError::NotFound(format!("/network/apps/{op}"))),
    }))
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/network/speedtest/history", get(get_speed_history))
        .route("/network/usage", get(get_usage).put(put_usage))
        .route("/network/apps", get(get_apps))
        .route("/network/apps/{op}", post(post_app_action))
        .route("/network/dns", post(post_dns))
        .route("/network/traceroute", post(post_traceroute))
}

pub fn start(ctx: &Ctx) {
    let _ = DIR.set(ctx.paths().sub("system"));
    ctx.set_cap("network_dns", true);
    ctx.set_cap("traceroute", true);
    ctx.set_cap("network_usage", true);
    ctx.set_cap("network_apps", false);
    ctx.set_cap("network_app_control", false);
    start_usage_loop();
    start_apps_loop(ctx);

    let a = ctx.actions();
    a.register(spec("network.dns", "Compare DNS lookups (router, Cloudflare, Google)").args(json!({"host": "string"})), |_ctx, v| async move {
        let b: HostBody = args(v)?;
        dns_compare(&b.host).await
    });
    a.register(spec("network.traceroute", "Trace the route to a host").args(json!({"host": "string"})), |_ctx, v| async move {
        let b: HostBody = args(v)?;
        traceroute(&b.host).await
    });
    a.register(spec("network.app_pause", "Block one app's network access (Windows Firewall)").args(json!({"name": "string"})), |ctx, v| async move {
        let b: AppBody = args(v)?;
        app_pause(&ctx, b.name.trim()).await
    });
    a.register(spec("network.app_resume", "Unblock / unthrottle one app's network").args(json!({"name": "string"})), |ctx, v| async move {
        let b: AppBody = args(v)?;
        app_resume(&ctx, b.name.trim()).await
    });
    a.register(
        spec("network.app_limit", "Cap one app's upload bandwidth (Windows QoS)").args(json!({"name": "string", "limit_bps": "bits/s, null to remove"})),
        |ctx, v| async move {
            let b: AppBody = args(v)?;
            app_limit(&ctx, b.name.trim(), b.limit_bps).await
        },
    );
    a.register(
        spec("network.restart_adapter", "Restart a network adapter (offline for a few seconds)").args(json!({"name": "adapter name, e.g. Wi-Fi"})).danger(),
        |ctx, v| async move {
            #[derive(Deserialize)]
            struct B {
                name: String,
            }
            let b: B = args(v)?;
            let name = b.name.trim().to_string();
            let known = netdev::get_interfaces().into_iter().any(|i| i.friendly_name.as_deref() == Some(name.as_str()) || i.name == name);
            if !known {
                return Err(ApiError::bad(format!("no adapter named {name}")));
            }
            platform::restart_adapter(&name).await?;
            ctx.timeline().warn("network", format!("Restarted the {name} adapter"));
            Ok(json!({ "ok": true, "name": name }))
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dns_roundtrip() {
        let q = build_query(0x1234, "example.com").unwrap();
        assert_eq!(&q[12..25], b"\x07example\x03com\x00");
        // Response: header, the question, then one CNAME (compressed) and one A record.
        let mut r = q.clone();
        r[2] = 0x81;
        r[3] = 0x80;
        r[7] = 2; // ANCOUNT
        r.extend_from_slice(&[0xc0, 12, 0, 5, 0, 1, 0, 0, 0, 60, 0, 2, 0xc0, 12]);
        r.extend_from_slice(&[0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 93, 184, 216, 34]);
        assert_eq!(parse_response(0x1234, &r).unwrap(), vec![Ipv4Addr::new(93, 184, 216, 34)]);
        let mut nx = q.clone();
        nx[3] = 0x83;
        assert_eq!(parse_response(0x1234, &nx).unwrap_err(), "no such domain");
        assert!(parse_response(0x9999, &r).is_err());
        assert!(build_query(1, "bad..host").is_none());
    }

    #[test]
    fn tracert_windows() {
        let t = "\r\nTracing route to one.one.one.one [1.1.1.1]\r\nover a maximum of 20 hops:\r\n\r\n  1    <1 ms     1 ms     2 ms  192.168.1.1\r\n  2     *        *        *     Request timed out.\r\n  3    10 ms     9 ms    11 ms  96.120.88.1\r\n  4    12 ms    12 ms    12 ms  1.1.1.1\r\n\r\nTrace complete.\r\n";
        let (dest, hops) = parse_traceroute(t);
        assert_eq!(dest.as_deref(), Some("1.1.1.1"));
        assert_eq!(hops.len(), 4);
        assert_eq!(hops[0].rtt_ms, Some(vec![0.5, 1.0, 2.0]));
        assert_eq!(hops[1], Hop { hop: 2, ip: None, host: None, rtt_ms: None });
        assert_eq!(hops[3].ip.as_deref(), Some("1.1.1.1"));
    }

    #[test]
    fn traceroute_unix() {
        let t = "traceroute to example.com (93.184.216.34), 20 hops max, 60 byte packets\n 1  192.168.1.1  1.234 ms  1.100 ms  1.050 ms\n 2  * * *\n 3  96.120.88.1  9.1 ms *  9.3 ms\n";
        let (dest, hops) = parse_traceroute(t);
        assert_eq!(dest.as_deref(), Some("93.184.216.34"));
        assert_eq!(hops[0].rtt_ms, Some(vec![1.234, 1.1, 1.05]));
        assert!(hops[1].ip.is_none());
        assert_eq!(hops[2].rtt_ms, Some(vec![9.1, 9.3]));
    }

    #[test]
    fn usage_days() {
        let mut u = UsageFile::default();
        u.days.insert("2026-12-01".into(), [10, 1]);
        u.days.insert("2026-12-09".into(), [5, 2]);
        u.days.insert("2026-11-30".into(), [100, 100]);
        let v = usage_payload(&u, chrono::NaiveDate::from_ymd_opt(2026, 12, 9).unwrap());
        assert_eq!(v["days"].as_array().unwrap().len(), 30);
        assert_eq!(v["days"][29]["date"], "2026-12-09");
        assert_eq!(v["today"]["rx_bytes"], 5);
        assert_eq!(v["month"]["rx_bytes"], 15);
        assert_eq!(v["month"]["start"], "2026-12-01");
    }

    #[test]
    fn app_samples() {
        let mut a = Apps::default();
        let mut look = |pids: &[u32]| -> HashMap<u32, (String, Option<PathBuf>)> {
            pids.iter().map(|p| (*p, (if *p == 10 { "steam".to_string() } else { "chrome".to_string() }, None))).collect()
        };
        let s: HashMap<u32, (u64, u64)> = [(10, (2000, 200)), (11, (100, 0)), (12, (100, 0))].into_iter().collect();
        apply_sample(&mut a, s, 2.0, "2026-12-09", &mut look);
        a.ok = true;
        let v = apps_payload(&a);
        assert_eq!(v["apps"][0]["name"], "steam");
        assert_eq!(v["apps"][0]["rx_bps"], 8000);
        assert_eq!(v["apps"][1]["name"], "chrome");
        assert_eq!(v["apps"][1]["today_bytes"], 200);
        assert_eq!(app_name("Discord.EXE"), "Discord");
        // New day resets today's totals.
        apply_sample(&mut a, HashMap::new(), 2.0, "2026-12-10", &mut look);
        assert!(a.file.today.is_empty());
    }
}
