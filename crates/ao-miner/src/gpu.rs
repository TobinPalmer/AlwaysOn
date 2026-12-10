//! Live GPU tuning (`[miner] gpu_oc`) through the host's `nvidia-smi`: power limit (`-pl`) and a
//! locked core clock (`-lgc` / `-rgc`). Applied without restarting the miner. Both usually need
//! administrator rights (and many laptop GPUs refuse `-pl`); failures are reported, never elevated.
//! The memory clock offset has no sanctioned command-line interface on GeForce cards, so it is
//! reported as unsupported.
use std::sync::OnceLock;
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};

use ao_core::timeline::Level;
use ao_core::{now_ms, ApiError, ApiResult};

use crate::config::GpuOc;
use crate::supervisor::{Miner, State};

pub const MEM_OFFSET_UNSUPPORTED: &str =
    "Memory clock offset isn't supported: NVIDIA has no sanctioned command-line way to set it on GeForce cards (use the vendor's tuning app)";

/// What AlwaysOn last applied (`None` = left at / reset to the driver default).
#[derive(Debug, Clone, Default, Serialize)]
pub struct OcState {
    pub power_limit_w: Option<f64>,
    pub core_lock_mhz: Option<f64>,
    pub error: Option<String>,
    pub applied_ms: Option<i64>,
}

/// nvidia-smi is on the host and tuning is possible on this OS.
pub fn available() -> bool {
    static AVAILABLE: OnceLock<bool> = OnceLock::new();
    crate::platform::GPU_TUNING && *AVAILABLE.get_or_init(|| ao_core::cmd::which("nvidia-smi"))
}

pub fn status(st: &State) -> Value {
    let a = available();
    json!({
        "power_limit_w": st.gpu_oc.power_limit_w,
        "core_lock_mhz": st.gpu_oc.core_lock_mhz,
        "mem_offset_mhz": null,
        "configured": st.cfg.gpu_oc,
        "error": st.gpu_oc.error,
        "applied_ms": st.gpu_oc.applied_ms,
        "supported": { "power_limit": a, "core_lock": a, "mem_offset": false },
    })
}

/// A short, actionable message from failed nvidia-smi output.
pub fn smi_error(stdout: &str, stderr: &str) -> String {
    let text = format!("{stdout}\n{stderr}");
    let line = text.lines().map(str::trim).find(|l| !l.is_empty() && !l.starts_with("All done")).unwrap_or("nvidia-smi failed").to_string();
    let l = line.to_ascii_lowercase();
    if l.contains("insufficient permissions") || l.contains("administrator") || l.contains("root") {
        "Changing GPU limits needs administrator rights — run the AlwaysOn agent elevated (it won't elevate itself)".into()
    } else if l.contains("not supported") {
        format!("This GPU or driver doesn't allow it (common on laptop GPUs): {line}")
    } else {
        line.chars().take(200).collect()
    }
}

pub fn pl_args(watts: f64) -> Vec<String> {
    vec!["-i".into(), "0".into(), "-pl".into(), format!("{:.0}", watts.round())]
}

pub fn clock_args(mhz: Option<f64>) -> Vec<String> {
    match mhz {
        Some(m) => vec!["-i".into(), "0".into(), "-lgc".into(), format!("{0:.0},{0:.0}", m.round())],
        None => vec!["-i".into(), "0".into(), "-rgc".into()],
    }
}

async fn smi(args: &[String]) -> Result<(), String> {
    let a: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = ao_core::cmd::run("nvidia-smi", &a, Duration::from_secs(10)).await;
    // Some refusals ("... is not supported ... Treating as warning") exit 0.
    let refused = |s: &str| {
        let l = s.to_ascii_lowercase();
        l.contains("not supported") || l.contains("insufficient permissions")
    };
    if out.ok() && !refused(&out.stdout) && !refused(&out.stderr) {
        Ok(())
    } else {
        Err(smi_error(&out.stdout, &out.stderr))
    }
}

async fn default_power_limit() -> Option<f64> {
    let out = ao_core::cmd::run("nvidia-smi", &["-i", "0", "--query-gpu=power.default_limit", "--format=csv,noheader,nounits"], Duration::from_secs(5)).await;
    out.stdout.lines().next()?.trim().parse().ok()
}

impl Miner {
    /// Put `oc` on the GPU now. Fields that are `None` are reset to the driver default if
    /// AlwaysOn changed them before. Returns the combined error, if any (also kept in status).
    pub async fn apply_oc(&self, oc: GpuOc) -> Result<(), String> {
        let (prev, default) = {
            let st = self.st.lock();
            (st.gpu_oc.clone(), st.gpu.power_limit_default_w)
        };
        let mut next = prev.clone();
        let mut errs: Vec<String> = Vec::new();
        let wants = oc.power_limit_w.is_some() || oc.core_lock_mhz.is_some();
        if !available() {
            if wants {
                errs.push(if crate::platform::GPU_TUNING {
                    "GPU tuning needs nvidia-smi (NVIDIA driver) on the host".into()
                } else {
                    "GPU tuning isn't supported on this OS".into()
                });
            }
        } else {
            if oc.power_limit_w.is_some() || prev.power_limit_w.is_some() {
                let target = match oc.power_limit_w {
                    Some(w) => Some(w),
                    None => match default {
                        Some(d) => Some(d),
                        None => default_power_limit().await,
                    },
                };
                match target {
                    Some(w) => match smi(&pl_args(w)).await {
                        Ok(()) => next.power_limit_w = oc.power_limit_w,
                        Err(e) => errs.push(format!("Power limit: {e}")),
                    },
                    None => errs.push("Power limit: couldn't read the driver default to reset to".into()),
                }
            }
            if oc.core_lock_mhz.is_some() || prev.core_lock_mhz.is_some() {
                match smi(&clock_args(oc.core_lock_mhz)).await {
                    Ok(()) => next.core_lock_mhz = oc.core_lock_mhz,
                    Err(e) => errs.push(format!("Core clock lock: {e}")),
                }
            }
        }
        if oc.mem_offset_mhz.is_some() {
            errs.push(MEM_OFFSET_UNSUPPORTED.into());
        }
        let err = (!errs.is_empty()).then(|| errs.join(" · "));
        next.error = err.clone();
        next.applied_ms = Some(now_ms());
        let changed_err = prev.error != next.error;
        self.st.lock().gpu_oc = next;
        if changed_err {
            if let Some(e) = &err {
                self.notify(Level::Warning, "GPU tuning not fully applied", Some(e.clone()), false);
            }
        }
        err.map_or(Ok(()), Err)
    }

    /// Apply the configured `[miner] gpu_oc`.
    pub async fn apply_gpu_oc(&self) {
        let oc = self.st.lock().cfg.gpu_oc;
        let _ = self.apply_oc(oc).await;
    }

    /// `gpu.set_power_limit {watts}`: persist `gpu_oc.power_limit_w` and apply it live.
    /// `null` restores the driver default. On failure the previous setting is kept.
    pub async fn set_power_limit(&self, watts: Option<f64>) -> ApiResult<Value> {
        if !available() {
            return Err(ApiError::unsupported("GPU power limit (needs an NVIDIA GPU with nvidia-smi on Windows or Linux)"));
        }
        let mut cfg = self.st.lock().cfg.clone();
        let old = cfg.gpu_oc;
        cfg.gpu_oc.power_limit_w = watts.map(f64::round);
        cfg.gpu_oc.validate().map_err(ApiError::bad)?;
        let mut oc = cfg.gpu_oc;
        oc.mem_offset_mhz = None; // only the power limit is being changed here
        oc.core_lock_mhz = self.st.lock().gpu_oc.core_lock_mhz;
        if let Err(e) = self.apply_oc(oc).await {
            if e.contains("Power limit:") {
                return Err(ApiError::Conflict(e));
            }
        }
        self.ctx.save_module_config("miner", &cfg).map_err(ApiError::internal)?;
        let label = cfg.gpu_oc.power_limit_w.map(|w| format!("{w:.0} W")).unwrap_or_else(|| "driver default".into());
        {
            let mut st = self.st.lock();
            st.cfg.gpu_oc = cfg.gpu_oc;
        }
        if old.power_limit_w != cfg.gpu_oc.power_limit_w {
            self.ctx.timeline().info("miner", format!("GPU power limit set to {label}"));
        }
        let st = self.st.lock();
        Ok(json!({ "ok": true, "power_limit_w": cfg.gpu_oc.power_limit_w, "gpu_oc": status(&st) }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn smi_errors() {
        let e = smi_error("Changing power management limit is not supported for GPU: 00000000:01:00.0.\nTreating as warning and moving on.\nAll done.\n", "");
        assert!(e.starts_with("This GPU or driver doesn't allow it"), "{e}");
        let e = smi_error("", "Insufficient Permissions\nTerminating early due to previous errors.");
        assert!(e.contains("administrator"), "{e}");
        assert_eq!(smi_error("", ""), "nvidia-smi failed");
    }

    #[test]
    fn args() {
        assert_eq!(pl_args(104.6), ["-i", "0", "-pl", "105"]);
        assert_eq!(clock_args(Some(1950.0)), ["-i", "0", "-lgc", "1950,1950"]);
        assert_eq!(clock_args(None), ["-i", "0", "-rgc"]);
    }
}
