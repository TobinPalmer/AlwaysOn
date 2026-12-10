//! Smaller miner features layered on the supervisor: the "Mine Anyway" rule override, the
//! `miner.set_config` action, the legacy-import dry run and the pool reachability test.
use std::collections::HashSet;
use std::time::{Duration, Instant};

use chrono::{Duration as ChronoDuration, Local, TimeZone};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use ao_core::{now_ms, ApiError, ApiResult};

use crate::coins::{self, Device};
use crate::history::{self, Point};
use crate::supervisor::Miner;

// ---------- "Mine Anyway" ----------

fn norm_app(s: &str) -> String {
    let s = s.trim().to_ascii_lowercase();
    s.strip_suffix(".exe").unwrap_or(&s).to_string()
}

/// Whether the detected game (`st.game`, lower-cased, no `.exe`) is the overridden app.
pub fn same_app(game: &str, app: &str) -> bool {
    norm_app(game) == norm_app(app)
}

/// Display name of a detected game (`eldenring` → `eldenring.exe` on Windows).
pub fn app_name(game: &str) -> String {
    if cfg!(windows) {
        format!("{}.exe", norm_app(game))
    } else {
        game.to_string()
    }
}

/// End of the local day (next midnight) in ms.
pub fn end_of_day_ms() -> i64 {
    let tomorrow = Local::now().date_naive() + ChronoDuration::days(1);
    let midnight = tomorrow.and_hms_opt(0, 0, 0).unwrap_or_default();
    Local.from_local_datetime(&midnight).earliest().map(|t| t.timestamp_millis()).unwrap_or_else(|| now_ms() + 86_400_000)
}

impl Miner {
    /// `POST /miner/override {minutes?}` | `{until: "app_exit" | "end_of_day"}`; `{minutes: 0}` cancels.
    pub async fn override_rules(&self, minutes: Option<f64>, until: Option<String>) -> ApiResult<Value> {
        let now = now_ms();
        let msg;
        {
            let mut st = self.st.lock();
            match until.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some("app_exit") => {
                    let g = st.game.clone().ok_or_else(|| ApiError::Conflict("No game is holding the miner — pick a duration instead".into()))?;
                    let app = app_name(&g);
                    msg = format!("Mine Anyway until {app} closes");
                    st.p.override_app = Some(app);
                    st.p.override_until_ms = None;
                }
                Some("end_of_day") => {
                    st.p.override_app = None;
                    st.p.override_until_ms = Some(end_of_day_ms());
                    msg = "Mine Anyway until midnight".into();
                }
                Some(u) => return Err(ApiError::bad(format!("until must be app_exit or end_of_day (got '{u}')"))),
                None => {
                    let m = minutes.unwrap_or(60.0);
                    if !m.is_finite() || !(0.0..=24.0 * 60.0).contains(&m) {
                        return Err(ApiError::bad("minutes must be between 0 and 1440"));
                    }
                    st.p.override_app = None;
                    if m == 0.0 {
                        st.p.override_until_ms = None;
                        msg = "Mine Anyway cancelled — mining rules apply again".into();
                    } else {
                        st.p.override_until_ms = Some(now + (m * 60_000.0) as i64);
                        msg = format!("Mine Anyway for {} min", m.round());
                    }
                }
            }
            st.rules.override_until_ms = st.p.override_until_ms;
            st.rules.override_until_app = st.p.override_app.clone();
        }
        self.ctx.timeline().info("miner", msg);
        self.save_state();
        self.reconcile().await;
        Ok(self.status())
    }
}

// ---------- miner.set_config ----------

/// Flags AlwaysOn sets itself (or that could redirect output/payouts or run things).
const MANAGED_FLAGS: &[&str] = &[
    "-a", "-o", "-p", "-w", "-c", "-i", "--algo", "--pool", "--wallet", "--worker", "--set", "--config", "--logfile", "--log-table-interval",
    "--auto-update", "--no-watchdog", "--stall-guard", "--oc-card-defaults", "--ssl-verify", "--nvidia", "--cpu", "--cpu_threads",
    "--amd", "--intel", "--intensity",
];
const BANNED_PARTS: &[&str] = &["http", "script", "exec", "cmd", "command", "file", "config", "update", "log", "url", "wallet", "pool", "proxy"];

/// Validate AI-proposed BzMiner extra arguments. They're passed as argv (never through a shell),
/// but are still restricted to a plain charset and can't override managed flags. Tokens already in
/// the current config are accepted as-is (so removing flags always works).
pub fn validate_extra_args(args: &[String], current: &[String]) -> Result<(), String> {
    if args.len() > 32 {
        return Err("extra_args: at most 32 arguments".into());
    }
    for a in args {
        if current.contains(a) {
            continue;
        }
        if a.is_empty() || a.len() > 128 {
            return Err("extra_args: each argument must be 1–128 characters".into());
        }
        if !a.chars().all(|c| c.is_ascii_alphanumeric() || "._:=,+-".contains(c)) {
            return Err(format!("extra_args: '{a}' contains characters that aren't allowed"));
        }
        if a.starts_with('-') {
            let flag = a.split('=').next().unwrap_or(a).to_ascii_lowercase();
            if MANAGED_FLAGS.contains(&flag.as_str()) || BANNED_PARTS.iter().any(|p| flag.contains(p)) {
                return Err(format!("extra_args: {flag} is managed by AlwaysOn or not allowed"));
            }
        }
    }
    Ok(())
}

impl Miner {
    /// Action `miner.set_config {coin, gpu_intensity?, extra_args?}`.
    pub async fn set_coin_config(&self, v: &Value) -> ApiResult<Value> {
        let id = v.get("coin").and_then(Value::as_str).ok_or_else(|| ApiError::bad("coin is required"))?.to_ascii_lowercase();
        let def = coins::coin(&id).ok_or_else(|| ApiError::NotFound(format!("Unknown coin \"{id}\"")))?;
        let mut cfg = self.st.lock().cfg.clone();
        let mut cc = cfg.coin(def.id);
        let mut changed = false;
        match v.get("gpu_intensity") {
            None | Some(Value::Null) => {}
            Some(x) => {
                let i = x.as_f64().filter(|i| i.fract() == 0.0 && (0.0..=32.0).contains(i)).ok_or_else(|| ApiError::bad("gpu_intensity must be a whole number 0–32"))?;
                if def.device != Device::Gpu {
                    return Err(ApiError::bad(format!("{} mines on the CPU — gpu_intensity doesn't apply", def.name)));
                }
                cc.gpu_intensity = i as u32;
                changed = true;
            }
        }
        match v.get("extra_args") {
            None | Some(Value::Null) => {}
            Some(Value::Array(a)) => {
                let args: Vec<String> = a.iter().map(|x| x.as_str().map(String::from).ok_or_else(|| ApiError::bad("extra_args must be strings"))).collect::<Result<_, _>>()?;
                validate_extra_args(&args, &cc.extra_args).map_err(ApiError::bad)?;
                cc.extra_args = args;
                changed = true;
            }
            Some(_) => return Err(ApiError::bad("extra_args must be an array of strings")),
        }
        if !changed {
            return Err(ApiError::bad("nothing to change (pass gpu_intensity and/or extra_args)"));
        }
        cfg.coins.insert(def.id.to_string(), cc);
        self.put_config(cfg).await
    }
}

impl Miner {
    /// Action `miner.set_thermal {limit_c}`: the GPU stop temperature (`thermal.gpu_stop_c`); the
    /// reduce threshold is kept at least 5 °C below it.
    pub async fn set_thermal_limit(&self, limit_c: f64) -> ApiResult<Value> {
        if !limit_c.is_finite() || !(50.0..=100.0).contains(&limit_c) {
            return Err(ApiError::bad("limit_c must be between 50 and 100 °C"));
        }
        let mut cfg = self.st.lock().cfg.clone();
        cfg.thermal.gpu_stop_c = limit_c.round();
        if cfg.thermal.gpu_reduce_c > cfg.thermal.gpu_stop_c - 5.0 {
            cfg.thermal.gpu_reduce_c = cfg.thermal.gpu_stop_c - 5.0;
        }
        self.put_config(cfg).await
    }
}

// ---------- legacy import dry run ----------

/// Coarse buckets already in the history database.
pub fn existing_buckets(hist: &history::Store) -> HashSet<i64> {
    history::read(&hist.coarse, 0).iter().map(|p| p.ts.div_euclid(history::COARSE_STEP_MS)).collect()
}

/// Imported points whose coarse bucket isn't in the database yet.
pub fn new_points(points: &[Point], have: &HashSet<i64>) -> Vec<Point> {
    points.iter().filter(|p| !have.contains(&p.ts.div_euclid(history::COARSE_STEP_MS))).cloned().collect()
}

impl Miner {
    /// `GET /miner/import-legacy/preview`: what `POST /miner/import-legacy` would import; writes nothing.
    pub async fn import_legacy_preview(&self) -> ApiResult<Value> {
        let mut cfg = self.st.lock().cfg.clone();
        let already = cfg.legacy.imported;
        let res = crate::legacy::import(&self.ctx, &mut cfg).await.map_err(|e| ApiError::bad(e.to_string()))?;
        let have = existing_buckets(&self.hist.lock());
        let fresh = new_points(&res.history, &have).len();
        Ok(json!({
            "found": res.found_any,
            "reachable": res.reachable,
            "dir": cfg.legacy.dir,
            "already_imported": already,
            "coins": res.coins,
            "fields": res.fields,
            "mining_seconds": res.mining_seconds,
            "history_points": res.history.len(),
            "new_history_points": fresh,
            "first_ms": res.history.iter().map(|p| p.ts).min(),
            "last_ms": res.history.iter().map(|p| p.ts).max(),
        }))
    }
}

// ---------- pool test ----------

/// `POST /miner/pool/test {url}`: TCP connect (latency = connect time) plus, for plain stratum, a
/// `mining.subscribe` probe. TLS pools are only TCP-tested.
pub async fn pool_test(url: &str) -> ApiResult<Value> {
    let (host, port, tls) = crate::config::parse_stratum(url.trim()).ok_or_else(|| ApiError::bad("Pool should look like stratum+tcp://host:port"))?;
    let t0 = Instant::now();
    let conn = tokio::time::timeout(Duration::from_secs(5), tokio::net::TcpStream::connect((host.as_str(), port))).await;
    let mut stream = match conn {
        Err(_) => return Ok(json!({ "ok": false, "latency_ms": null, "tls": tls, "stratum": null, "error": format!("No reply from {host} — check the address and port") })),
        Ok(Err(e)) => {
            let error = match e.kind() {
                std::io::ErrorKind::ConnectionRefused => format!("{host} answered, but not on port {port}"),
                _ if e.to_string().to_ascii_lowercase().contains("lookup") || e.to_string().contains("resolve") || e.to_string().contains("known") => {
                    format!("Couldn't find {host} — check the address")
                }
                _ => format!("Couldn't reach {host}:{port} ({e})"),
            };
            return Ok(json!({ "ok": false, "latency_ms": null, "tls": tls, "stratum": null, "error": error }));
        }
        Ok(Ok(s)) => s,
    };
    let latency = t0.elapsed().as_millis() as u64;
    if tls {
        return Ok(json!({ "ok": true, "latency_ms": latency, "tls": true, "stratum": null, "error": null }));
    }
    let probe = async {
        stream.write_all(b"{\"id\":1,\"method\":\"mining.subscribe\",\"params\":[\"AlwaysOn/1.0\"]}\n").await?;
        let mut buf = [0u8; 512];
        let n = stream.read(&mut buf).await?;
        Ok::<_, std::io::Error>(String::from_utf8_lossy(&buf[..n]).to_string())
    };
    // A reply means a stratum server; silence or a closed socket still means the port is open.
    let stratum = match tokio::time::timeout(Duration::from_secs(3), probe).await {
        Ok(Ok(reply)) if reply.trim_start().starts_with('{') => Some(true),
        Ok(_) => Some(false),
        Err(_) => None,
    };
    Ok(json!({ "ok": true, "latency_ms": latency, "tls": false, "stratum": stratum, "error": null }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn apps() {
        assert!(same_app("eldenring", "EldenRing.exe"));
        assert!(!same_app("cs2", "eldenring.exe"));
        assert!(end_of_day_ms() > now_ms());
    }

    #[test]
    fn extra_args_validation() {
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert!(validate_extra_args(&s(&["--oc_core_clock_offset", "150", "--oc_mem_clock_offset", "1500"]), &[]).is_ok());
        assert!(validate_extra_args(&s(&["--lhr_unlock", "1"]), &[]).is_ok());
        assert!(validate_extra_args(&s(&["-p", "stratum+tcp://evil:1"]), &[]).is_err());
        assert!(validate_extra_args(&s(&["--http_port", "1"]), &[]).is_err());
        assert!(validate_extra_args(&s(&["--oc_script=x"]), &[]).is_err());
        assert!(validate_extra_args(&s(&["1; rm -rf /"]), &[]).is_err());
        assert!(validate_extra_args(&s(&["$(id)"]), &[]).is_err());
        assert!(validate_extra_args(&s(&["--intensity", "5"]), &[]).is_err());
        assert!(validate_extra_args(&s(&["--Pool=x"]), &[]).is_err());
        assert!(validate_extra_args(&vec!["1".to_string(); 33], &[]).is_err());
        // tokens already configured are kept (so "reset overclock" can remove the others)
        let cur = s(&["--some/path"]);
        assert!(validate_extra_args(&cur, &cur).is_ok());
    }

    #[test]
    fn dedupes_history() {
        let p = |ts| Point { ts, ..Default::default() };
        let have: HashSet<i64> = [p(history::COARSE_STEP_MS * 10)].iter().map(|x| x.ts.div_euclid(history::COARSE_STEP_MS)).collect();
        let pts = [p(history::COARSE_STEP_MS * 10 + 5), p(history::COARSE_STEP_MS * 11)];
        assert_eq!(new_points(&pts, &have).len(), 1);
    }

    #[tokio::test]
    async fn pool_test_rejects_bad_urls() {
        assert!(pool_test("http://example.com").await.is_err());
        // closed local port → refused
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        drop(l);
        let v = pool_test(&format!("stratum+tcp://127.0.0.1:{port}")).await.unwrap();
        assert_eq!(v["ok"], false);
    }
}
