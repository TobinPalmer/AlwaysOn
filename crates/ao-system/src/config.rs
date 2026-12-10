//! Persisted module config (`modules.system` in the agent config file).
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::perf::{CurvePoint, PerfMode};

pub const SECTION: &str = "system";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct SystemConfig {
    pub perf: PerfConfig,
    pub telemetry: TelemetryConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct PerfConfig {
    /// Last mode chosen through AlwaysOn (re-applied on start when `apply_on_start`).
    pub mode: Option<PerfMode>,
    pub charge_limit: Option<u8>,
    /// Custom curves keyed by mode name (`silent` / `balanced` / `turbo`).
    pub curves: BTreeMap<String, ModeCurves>,
    pub apply_on_start: bool,
    /// Also switch the Windows power mode (efficiency / balanced / best performance) with the ASUS mode.
    pub sync_windows_power_mode: bool,
}

impl Default for PerfConfig {
    fn default() -> Self {
        Self { mode: None, charge_limit: None, curves: BTreeMap::new(), apply_on_start: true, sync_windows_power_mode: true }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ModeCurves {
    pub cpu: Option<Vec<CurvePoint>>,
    pub gpu: Option<Vec<CurvePoint>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct TelemetryConfig {
    /// Sampling interval while someone is subscribed.
    pub interval_ms: u64,
    /// Sampling interval with no WebSocket subscribers.
    pub idle_interval_ms: u64,
    /// With no subscribers the GPU is only queried this often (polling NVML keeps the dGPU awake).
    pub gpu_idle_poll_s: u64,
}

impl Default for TelemetryConfig {
    fn default() -> Self {
        Self { interval_ms: 2000, idle_interval_ms: 10_000, gpu_idle_poll_s: 60 }
    }
}
