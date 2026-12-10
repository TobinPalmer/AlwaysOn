//! OS-specific package managers (macOS) and system facts used around updates: restore points,
//! free disk space, the Windows Update pause and the driver store (rollback).
//!
//! `sys_*.rs` hold the per-OS implementations of the same function set (see docs/PORTING-MACOS.md);
//! everything here is pure and unit tested.
#[cfg(target_os = "macos")]
pub mod macos;

#[cfg(windows)]
#[path = "sys_windows.rs"]
mod sys;
#[cfg(target_os = "linux")]
#[path = "sys_linux.rs"]
mod sys;
#[cfg(target_os = "macos")]
#[path = "sys_macos.rs"]
mod sys;
#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
#[path = "sys_other.rs"]
mod sys;

pub use sys::*;

use serde::Serialize;

/// One driver package that matches a device (`pnputil /enum-devices /drivers`).
#[derive(Debug, Clone, PartialEq, Serialize, Default)]
pub struct DriverPkg {
    /// Published name in the driver store (`oem100.inf`).
    pub inf: String,
    pub original: String,
    pub provider: String,
    pub class: String,
    /// Driver version (`32.0.15.9184`).
    pub version: String,
    /// Driver date (local midnight, epoch ms).
    pub date_ms: Option<i64>,
    /// Lower = better.
    pub rank: u32,
    pub status: String,
}

impl DriverPkg {
    pub fn installed(&self) -> bool {
        self.status.split('/').any(|s| s.trim().eq_ignore_ascii_case("Installed"))
    }
    fn extension(&self) -> bool {
        self.class.eq_ignore_ascii_case("Extension") || self.status.to_ascii_lowercase().contains("extension")
    }
}

/// A device and the driver packages that match it.
#[derive(Debug, Clone, PartialEq, Serialize, Default)]
pub struct DriverDevice {
    pub instance_id: String,
    pub description: String,
    pub manufacturer: String,
    pub status: String,
    /// Installed driver package (`oem100.inf`).
    pub driver: String,
    pub matching: Vec<DriverPkg>,
}

impl DriverDevice {
    pub fn current(&self) -> Option<&DriverPkg> {
        self.matching.iter().find(|p| p.inf.eq_ignore_ascii_case(&self.driver)).or_else(|| self.matching.iter().find(|p| p.installed() && !p.extension()))
    }
}

/// `MM/DD/YYYY` → epoch ms (UTC midnight; driver dates carry no zone).
fn pnp_date(s: &str) -> Option<i64> {
    let d = chrono::NaiveDate::parse_from_str(s.trim(), "%m/%d/%Y").ok()?;
    Some(d.and_hms_opt(0, 0, 0)?.and_utc().timestamp_millis())
}

/// Parse `pnputil /enum-devices [/class X | /instanceid Y] /drivers` (English output).
pub fn parse_pnputil_devices(out: &str) -> Vec<DriverDevice> {
    let mut devs: Vec<DriverDevice> = Vec::new();
    let mut in_matching = false;
    for raw in out.lines() {
        let line = raw.trim_end_matches('\r');
        let Some((k, v)) = line.split_once(':') else { continue };
        let indented = line.starts_with(' ') || line.starts_with('\t');
        let (k, v) = (k.trim(), v.trim());
        if !indented {
            match k {
                "Instance ID" => {
                    devs.push(DriverDevice { instance_id: v.into(), ..Default::default() });
                    in_matching = false;
                }
                "Matching Drivers" => in_matching = true,
                _ => {
                    let Some(d) = devs.last_mut() else { continue };
                    match k {
                        "Device Description" => d.description = v.into(),
                        "Manufacturer Name" => d.manufacturer = v.into(),
                        "Status" => d.status = v.into(),
                        "Driver Name" => d.driver = v.into(),
                        _ => {}
                    }
                }
            }
            continue;
        }
        if !in_matching {
            continue;
        }
        let Some(d) = devs.last_mut() else { continue };
        if k == "Driver Name" {
            d.matching.push(DriverPkg { inf: v.into(), ..Default::default() });
            continue;
        }
        let Some(p) = d.matching.last_mut() else { continue };
        match k {
            "Original Name" => p.original = v.into(),
            "Provider Name" => p.provider = v.into(),
            "Class Name" => p.class = v.into(),
            "Driver Version" => {
                let (date, ver) = v.split_once(' ').unwrap_or(("", v));
                p.date_ms = pnp_date(date);
                p.version = ver.trim().into();
            }
            "Driver Rank" => p.rank = u32::from_str_radix(v, 16).unwrap_or(u32::MAX),
            "Driver Status" => p.status = v.into(),
            _ => {}
        }
    }
    devs
}

/// The GPU vendor behind a kernel driver module (`nvlddmkm.sys` → `nvidia`).
pub fn module_vendor(module: &str) -> Option<&'static str> {
    let m = module_service(module)?;
    if m == "nvlddmkm" {
        Some("nvidia")
    } else if m.starts_with("amdkm") || m.starts_with("atikm") || m == "amdwddmg" {
        Some("amd")
    } else if m.starts_with("igdkm") || m.starts_with("igfx") {
        Some("intel")
    } else {
        None
    }
}

/// `nvlddmkm.sys` → `nvlddmkm` (validated: safe to embed in a WMI filter).
pub fn module_service(module: &str) -> Option<String> {
    let m = module.trim().to_ascii_lowercase();
    let m = m.strip_suffix(".sys").unwrap_or(&m).to_string();
    (!m.is_empty() && m.len() <= 64 && m.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')).then_some(m)
}

/// Normalised vendor key (`"NVIDIA Corporation"` → `nvidia`).
pub fn vendor_key(v: &str) -> Option<&'static str> {
    let v = v.to_ascii_lowercase();
    if v.contains("nvidia") {
        Some("nvidia")
    } else if v.contains("advanced micro devices") || v.split(|c: char| !c.is_ascii_alphanumeric()).any(|w| w == "amd" || w == "ati") {
        Some("amd")
    } else if v.contains("intel") {
        Some("intel")
    } else {
        None
    }
}

/// Current package + the package Windows falls back to once the current one is removed from the
/// driver store: the best-ranked other non-extension package from the same provider.
pub fn rollback_target(d: &DriverDevice) -> Result<(DriverPkg, DriverPkg), String> {
    let cur = d.current().cloned().ok_or_else(|| format!("{}: no installed driver package found", d.description))?;
    let prev = d
        .matching
        .iter()
        .filter(|p| !p.inf.eq_ignore_ascii_case(&cur.inf) && !p.extension() && p.provider.eq_ignore_ascii_case(&cur.provider))
        .min_by_key(|p| (p.rank, std::cmp::Reverse(p.date_ms)))
        .cloned();
    match prev {
        Some(p) => Ok((cur, p)),
        None => Err(format!(
            "No previous {} driver is in the driver store for the {} – Windows has nothing to roll back to. Install the older driver from the vendor instead.",
            cur.provider, d.description
        )),
    }
}

/// Version history for one device: every same-provider package in the store, newest first.
pub fn version_entries(d: &DriverDevice) -> Vec<serde_json::Value> {
    let Some(cur) = d.current() else { return vec![] };
    let mut v: Vec<&DriverPkg> = d.matching.iter().filter(|p| !p.extension() && p.provider.eq_ignore_ascii_case(&cur.provider)).collect();
    v.sort_by_key(|p| std::cmp::Reverse(p.date_ms));
    v.into_iter().map(|p| serde_json::json!({"version": p.version, "installed_ms": p.date_ms, "current": p.inf.eq_ignore_ascii_case(&cur.inf), "inf": p.inf})).collect()
}

/// `df -Pk /` → free bytes.
pub fn parse_df(out: &str) -> Option<u64> {
    let line = out.lines().filter(|l| !l.trim().is_empty()).nth(1)?;
    let kb: u64 = line.split_whitespace().nth(3)?.parse().ok()?;
    Some(kb * 1024)
}

/// Windows Update `PauseUpdatesExpiryTime` (ISO 8601) → epoch ms, only while still in the future.
pub fn parse_wu_pause(s: &str, now_ms: i64) -> Option<i64> {
    let s = s.trim();
    let ms = chrono::DateTime::parse_from_rfc3339(s)
        .map(|d| d.timestamp_millis())
        .or_else(|_| chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S").map(|d| d.and_utc().timestamp_millis()))
        .ok()?;
    (ms > now_ms).then_some(ms)
}

/// Our pause script's `OK[:expiry]` / `ERR:…` line → the new expiry (`None` = resumed).
pub fn parse_wu_pause_result(out: &str, now_ms: i64) -> Result<Option<i64>, String> {
    let line = out.lines().map(str::trim).rfind(|l| !l.is_empty()).unwrap_or("");
    if line == "OK" {
        return Ok(None);
    }
    if let Some(t) = line.strip_prefix("OK:") {
        return parse_wu_pause(t, now_ms).map(Some).ok_or_else(|| format!("unexpected expiry {t}"));
    }
    Err(match line.strip_prefix("ERR:") {
        Some("NOT_ELEVATED") => "Pausing Windows Update needs administrator rights and the agent isn't elevated. AlwaysOn won't elevate itself: use Settings → Windows Update → Pause updates on the PC.".into(),
        Some(e) => format!("Couldn't change the Windows Update pause: {e}"),
        None if line.is_empty() => "Couldn't change the Windows Update pause (no output from PowerShell)".into(),
        None => format!("Couldn't change the Windows Update pause: {line}"),
    })
}

/// Why a restore point couldn't be created, from our PowerShell probe's `OK` / `WARN:` / `ERR:` line.
pub fn parse_restore_result(out: &str) -> Result<(), String> {
    let line = out.lines().map(str::trim).rfind(|l| !l.is_empty()).unwrap_or("");
    if line == "OK" {
        return Ok(());
    }
    let low = line.to_ascii_lowercase();
    if line == "ERR:NOT_ELEVATED" || low.contains("access is denied") || low.contains("administrator") || low.contains("privilege") {
        return Err("Creating a restore point needs administrator rights, and the agent isn't running elevated. AlwaysOn won't elevate itself: create one on the PC (Start → \"Create a restore point\") or run the agent as administrator.".into());
    }
    if low.contains("1440") || low.contains("already been created") {
        return Err("Windows only allows one restore point every 24 hours and one was already created today – it still covers this update.".into());
    }
    if low.contains("disabled") || low.contains("turned off") || low.contains("not enabled") {
        return Err("System Protection is off for the system drive, so Windows can't create restore points. Turn it on in System Properties → System Protection.".into());
    }
    let msg = line.trim_start_matches("WARN:").trim_start_matches("ERR:").trim();
    Err(if msg.is_empty() { "Windows didn't create a restore point (no output)".into() } else { format!("Windows didn't create a restore point: {msg}") })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wu_pause_result() {
        let now = 1_765_000_000_000;
        assert_eq!(parse_wu_pause_result("OK\r\n", now), Ok(None));
        assert_eq!(parse_wu_pause_result("OK:2026-01-05T10:00:00Z", now), Ok(Some(1_767_607_200_000)));
        assert!(parse_wu_pause_result("ERR:NOT_ELEVATED", now).unwrap_err().contains("administrator"));
        assert!(parse_wu_pause_result("ERR:Access denied", now).unwrap_err().contains("Access denied"));
        assert!(parse_wu_pause_result("", now).is_err());
    }

    const PNP: &str = "Microsoft PnP Utility\r\n\r\nInstance ID:                PCI\\VEN_10DE&DEV_2C59&SUBSYS_39C81043&REV_A1\\A31CC9D8222DB04800\r\nDevice Description:         NVIDIA GeForce RTX 5080 Laptop GPU\r\nClass Name:                 Display\r\nClass GUID:                 {4d36e968-e325-11ce-bfc1-08002be10318}\r\nManufacturer Name:          NVIDIA\r\nStatus:                     Started\r\nDriver Name:                oem100.inf\r\nMatching Drivers:\r\n    Driver Name:            oem100.inf\r\n    Original Name:          nvam.inf\r\n    Provider Name:          NVIDIA\r\n    Class Name:             Display\r\n    Class GUID:             {4d36e968-e325-11ce-bfc1-08002be10318}\r\n    Driver Version:         01/18/2026 32.0.15.9184\r\n    Signer Name:            Microsoft Windows Hardware Compatibility Publisher\r\n    Matching Device ID:     PCI\\VEN_10DE&DEV_2C59&SUBSYS_39C81043\r\n    Driver Rank:            00CF0001\r\n    Driver Status:          Best Ranked / Installed\r\n                            \r\n    Driver Name:            display.inf\r\n    Provider Name:          Microsoft\r\n    Class Name:             Display\r\n    Class GUID:             {4d36e968-e325-11ce-bfc1-08002be10318}\r\n    Driver Version:         06/21/2006 10.0.26100.1\r\n    Signer Name:            Microsoft Windows\r\n    Matching Device ID:     PCI\\CC_0300\r\n    Driver Rank:            00FB2008\r\n    Driver Status:          Outranked\r\n\r\nInstance ID:                PCI\\VEN_1002&DEV_150E&SUBSYS_39C81043&REV_C1\\4&35fe04f8&0&0041\r\nDevice Description:         AMD Radeon(TM) 890M Graphics\r\nClass Name:                 Display\r\nClass GUID:                 {4d36e968-e325-11ce-bfc1-08002be10318}\r\nManufacturer Name:          Advanced Micro Devices, Inc.\r\nStatus:                     Started\r\nDriver Name:                oem74.inf\r\nExtension Driver Names:     oem72.inf\r\nMatching Drivers:\r\n    Driver Name:            oem74.inf\r\n    Original Name:          u0417106.inf\r\n    Provider Name:          Advanced Micro Devices, Inc.\r\n    Class Name:             Display\r\n    Class GUID:             {4d36e968-e325-11ce-bfc1-08002be10318}\r\n    Driver Version:         06/26/2025 32.0.13062.3005\r\n    Signer Name:            Microsoft Windows Hardware Compatibility Publisher\r\n    Matching Device ID:     PCI\\VEN_1002&DEV_150E&SUBSYS_39C81043&REV_C1\r\n    Driver Rank:            00CF0000\r\n    Driver Status:          Best Ranked / Installed\r\n                            \r\n    Driver Name:            oem72.inf\r\n    Original Name:          amduw23e.inf\r\n    Provider Name:          Advanced Micro Devices, Inc.\r\n    Class Name:             Extension\r\n    Class GUID:             {e2f84ce7-8efa-411c-aa69-97454ca4cb57}\r\n    Driver Version:         06/26/2025 32.0.13062.3005\r\n    Extension ID:           {07a2a561-d001-4503-b239-ef2fe0379efb}\r\n    Signer Name:            Microsoft Windows Hardware Compatibility Publisher\r\n    Matching Device ID:     PCI\\VEN_1002&DEV_150E&SUBSYS_39C81043&REV_C1\r\n    Driver Rank:            00FF0000\r\n    Driver Status:          Best Ranked / Installed / Extension\r\n";

    #[test]
    fn pnputil() {
        let d = parse_pnputil_devices(PNP);
        assert_eq!(d.len(), 2);
        assert_eq!(d[0].description, "NVIDIA GeForce RTX 5080 Laptop GPU");
        assert_eq!(d[0].manufacturer, "NVIDIA");
        assert_eq!(d[0].driver, "oem100.inf");
        assert_eq!(d[0].matching.len(), 2);
        let c = d[0].current().unwrap();
        assert_eq!((c.version.as_str(), c.rank, c.original.as_str()), ("32.0.15.9184", 0x00CF0001, "nvam.inf"));
        assert_eq!(c.date_ms, Some(1768694400000));
        assert!(c.installed());
        // only Microsoft's basic display driver besides the current one → nothing to roll back to
        assert!(rollback_target(&d[0]).unwrap_err().contains("No previous NVIDIA driver"));
        assert_eq!(version_entries(&d[0]).len(), 1);
        // the AMD extension package never counts as a fallback
        assert_eq!(d[1].matching.len(), 2);
        assert!(rollback_target(&d[1]).is_err());
        // with an older NVIDIA package in the store, that one is the target
        let mut dev = d[0].clone();
        dev.matching.push(DriverPkg { inf: "oem90.inf".into(), provider: "NVIDIA".into(), class: "Display".into(), version: "32.0.15.8180".into(), date_ms: Some(1), rank: 0x00CF0001, status: "Outranked".into(), ..Default::default() });
        let (cur, prev) = rollback_target(&dev).unwrap();
        assert_eq!((cur.inf.as_str(), prev.inf.as_str()), ("oem100.inf", "oem90.inf"));
        let v = version_entries(&dev);
        assert_eq!(v[0]["current"], true);
        assert_eq!(v[1]["version"], "32.0.15.8180");
    }

    #[test]
    fn vendors() {
        assert_eq!(module_vendor("nvlddmkm.sys"), Some("nvidia"));
        assert_eq!(module_vendor("amdkmdag.sys"), Some("amd"));
        assert_eq!(module_vendor("igdkmdn64.sys"), Some("intel"));
        assert_eq!(module_vendor("rt640x64.sys"), None);
        assert_eq!(module_service("bad'name"), None);
        assert_eq!(vendor_key("Advanced Micro Devices, Inc."), Some("amd"));
        assert_eq!(vendor_key("NVIDIA"), Some("nvidia"));
        assert_eq!(vendor_key("Realtek"), None);
    }

    #[test]
    fn small_parsers() {
        assert_eq!(parse_df("Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sdc 1055762868 61000000 940891700 7% /\n"), Some(940891700 * 1024));
        assert_eq!(parse_df(""), None);
        assert_eq!(parse_wu_pause("2026-12-17T08:00:00Z", 0), Some(1797494400000));
        assert_eq!(parse_wu_pause("2026-12-17T08:00:00Z", 1797494400001), None);
        assert_eq!(parse_wu_pause("", 0), None);
        assert!(parse_restore_result("OK\n").is_ok());
        assert!(parse_restore_result("ERR:NOT_ELEVATED").unwrap_err().contains("administrator"));
        assert!(parse_restore_result("WARN:A new system restore point cannot be created because one has already been created within the past 1440 minutes.").unwrap_err().contains("24 hours"));
        assert!(parse_restore_result("ERR:boom").unwrap_err().ends_with("boom"));
    }
}
