//! VPN extras: public IP lookup + "Am I protected?" leak test, IPVanish location pings and the persisted
//! connection history (`extras/vpn_history.json`).
use crate::{ipvanish, platform};
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Query, State};
use axum::routing::{get, post};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const DAY_MS: i64 = 86_400_000;
/// A disconnect nobody asked for, followed by a reconnect within this window, is a drop.
const DROP_WINDOW_MS: i64 = 180_000;
/// How long a phone/agent request is credited for the next connection change.
const REQ_WINDOW_MS: i64 = 90_000;

fn nonempty(v: &Value) -> Option<&str> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty())
}

// ---------------------------------------------------------------- who asked

static LAST_REQ: Mutex<Option<(i64, &'static str)>> = Mutex::new(None);

/// Remember who asked for the next connect/disconnect (`phone` = HTTP, `agent` = action/automation).
pub fn note_request(by: &'static str) {
    if let Ok(mut g) = LAST_REQ.lock() {
        *g = Some((now_ms(), by));
    }
}

fn recent_requester(now: i64) -> Option<&'static str> {
    LAST_REQ.lock().ok()?.filter(|(t, _)| now - t <= REQ_WINDOW_MS).map(|(_, b)| b)
}

// ---------------------------------------------------------------- history

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct VpnEvent {
    pub ts: i64,
    /// connect | disconnect | drop | reconnect
    pub kind: String,
    pub name: String,
    pub location: Option<String>,
    pub duration_s: Option<i64>,
    pub bytes: Option<i64>,
    pub by: Option<String>,
}

/// "Chicago, United States" for IPVanish connections.
pub fn location_of(v: &Value) -> Option<String> {
    if v["name"] != "IPVanish" {
        return None;
    }
    let ip = &v["ipvanish"];
    match (nonempty(&ip["city"]), nonempty(&ip["country"])) {
        (Some(c), Some(k)) => Some(format!("{c}, {k}")),
        (a, b) => a.or(b).map(String::from),
    }
}

fn traffic_total(v: &Value) -> Option<i64> {
    let t = &v["traffic"];
    Some(t["rx_bytes"].as_i64()? + t["tx_bytes"].as_i64()?)
}

/// Append the events for a status change (`events` oldest first). `by` = who asked, if anyone did recently.
pub fn transition(events: &mut Vec<VpnEvent>, prev: &Value, v: &Value, now: i64, by: Option<&str>) {
    let was = prev["connected"].as_bool() == Some(true);
    let is = v["connected"].as_bool() == Some(true);
    if was == is && (!is || prev["name"] == v["name"]) {
        return;
    }
    let who = by.unwrap_or("pc").to_string();
    if was {
        events.push(VpnEvent {
            ts: now,
            kind: "disconnect".into(),
            name: nonempty(&prev["name"]).unwrap_or("VPN").into(),
            location: location_of(prev),
            duration_s: prev["since_ms"].as_i64().map(|s| (now - s).max(0) / 1000),
            bytes: traffic_total(prev),
            by: Some(who.clone()),
        });
    }
    if is {
        let name = nonempty(&v["name"]).unwrap_or("VPN").to_string();
        let mut ev = VpnEvent { ts: now, kind: "connect".into(), name, location: location_of(v), duration_s: None, bytes: None, by: Some(who) };
        if !was && by.is_none() {
            if let Some(last) = events.last_mut() {
                if last.kind == "disconnect" && last.by.as_deref() == Some("pc") && now - last.ts <= DROP_WINDOW_MS && last.name == ev.name {
                    last.kind = "drop".into();
                    last.by = None;
                    ev.kind = "reconnect".into();
                    ev.by = None;
                }
            }
        }
        events.push(ev);
    }
    prune(events, now);
}

fn prune(events: &mut Vec<VpnEvent>, now: i64) {
    events.retain(|e| now - e.ts <= 60 * DAY_MS);
    if events.len() > 300 {
        let cut = events.len() - 300;
        events.drain(..cut);
    }
}

/// Per-day totals for the last `n` local days (oldest first). `open` = the live session (start, bytes so far).
pub fn days(events: &[VpnEvent], open: Option<(i64, i64)>, now: i64, n: usize, midnight: &dyn Fn(i64) -> i64) -> Vec<Value> {
    // sessions: (start, end, bytes)
    let mut sessions: Vec<(i64, i64, i64)> = vec![];
    let mut start: Option<i64> = None;
    for e in events {
        match e.kind.as_str() {
            "connect" | "reconnect" => start = Some(e.ts),
            _ => {
                if let Some(s) = start.take().or_else(|| e.duration_s.map(|d| e.ts - d * 1000)) {
                    sessions.push((s, e.ts, e.bytes.unwrap_or(0)));
                }
            }
        }
    }
    if let Some((s, b)) = open {
        sessions.push((start.unwrap_or(s).min(s), now, b));
    }
    let mut starts = vec![midnight(now)];
    while starts.len() < n.max(1) {
        let first = starts[starts.len() - 1];
        starts.push(midnight(first - 1));
    }
    starts.reverse();
    starts
        .iter()
        .enumerate()
        .map(|(i, &ds)| {
            let de = starts.get(i + 1).copied().unwrap_or_else(|| midnight(ds + DAY_MS + 3_600_000)).max(ds + 1);
            let (mut secs, mut bytes) = (0i64, 0f64);
            for &(s, e, b) in &sessions {
                let o = e.min(de) - s.max(ds);
                if o > 0 {
                    secs += o / 1000;
                    if e > s {
                        bytes += b as f64 * o as f64 / (e - s) as f64;
                    }
                }
            }
            let drops = events.iter().filter(|e| e.kind == "drop" && e.ts >= ds && e.ts < de).count();
            json!({"day": ds, "bytes": bytes.round() as i64, "connected_s": secs, "drops": drops})
        })
        .collect()
}

fn local_midnight(ts: i64) -> i64 {
    use chrono::{Local, TimeZone};
    let fallback = ts - ts.rem_euclid(DAY_MS);
    let Some(dt) = Local.timestamp_millis_opt(ts).single() else { return fallback };
    dt.date_naive().and_hms_opt(0, 0, 0).and_then(|d| Local.from_local_datetime(&d).earliest()).map(|d| d.timestamp_millis()).unwrap_or(fallback)
}

struct Hist {
    file: PathBuf,
    events: Vec<VpnEvent>,
}
static HIST: Mutex<Option<Hist>> = Mutex::new(None);

fn hist_init(ctx: &Ctx) {
    let file = ctx.paths().sub("extras").join("vpn_history.json");
    let events: Vec<VpnEvent> = std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| serde_json::from_value(v["events"].clone()).ok()).unwrap_or_default();
    if let Ok(mut g) = HIST.lock() {
        if g.is_none() {
            *g = Some(Hist { file, events });
        }
    }
}

/// Called by `vpn::refresh` with the previous and new topic payloads.
pub fn record(prev: &Value, v: &Value) {
    let now = now_ms();
    let by = recent_requester(now);
    let Ok(mut g) = HIST.lock() else { return };
    let Some(h) = g.as_mut() else { return };
    let before = h.events.len();
    let last = h.events.last().cloned();
    transition(&mut h.events, prev, v, now, by);
    if h.events.len() != before || h.events.last() != last.as_ref() {
        if by.is_some() {
            if let Ok(mut r) = LAST_REQ.lock() {
                *r = None;
            }
        }
        if let Err(e) = crate::steps::save_json(&h.file, &json!({ "events": h.events })) {
            tracing::debug!("vpn history: {e}");
        }
    }
}

#[derive(Deserialize)]
struct DaysQ {
    days: Option<usize>,
}

async fn h_history(State(ctx): State<Ctx>, Query(q): Query<DaysQ>) -> ApiResult<Json<Value>> {
    let n = q.days.unwrap_or(7).clamp(1, 60);
    let now = now_ms();
    let cur = ctx.hub().latest("vpn");
    let open = cur.as_deref().filter(|v| v["connected"].as_bool() == Some(true)).map(|v| (v["since_ms"].as_i64().unwrap_or(now), traffic_total(v).unwrap_or(0)));
    let events = HIST.lock().ok().and_then(|g| g.as_ref().map(|h| h.events.clone())).unwrap_or_default();
    let cutoff = now - n as i64 * DAY_MS;
    let mut recent: Vec<&VpnEvent> = events.iter().filter(|e| e.ts >= cutoff).collect();
    recent.reverse();
    Ok(Json(json!({ "events": recent, "days": days(&events, open, now, n, &local_midnight) })))
}

// ---------------------------------------------------------------- public IP

/// ip-api.com (`fields=status,message,query,city,regionName,country,countryCode,isp,org,proxy,hosting`).
pub fn parse_ip_api(v: &Value, now: i64) -> Option<Value> {
    if v["status"] != "success" {
        return None;
    }
    Some(json!({
        "ip": nonempty(&v["query"])?,
        "city": nonempty(&v["city"]),
        "region": nonempty(&v["regionName"]),
        "country": nonempty(&v["country"]),
        "country_code": nonempty(&v["countryCode"]),
        "isp": nonempty(&v["isp"]).or_else(|| nonempty(&v["org"])),
        "vpn": v["proxy"].as_bool().unwrap_or(false) || v["hosting"].as_bool().unwrap_or(false),
        "fetched_ms": now,
    }))
}

/// ipwho.is fallback (no VPN flag; `vpn` is filled in by the caller).
pub fn parse_ipwho(v: &Value, now: i64) -> Option<Value> {
    if v["success"].as_bool() == Some(false) {
        return None;
    }
    Some(json!({
        "ip": nonempty(&v["ip"])?,
        "city": nonempty(&v["city"]),
        "region": nonempty(&v["region"]),
        "country": nonempty(&v["country"]),
        "country_code": nonempty(&v["country_code"]),
        "isp": nonempty(&v["connection"]["isp"]).or_else(|| nonempty(&v["connection"]["org"])),
        "vpn": false,
        "fetched_ms": now,
    }))
}

static PUBLIC: Mutex<Option<Value>> = Mutex::new(None);

fn home_file(ctx: &Ctx) -> PathBuf {
    ctx.paths().sub("extras").join("vpn_home_ip.json")
}

fn home(ctx: &Ctx) -> Option<Value> {
    std::fs::read_to_string(home_file(ctx)).ok().and_then(|t| serde_json::from_str(&t).ok())
}

/// Is traffic meant to leave through a tunnel right now (VPN up, or a Tailscale exit node)?
fn tunnelled(ctx: &Ctx) -> (bool, bool) {
    let vpn = ctx.hub().latest("vpn").is_some_and(|v| v["connected"].as_bool() == Some(true));
    let exit = ctx.hub().latest("tailscale").is_some_and(|t| nonempty(&t["exit_node_id"]).is_some());
    (vpn, exit)
}

pub async fn public_ip(ctx: &Ctx, refresh: bool) -> ApiResult<Value> {
    let now = now_ms();
    if !refresh {
        if let Some(v) = PUBLIC.lock().ok().and_then(|g| g.clone()) {
            if now - v["fetched_ms"].as_i64().unwrap_or(0) < 60_000 {
                return Ok(v);
            }
        }
    }
    let t = Duration::from_secs(8);
    let url = "http://ip-api.com/json/?fields=status,message,query,city,regionName,country,countryCode,isp,org,proxy,hosting";
    let mut info = match ctx.http().get(url).timeout(t).send().await {
        Ok(r) => r.json::<Value>().await.ok().and_then(|v| parse_ip_api(&v, now)),
        Err(_) => None,
    };
    let (vpn_on, exit) = tunnelled(ctx);
    let hm = home(ctx);
    if info.is_none() {
        let v: Value = ctx.http().get("https://ipwho.is/").timeout(t).send().await?.json().await?;
        let mut p = parse_ipwho(&v, now).ok_or_else(|| ApiError::internal("public IP lookup failed"))?;
        p["vpn"] = json!((vpn_on || exit) && hm.as_ref().is_some_and(|h| h["ip"] != p["ip"]));
        info = Some(p);
    }
    let info = info.unwrap_or(Value::Null);
    if !vpn_on && !exit && info["vpn"].as_bool() == Some(false) {
        let h = json!({"ip": info["ip"], "isp": info["isp"], "city": info["city"], "ts": now});
        let _ = crate::steps::save_json(&home_file(ctx), &h);
    }
    if let Ok(mut g) = PUBLIC.lock() {
        *g = Some(info.clone());
    }
    Ok(info)
}

#[derive(Deserialize)]
struct RefreshQ {
    refresh: Option<String>,
}

async fn h_public_ip(State(ctx): State<Ctx>, Query(q): Query<RefreshQ>) -> ApiResult<Json<Value>> {
    let refresh = q.refresh.as_deref().is_some_and(|r| r == "1" || r == "true");
    Ok(Json(public_ip(&ctx, refresh).await?))
}

// ---------------------------------------------------------------- leak test

/// Two organisation names refer to the same company (first significant word matches).
pub fn same_org(a: &str, b: &str) -> bool {
    let key = |s: &str| {
        s.split(|c: char| !c.is_alphanumeric())
            .map(str::to_ascii_lowercase)
            .find(|w| w.len() >= 3 && !matches!(w.as_str(), "the" | "inc" | "llc" | "ltd" | "as"))
    };
    matches!((key(a), key(b)), (Some(x), Some(y)) if x == y)
}

/// bash.ws results → DNS resolvers `(ip, org)`.
pub fn parse_bashws(v: &Value) -> Vec<(String, String)> {
    v.as_array()
        .map(|a| {
            a.iter()
                .filter(|x| x["type"] == "dns")
                .filter_map(|x| Some((nonempty(&x["ip"])?.to_string(), nonempty(&x["asn"]).or_else(|| nonempty(&x["org"])).unwrap_or("Unknown").to_string())))
                .collect()
        })
        .unwrap_or_default()
}

/// Which resolvers answer this PC's lookups: resolve unique names under bash.ws and ask it who queried.
async fn dns_resolvers(ctx: &Ctx) -> ApiResult<Vec<(String, String)>> {
    let t = Duration::from_secs(8);
    let id = ctx.http().get("https://bash.ws/id").timeout(t).send().await?.error_for_status()?.text().await?.trim().to_string();
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(ApiError::internal("bash.ws returned no test id"));
    }
    let lookups = (1..=6).map(|i| {
        let host = format!("{i}.{id}.bash.ws:80");
        async move {
            let _ = tokio::time::timeout(Duration::from_secs(3), tokio::net::lookup_host(host)).await;
        }
    });
    futures::future::join_all(lookups).await;
    let v: Value = ctx.http().get(format!("https://bash.ws/dnsleak/test/{id}?json")).timeout(t).send().await?.error_for_status()?.json().await?;
    Ok(parse_bashws(&v))
}

fn check(id: &str, label: &str, level: &str, value: impl Into<String>, detail: impl Into<String>) -> Value {
    json!({"id": id, "label": label, "level": level, "value": value.into(), "detail": detail.into()})
}

pub struct LeakInputs<'a> {
    pub public: &'a Value,
    pub home: Option<&'a Value>,
    pub vpn_on: bool,
    pub exit: bool,
    pub vpn_name: Option<&'a str>,
    pub dns: Option<&'a [(String, String)]>,
    pub ipv6: Option<&'a str>,
    /// IPVanish kill switch (None = not IPVanish / unknown).
    pub kill_switch: Option<bool>,
}

/// Turn the measurements into pass/warn/fail rows.
pub fn leak_checks(i: &LeakInputs) -> Vec<Value> {
    let hidden = i.vpn_on || i.exit;
    let ip = nonempty(&i.public["ip"]).unwrap_or("?");
    let isp = nonempty(&i.public["isp"]).unwrap_or("your ISP");
    let city = nonempty(&i.public["city"]).or_else(|| nonempty(&i.public["country"])).unwrap_or("somewhere");
    let home_ip = i.home.and_then(|h| nonempty(&h["ip"]));
    let home_isp = i.home.and_then(|h| nonempty(&h["isp"]));
    let mut out = vec![];
    out.push(if hidden && home_ip == Some(ip) {
        check("ip", "IP Address", "fail", ip, format!("Sites still see your home address ({isp}); traffic isn’t going through the tunnel."))
    } else if hidden {
        check("ip", "IP Address", "pass", ip, format!("Sites see {city}, {isp} — not your home connection."))
    } else {
        check("ip", "IP Address", "fail", ip, format!("Your home address ({isp}, {city}) is visible to every site."))
    });
    out.push(match i.dns {
        None => check("dns", "DNS", "warn", "Unknown", "The DNS leak test service didn’t answer; try again."),
        Some([]) => check("dns", "DNS", "warn", "Unknown", "No DNS lookups reached the test service."),
        Some(list) => {
            let (rip, org) = &list[0];
            let isp_home = home_isp.unwrap_or(if hidden { "" } else { isp });
            let leaking = list.iter().find(|(_, o)| !isp_home.is_empty() && same_org(o, isp_home));
            match (hidden, leaking) {
                (true, Some((lip, lorg))) => {
                    check("dns", "DNS", "fail", lorg.clone(), format!("Windows still asks {lip} outside the tunnel, so {lorg} sees every site you visit."))
                }
                (true, None) => check("dns", "DNS", "pass", org.clone(), format!("Lookups go to {rip} ({org}), not your ISP.")),
                (false, Some((lip, lorg))) => check("dns", "DNS", "fail", lorg.clone(), format!("{lip} can log every site this PC looks up.")),
                (false, None) => check("dns", "DNS", "warn", org.clone(), format!("Lookups go to {rip} ({org}); your ISP still sees which sites you connect to.")),
            }
        }
    });
    out.push(match (hidden, i.ipv6) {
        (true, Some(v6)) => check("ipv6", "IPv6", "fail", "Visible", format!("{v6} bypasses the tunnel and identifies your network.")),
        (false, Some(v6)) => check("ipv6", "IPv6", "warn", "Visible", format!("{v6} identifies your home network.")),
        (true, None) => check("ipv6", "IPv6", "pass", "Blocked", "IPv6 traffic can’t bypass the tunnel."),
        (false, None) => check("ipv6", "IPv6", "pass", "None", "This network has no IPv6 route, so nothing leaks over it."),
    });
    if let Some(ks) = i.kill_switch {
        let on = i.vpn_on && i.vpn_name == Some("IPVanish");
        out.push(if ks {
            if on {
                check("killswitch", "Kill Switch", "pass", "Armed", "Internet stops if the tunnel drops, so nothing leaks.")
            } else {
                check("killswitch", "Kill Switch", "warn", "Idle", "Only protects you while IPVanish is connected.")
            }
        } else {
            check("killswitch", "Kill Switch", "warn", "Off", format!("If the tunnel drops, traffic falls back to {}.", home_isp.unwrap_or("your ISP")))
        });
    }
    out
}

async fn ipv6(ctx: &Ctx) -> Option<String> {
    let r = ctx.http().get("https://api6.ipify.org?format=json").timeout(Duration::from_secs(5)).send().await.ok()?;
    let v: Value = r.json().await.ok()?;
    nonempty(&v["ip"]).filter(|s| s.contains(':')).map(String::from)
}

async fn h_leak_test(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    let t0 = Instant::now();
    let ran_ms = now_ms();
    let (vpn_on, exit) = tunnelled(&ctx);
    let (public, dns, v6, (settings, _)) = tokio::join!(public_ip(&ctx, true), dns_resolvers(&ctx), ipv6(&ctx), async {
        if ipvanish::installed() {
            (tokio::task::spawn_blocking(ipvanish::settings).await.ok().flatten(), ())
        } else {
            (None, ())
        }
    });
    let public = public?;
    let hm = home(&ctx);
    let cur = ctx.hub().latest("vpn");
    let dns = dns.map_err(|e| tracing::debug!("dns leak test: {e}")).ok();
    let checks = leak_checks(&LeakInputs {
        public: &public,
        home: hm.as_ref(),
        vpn_on,
        exit,
        vpn_name: cur.as_deref().and_then(|v| nonempty(&v["name"])),
        dns: dns.as_deref(),
        ipv6: v6.as_deref(),
        kill_switch: settings.and_then(|s| s.kill_switch),
    });
    let ok = checks.iter().all(|c| c["level"] == "pass");
    Ok(Json(json!({"ok": ok, "ran_ms": ran_ms, "duration_ms": t0.elapsed().as_millis() as i64, "public": public, "checks": checks})))
}

// ---------------------------------------------------------------- ping

#[derive(Deserialize)]
struct Loc {
    #[serde(default)]
    country_code: String,
    city: String,
}

#[derive(Deserialize)]
struct PingReq {
    servers: Vec<Loc>,
}

async fn h_ping(State(_ctx): State<Ctx>, Json(r): Json<PingReq>) -> ApiResult<Json<Value>> {
    if r.servers.is_empty() {
        return Err(ApiError::bad("servers is empty"));
    }
    let (_, cat) = ipvanish::load().await;
    let cat = cat.ok_or_else(|| ApiError::unsupported("IPVanish server list not found (is the IPVanish app installed?)"))?;
    let jobs = r.servers.into_iter().take(30).map(|l| {
        let city = ipvanish::find_city(&cat, &l.country_code, &l.city).cloned();
        async move {
            let load = city.as_ref().map(|c| c.load()).unwrap_or(0.0);
            let (ping, loss) = match city.as_ref().and_then(|c| c.best()) {
                Some(s) => platform::parse_ping(&platform::ping_raw(&s.ip).await, 3),
                None => (None, 100.0),
            };
            json!({"country_code": l.country_code, "city": l.city, "ping_ms": ping, "loss_pct": loss, "load": load})
        }
    });
    let results = futures::future::join_all(jobs).await;
    Ok(Json(json!({"results": results, "measured_ms": now_ms()})))
}

// ---------------------------------------------------------------- IPVanish settings (read-only)

async fn h_kill_switch() -> ApiResult<Json<Value>> {
    Err(ApiError::unsupported("IPVanish has no CLI or settings API; change the kill switch in the IPVanish app › Settings › Connection"))
}

async fn h_dns_protection() -> ApiResult<Json<Value>> {
    Err(ApiError::unsupported("IPVanish has no CLI or settings API; change DNS leak protection in the IPVanish app › Settings › Connection"))
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/vpn/public-ip", get(h_public_ip))
        .route("/vpn/leak-test", post(h_leak_test))
        .route("/vpn/ping", post(h_ping))
        .route("/vpn/history", get(h_history))
        .route("/vpn/kill-switch", post(h_kill_switch))
        .route("/vpn/dns-protection", post(h_dns_protection))
}

pub fn start(ctx: &Ctx) {
    hist_init(ctx);
    ctx.set_cap("vpn_leak_test", true);
    ctx.set_cap("vpn_history", true);
    ctx.set_cap("vpn_ping", ipvanish::installed());
    ctx.set_cap("vpn_kill_switch", false);
    ctx.set_cap("vpn_dns_protection", false);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn on(since: i64, bytes: i64) -> Value {
        json!({"connected": true, "name": "IPVanish", "since_ms": since, "ipvanish": {"city": "Chicago", "country": "United States"},
               "traffic": {"rx_bytes": bytes, "tx_bytes": 0}})
    }
    fn off() -> Value {
        json!({"connected": false, "name": null})
    }

    #[test]
    fn history_transitions() {
        let mut ev = vec![];
        transition(&mut ev, &off(), &on(1_000, 0), 1_000, Some("phone"));
        assert_eq!(ev[0].kind, "connect");
        assert_eq!(ev[0].by.as_deref(), Some("phone"));
        assert_eq!(ev[0].location.as_deref(), Some("Chicago, United States"));
        transition(&mut ev, &on(1_000, 0), &on(1_000, 5), 5_000, None); // no change
        assert_eq!(ev.len(), 1);
        // unrequested disconnect + quick reconnect → drop/reconnect
        transition(&mut ev, &on(1_000, 500), &off(), 61_000, None);
        assert_eq!((ev[1].kind.as_str(), ev[1].duration_s, ev[1].bytes, ev[1].by.as_deref()), ("disconnect", Some(60), Some(500), Some("pc")));
        transition(&mut ev, &off(), &on(100_000, 0), 100_000, None);
        assert_eq!((ev[1].kind.as_str(), ev[1].by.as_deref()), ("drop", None));
        assert_eq!((ev[2].kind.as_str(), ev[2].by.as_deref()), ("reconnect", None));
        // requested disconnect stays a disconnect
        transition(&mut ev, &on(100_000, 0), &off(), 200_000, Some("agent"));
        transition(&mut ev, &off(), &on(210_000, 0), 210_000, None);
        assert_eq!(ev[3].kind, "disconnect");
        assert_eq!(ev[4].kind, "connect");
        // switching connections = disconnect + connect
        let other = json!({"connected": true, "name": "Work", "since_ms": 300_000});
        transition(&mut ev, &on(210_000, 0), &other, 300_000, None);
        assert_eq!((ev[5].kind.as_str(), ev[6].kind.as_str(), ev[6].name.as_str()), ("disconnect", "connect", "Work"));
        assert_eq!(ev[6].location, None);
    }

    #[test]
    fn per_day() {
        let utc = |t: i64| t - t.rem_euclid(DAY_MS);
        let d0 = 20_000 * DAY_MS; // some UTC midnight
        let ev = |ts: i64, kind: &str, dur: Option<i64>, bytes: Option<i64>| VpnEvent {
            ts,
            kind: kind.into(),
            name: "IPVanish".into(),
            location: None,
            duration_s: dur,
            bytes,
            by: None,
        };
        let events = vec![
            // day 0 22:00 → day 1 02:00, 4 GB → 2 GB per day
            ev(d0 + 22 * 3_600_000, "connect", None, None),
            ev(d0 + DAY_MS + 2 * 3_600_000, "drop", Some(4 * 3600), Some(4_000)),
            // a disconnect without its connect (older than the log) uses duration_s
            ev(d0 + DAY_MS + 10 * 3_600_000, "disconnect", Some(3600), Some(100)),
        ];
        let now = d0 + 2 * DAY_MS + 3_600_000; // day 2 01:00, connected since 00:30
        let d = days(&events, Some((d0 + 2 * DAY_MS + 1_800_000, 50)), now, 3, &utc);
        assert_eq!(d.len(), 3);
        assert_eq!(d[0], json!({"day": d0, "bytes": 2000, "connected_s": 7200, "drops": 0}));
        assert_eq!(d[1], json!({"day": d0 + DAY_MS, "bytes": 2100, "connected_s": 7200 + 3600, "drops": 1}));
        assert_eq!(d[2], json!({"day": d0 + 2 * DAY_MS, "bytes": 50, "connected_s": 1800, "drops": 0}));
    }

    #[test]
    fn public_ip_parsers() {
        let v = json!({"status": "success", "query": "216.131.83.3", "city": "Chicago", "regionName": "Illinois", "country": "United States",
                       "countryCode": "US", "isp": "Datacamp Limited", "org": "", "proxy": false, "hosting": true});
        let p = parse_ip_api(&v, 7).unwrap();
        assert_eq!(p["vpn"], true);
        assert_eq!(p["region"], "Illinois");
        assert!(parse_ip_api(&json!({"status": "fail", "message": "quota"}), 7).is_none());
        let w = json!({"success": true, "ip": "1.2.3.4", "city": "West Lafayette", "region": "Indiana", "country": "United States", "country_code": "US",
                       "connection": {"isp": "Comcast Cable Communications, LLC"}});
        assert_eq!(parse_ipwho(&w, 1).unwrap()["isp"], "Comcast Cable Communications, LLC");
        assert!(same_org("Comcast Cable Communications, LLC", "Comcast Cable"));
        assert!(!same_org("Cloudflare, Inc.", "Comcast Cable"));
        let b = json!([{"ip": "1.2.3.4", "type": "ip"}, {"ip": "75.75.75.75", "asn": "Comcast Cable", "type": "dns"}, {"type": "conclusion", "ip": "DNS may be leaking"}]);
        assert_eq!(parse_bashws(&b), vec![("75.75.75.75".to_string(), "Comcast Cable".to_string())]);
    }

    #[test]
    fn leak_rows() {
        let public = json!({"ip": "216.131.83.3", "city": "Chicago", "isp": "Datacamp Limited", "vpn": true});
        let home = json!({"ip": "1.2.3.4", "isp": "Comcast Cable Communications, LLC"});
        let leaky = vec![("75.75.75.75".to_string(), "Comcast Cable".to_string())];
        let mut i = LeakInputs { public: &public, home: Some(&home), vpn_on: true, exit: false, vpn_name: Some("IPVanish"), dns: Some(&leaky), ipv6: None, kill_switch: Some(false) };
        let c = leak_checks(&i);
        let levels: Vec<&str> = c.iter().map(|x| x["level"].as_str().unwrap()).collect();
        assert_eq!(levels, ["pass", "fail", "pass", "warn"]);
        assert_eq!(c[1]["value"], "Comcast Cable");
        let good = vec![("198.18.0.1".to_string(), "Datacamp Limited".to_string())];
        i.dns = Some(&good);
        i.kill_switch = Some(true);
        assert!(leak_checks(&i).iter().all(|x| x["level"] == "pass"));
        i.vpn_on = false;
        i.kill_switch = None;
        i.ipv6 = Some("2601::1");
        let c = leak_checks(&i);
        assert_eq!(c.len(), 3);
        assert_eq!((c[0]["level"].as_str(), c[2]["level"].as_str()), (Some("fail"), Some("warn")));
    }
}
