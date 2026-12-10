//! OS-specific code. Every platform module exposes the same set of free functions (same names and
//! signatures); this file re-exports the one for the current target and holds the shared types.
//!
//! Functions every platform provides:
//! * telemetry: `fans()`, `cpu_temp_hw()`, `bios_version()`, `os_pretty()`
//! * perf (ASUS / OS power modes): `asus_present()`, `hw_set_mode()`, `hw_read_mode_raw()`,
//!   `hw_read_curve()`, `hw_write_curve()`, `charge_limit_supported()`, `hw_charge_limit()`,
//!   `hw_set_charge_limit()`, `hw_gpu_mode()`, `hw_set_gpu_eco()`, `os_power_mode()`,
//!   `set_os_power_mode()`, `os_power_mode_supported()`
//! * power: `power_supported()`, `power_op()`, `cancel_os_shutdown()`, `keep_awake()`
//! * network: `wifi()`, `arp_table()`, `ping_command()`
//! * files: `open_path()`, `extra_roots()`
use serde::Serialize;

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
pub use self::windows::*;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub use self::linux::*;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use self::macos::*;

#[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
compile_error!("ao-system supports windows, linux and macos");

#[derive(Debug, Clone, Serialize)]
pub struct FanReading {
    pub name: String,
    pub rpm: u32,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct WifiInfo {
    pub ssid: Option<String>,
    /// 0-100 %.
    pub signal: Option<u8>,
    pub bssid: Option<String>,
    pub radio: Option<String>,
    pub band: Option<String>,
    pub channel: Option<u32>,
    pub rx_mbps: Option<f64>,
    pub tx_mbps: Option<f64>,
    pub auth: Option<String>,
    pub state: Option<String>,
    pub interface: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ArpEntry {
    pub ip: String,
    pub mac: String,
    /// `dynamic` / `static` / `reachable` / `stale`…
    pub kind: String,
    pub iface: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct OsPretty {
    pub name: String,
    pub version: Option<String>,
    pub build: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileRoot {
    pub id: String,
    pub name: String,
    pub path: Option<String>,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub free: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PowerOp {
    Lock,
    Sleep,
    Hibernate,
    Restart,
    Shutdown,
    Logout,
    DisplayOff,
}

impl PowerOp {
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "lock" => Self::Lock,
            "sleep" => Self::Sleep,
            "hibernate" => Self::Hibernate,
            "restart" | "reboot" => Self::Restart,
            "shutdown" => Self::Shutdown,
            "logout" | "signout" => Self::Logout,
            "display_off" | "display-off" => Self::DisplayOff,
            _ => return None,
        })
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Lock => "lock",
            Self::Sleep => "sleep",
            Self::Hibernate => "hibernate",
            Self::Restart => "restart",
            Self::Shutdown => "shutdown",
            Self::Logout => "logout",
            Self::DisplayOff => "display_off",
        }
    }
    pub fn dangerous(self) -> bool {
        matches!(self, Self::Restart | Self::Shutdown | Self::Logout)
    }
}

/// Keeps the machine awake while alive. Dropping it releases the request.
pub struct KeepAwake {
    pub(crate) _inner: Box<dyn Send + Sync>,
}
