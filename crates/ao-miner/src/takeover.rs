//! `POST /miner/coin/{id}/takeover`: adopt a BzMiner started outside AlwaysOn without a
//! stop/start gap. Finds its Linux process (inside WSL on Windows), copies its flags into the coin
//! config, and supervises the running process from then on: Stop kills it, and if it exits the
//! supervisor relaunches it with the same settings. Its earlier output isn't available.

use std::time::Duration;

use ao_core::{cmd, ApiError, ApiResult};
use serde_json::{json, Value};

use crate::coins::{self, Device};
use crate::config::{parse_stratum, CoinConfig};
use crate::extras::validate_extra_args;
use crate::proc;
use crate::supervisor::Miner;

/// Lists every BzMiner process: pid, exe, cwd and argv (one `ARG` line per argument).
const SCAN: &str = r#"for d in /proc/[0-9]*; do
  e=$(readlink "$d/exe" 2>/dev/null) || continue
  case "${e##*/}" in bzminer*) ;; *) continue;; esac
  echo "PID ${d#/proc/}"; echo "EXE $e"; echo "CWD $(readlink "$d/cwd" 2>/dev/null)"
  tr '\0' '\n' < "$d/cmdline" 2>/dev/null | while IFS= read -r a; do printf 'ARG %s\n' "$a"; done
  echo END
done"#;

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Found {
    pub pid: u32,
    pub exe: String,
    pub cwd: String,
    /// argv including argv[0]
    pub args: Vec<String>,
}

/// Output of [`SCAN`] → processes.
pub fn parse_scan(out: &str) -> Vec<Found> {
    let mut v = Vec::new();
    let mut cur: Option<Found> = None;
    for line in out.lines() {
        let line = line.trim_end_matches('\r');
        if let Some(p) = line.strip_prefix("PID ") {
            if let Some(f) = cur.take() {
                v.push(f);
            }
            cur = p.trim().parse().ok().map(|pid| Found { pid, ..Default::default() });
        } else if let Some(f) = cur.as_mut() {
            if let Some(e) = line.strip_prefix("EXE ") {
                f.exe = e.trim_end_matches(" (deleted)").to_string();
            } else if let Some(c) = line.strip_prefix("CWD ") {
                f.cwd = c.to_string();
            } else if let Some(a) = line.strip_prefix("ARG ") {
                f.args.push(a.to_string());
            } else if line == "ARG" {
                f.args.push(String::new());
            } else if line == "END" {
                v.push(cur.take().unwrap());
            }
        }
    }
    v.extend(cur);
    v
}

/// Settings recovered from a BzMiner command line.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Parsed {
    pub algo: Option<String>,
    pub pool: Option<String>,
    pub wallet: Option<String>,
    pub worker: Option<String>,
    pub http_port: Option<u16>,
    pub intensity: Option<u32>,
    pub cpu_threads: Option<u32>,
    pub config_file: bool,
    /// Flags kept as `extra_args`.
    pub extra: Vec<String>,
    /// Flags that couldn't be kept (not allowed in `extra_args`, or positional junk).
    pub dropped: Vec<String>,
}

/// Flags AlwaysOn sets itself on every launch: recognised and not copied.
const OURS: &[&str] = &[
    "-o", "--log-table-interval", "--auto-update", "--no-watchdog", "--stall-guard", "--oc-card-defaults", "--logfile", "--amd",
    "--intel", "--nvidia", "--cpu", "--ssl-verify", "--disable_huge_pages", "--http_enabled", "--http_address",
];

fn is_flag(t: &str) -> bool {
    t.starts_with('-') && t.len() > 1 && t.parse::<f64>().is_err()
}

/// Parse BzMiner argv (without argv[0]). `current` = the coin's current `extra_args` (always allowed).
pub fn parse_args(args: &[String], current: &[String]) -> Parsed {
    let mut p = Parsed::default();
    let mut i = 0;
    while i < args.len() {
        let t = &args[i];
        i += 1;
        if !is_flag(t) {
            p.dropped.push(t.clone());
            continue;
        }
        let (flag, inline) = match t.split_once('=') {
            Some((f, v)) if f.starts_with("--") => (f.to_ascii_lowercase(), Some(v.to_string())),
            _ => (t.to_ascii_lowercase(), None),
        };
        let mut vals: Vec<String> = inline.into_iter().collect();
        while i < args.len() && !is_flag(&args[i]) {
            vals.push(args[i].clone());
            i += 1;
        }
        let first = vals.first().cloned();
        match flag.as_str() {
            "-a" | "--algo" => p.algo = first,
            "-p" | "--pool" => p.pool = first,
            "-w" | "--wallet" => p.wallet = first,
            "--worker" => p.worker = first,
            "-i" | "--intensity" => p.intensity = first.and_then(|v| v.parse().ok()).filter(|v| *v <= 32),
            "--cpu_threads" => p.cpu_threads = first.and_then(|v| v.parse().ok()).filter(|v| *v <= 256),
            "--http_port" => p.http_port = first.and_then(|v| v.parse().ok()),
            "--set" => {
                for kv in &vals {
                    if let Some(port) = kv.strip_prefix("http_port=") {
                        p.http_port = port.parse().ok();
                    }
                }
            }
            "-c" | "--config" => p.config_file = true,
            f if OURS.contains(&f) => {}
            _ => {
                let mut group = vec![t.clone()];
                group.extend(vals.iter().filter(|_| !t.contains('=')).cloned());
                if p.extra.len() + group.len() <= 32 && validate_extra_args(&group, current).is_ok() {
                    p.extra.extend(group);
                } else {
                    p.dropped.push(group.join(" "));
                }
            }
        }
    }
    p
}

/// The process serving `api_port` (explicit `http_port`), else the only BzMiner without one.
/// Processes mining another algorithm are never picked.
pub fn pick(found: &[Found], api_port: u16, algo: &str) -> Option<(Found, Parsed)> {
    let parsed: Vec<(Found, Parsed)> = found
        .iter()
        .map(|f| (f.clone(), parse_args(f.args.get(1..).unwrap_or(&[]), &[])))
        .filter(|(_, p)| p.algo.as_deref().is_none_or(|a| a.eq_ignore_ascii_case(algo)))
        .collect();
    if let Some(hit) = parsed.iter().find(|(_, p)| p.http_port == Some(api_port)) {
        return Some(hit.clone());
    }
    let no_port: Vec<_> = parsed.iter().filter(|(_, p)| p.http_port.is_none()).collect();
    (no_port.len() == 1).then(|| no_port[0].clone())
}

impl Miner {
    pub async fn takeover(&self, id: &str) -> ApiResult<Value> {
        let def = coins::coin(id).ok_or_else(|| ApiError::NotFound(format!("Unknown coin \"{id}\"")))?;
        self.check_can_mine()?;
        {
            let st = self.st.lock();
            let rt = &st.coins[def.id];
            if rt.proc.is_some() {
                return Err(ApiError::Conflict(format!("AlwaysOn already runs {}", def.name)));
            }
            if !rt.external {
                return Err(ApiError::Conflict(format!("No BzMiner started outside AlwaysOn is running {}", def.name)));
            }
        }
        let out = cmd::linux(&self.ctx, SCAN, false, Duration::from_secs(20)).await;
        let mut cfg = self.st.lock().cfg.clone();
        let cur = cfg.coin(def.id);
        let Some((found, parsed)) = pick(&parse_scan(&out.stdout), cur.api_port, def.algo) else {
            return Err(ApiError::Conflict(format!(
                "Couldn't find the {} BzMiner process (it may run as another user or outside {}) — stop it, then start {} here",
                def.name,
                if cfg!(windows) { "WSL" } else { "this session" },
                def.name
            )));
        };
        if parsed.config_file {
            return Err(ApiError::Conflict(format!(
                "That BzMiner reads its settings from a config file (-c), which AlwaysOn can't copy — stop it, then start {} here",
                def.name
            )));
        }
        // Copy its settings, keeping ours where it doesn't say.
        let parsed = parse_args(found.args.get(1..).unwrap_or(&[]), &cur.extra_args);
        let mut cc: CoinConfig = cur.clone();
        cc.enabled = true;
        if let Some(w) = parsed.wallet.clone().filter(|w| !w.is_empty()) {
            cc.wallet = w;
        }
        if cc.wallet.trim().is_empty() {
            return Err(ApiError::Conflict(format!("Couldn't read a wallet from that BzMiner's command line — set the {} wallet first", def.name)));
        }
        if let Some(pool) = parsed.pool.clone() {
            if parse_stratum(&pool).is_none() {
                return Err(ApiError::Conflict(format!("Its pool \"{pool}\" isn't a stratum URL AlwaysOn understands")));
            }
            cc.pool = pool;
        }
        if let Some(w) = parsed.worker.clone() {
            cc.worker = w;
        }
        if def.device == Device::Gpu {
            cc.gpu_intensity = parsed.intensity.unwrap_or(0);
        } else if let Some(t) = parsed.cpu_threads {
            cc.cpu_threads = t;
        }
        cc.extra_args = parsed.extra.clone();
        cfg.coins.insert(def.id.to_string(), cc.clone());
        let binary_missing = self.st.lock().binary_ok == Some(false);
        let path_changed = binary_missing && !found.exe.is_empty() && found.exe != cfg.bzminer_path;
        if path_changed {
            cfg.bzminer_path = found.exe.clone();
        }
        cfg.validate().map_err(|e| ApiError::Conflict(format!("Its settings aren't valid here: {e}")))?;

        let sink: proc::LineSink = std::sync::Arc::new(|_: &str, _: &str| {});
        let p = proc::adopt(&self.ctx, found.pid, sink).map_err(|e| ApiError::internal(format!("couldn't watch the miner process: {e}")))?;
        self.ctx.save_module_config("miner", &cfg)?;
        {
            let mut st = self.st.lock();
            st.cfg = cfg;
            if path_changed {
                st.binary_ok = Some(true);
            }
            st.p.desired.insert(def.id.to_string());
            st.p.paused.remove(def.id);
            let now = ao_core::now_ms();
            let rt = st.coins.get_mut(def.id).unwrap();
            rt.proc = Some(p);
            rt.external = false;
            rt.failed = false;
            rt.restarts = 0;
            rt.next_retry_ms = None;
            rt.error = None;
            rt.restart_pending = false;
            rt.use_backup = false;
            if rt.api.as_ref().is_some_and(|a| a.state == "mining") {
                rt.mining_since.get_or_insert(now);
            }
        }
        self.push_log(def.id, "stdout", &format!("AlwaysOn took over this BzMiner (pid {}). Its output shows here after its next restart.", found.pid));
        self.ctx
            .timeline()
            .info("miner", format!("Took over the {} BzMiner started outside AlwaysOn (pid {}), keeping its settings", def.symbol, found.pid));
        self.save_state();
        self.reconcile().await;
        let mut v = self.status();
        v["takeover"] = json!({
            "coin": def.id,
            "pid": found.pid,
            "pool": cc.pool,
            "worker": cc.worker,
            "gpu_intensity": cc.gpu_intensity,
            "extra_args": cc.extra_args,
            "dropped_args": parsed.dropped,
            "bzminer_path": if path_changed { Some(found.exe) } else { None },
        });
        Ok(v)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    const SCAN_OUT: &str = "PID 4242\nEXE /home/tobin/.local/bin/bzminer\nCWD /home/tobin/pearl\nARG /home/tobin/.local/bin/bzminer\nARG -a\nARG pearl\nARG -p\nARG stratum+tcp://us.pearl.herominers.com:1200\nARG -w\nARG prlWALLET123\nARG --worker\nARG rig1\nARG --set\nARG http_port=4014\nARG --intensity\nARG 24\nARG --lock_core_clock\nARG 1800\nARG --nc\nARG 1\nEND\nPID 5000\nEXE /opt/bzminer/bzminer (deleted)\nCWD /\nARG bzminer\nARG -a\nARG ergo\nARG --http_port=4015\nEND\n";

    #[test]
    fn scans_processes() {
        let f = parse_scan(SCAN_OUT);
        assert_eq!(f.len(), 2);
        assert_eq!(f[0].pid, 4242);
        assert_eq!(f[0].args.len(), 17);
        assert_eq!(f[1].exe, "/opt/bzminer/bzminer");
        assert!(parse_scan("").is_empty());
        assert_eq!(parse_scan("PID 7\nARG x\n").len(), 1); // truncated output
    }

    #[test]
    fn parses_flags() {
        let f = parse_scan(SCAN_OUT);
        let p = parse_args(&f[0].args[1..], &[]);
        assert_eq!(p.algo.as_deref(), Some("pearl"));
        assert_eq!(p.pool.as_deref(), Some("stratum+tcp://us.pearl.herominers.com:1200"));
        assert_eq!(p.wallet.as_deref(), Some("prlWALLET123"));
        assert_eq!(p.worker.as_deref(), Some("rig1"));
        assert_eq!(p.http_port, Some(4014));
        assert_eq!(p.intensity, Some(24));
        assert_eq!(p.extra, s(&["--lock_core_clock", "1800", "--nc", "1"]));
        assert!(p.dropped.is_empty());
        // Our own launch flags are recognised, unsafe ones dropped, config files flagged.
        let p = parse_args(
            &s(&["stray", "-a", "ergo", "-o", "log", "--auto-update", "off", "--no-watchdog", "--nvidia", "1", "--script_url", "http://x", "-c", "c.txt"]),
            &[],
        );
        assert!(p.extra.is_empty());
        assert_eq!(p.dropped, s(&["stray", "--script_url http://x"]));
        assert!(p.config_file);
        // Negative numbers are values.
        let p = parse_args(&s(&["--oc_mem_offset", "-500"]), &[]);
        assert_eq!(p.extra, s(&["--oc_mem_offset", "-500"]));
    }

    #[test]
    fn picks_by_port_then_sole_process() {
        let f = parse_scan(SCAN_OUT);
        assert_eq!(pick(&f, 4014, "pearl").unwrap().0.pid, 4242);
        assert_eq!(pick(&f, 4015, "ergo").unwrap().0.pid, 5000);
        assert!(pick(&f, 4015, "pearl").is_none()); // wrong algo on that port
        let lone = vec![Found { pid: 9, args: s(&["bzminer", "-a", "ergo"]), ..Default::default() }];
        assert_eq!(pick(&lone, 4015, "ergo").unwrap().0.pid, 9);
        assert!(pick(&lone, 4014, "pearl").is_none());
    }
}
