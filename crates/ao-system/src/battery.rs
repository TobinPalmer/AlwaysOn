//! Battery state via the OS battery APIs (`starship-battery`: IOCTL_BATTERY_* on Windows, sysfs on
//! Linux, IOKit on macOS). On Windows, cycle count / capacities missing from the IOCTL are filled
//! from WMI (`root\WMI` BatteryCycleCount / BatteryFullChargedCapacity / BatteryStaticData), cached.
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::Serialize;
use starship_battery::units::electric_potential::volt;
use starship_battery::units::energy::watt_hour;
use starship_battery::units::power::watt;
use starship_battery::units::ratio::percent;
use starship_battery::units::thermodynamic_temperature::degree_celsius;
use starship_battery::units::time::second;
use starship_battery::State;

use crate::util::round;

#[derive(Debug, Clone, Default, Serialize)]
pub struct BatteryInfo {
    pub percent: f64,
    /// `charging | discharging | full | empty | idle | unknown` (`idle` = plugged in, held at the charge limit).
    pub state: &'static str,
    pub plugged: bool,
    pub time_to_empty_s: Option<u64>,
    pub time_to_full_s: Option<u64>,
    /// Charge/discharge rate (always positive; see `state`).
    pub power_w: Option<f64>,
    pub health_pct: Option<f64>,
    pub cycles: Option<u32>,
    pub design_wh: Option<f64>,
    pub full_wh: Option<f64>,
    pub energy_wh: Option<f64>,
    pub voltage_v: Option<f64>,
    pub temp_c: Option<f64>,
    pub vendor: Option<String>,
    pub model: Option<String>,
}

/// WMI fallback values (Windows only), refreshed rarely.
#[derive(Debug, Clone, Default)]
pub struct WmiBattery {
    pub cycles: Option<u32>,
    pub full_wh: Option<f64>,
    pub design_wh: Option<f64>,
}

pub static WMI: Lazy<Mutex<Option<WmiBattery>>> = Lazy::new(|| Mutex::new(None));

fn pos(x: f64) -> Option<f64> {
    (x.is_finite() && x > 0.0).then_some(x)
}

/// Blocking.
pub fn read() -> Option<BatteryInfo> {
    let manager = starship_battery::Manager::new().ok()?;
    let b = manager.batteries().ok()?.flatten().next()?;
    let state = match b.state() {
        State::Charging => "charging",
        State::Discharging => "discharging",
        State::Full => "full",
        State::Empty => "empty",
        State::Paused => "idle",
        _ => "unknown",
    };
    let wmi = WMI.lock().clone().unwrap_or_default();
    let mut full_wh = pos(b.energy_full().get::<watt_hour>() as f64).or(wmi.full_wh);
    let mut design_wh = pos(b.energy_full_design().get::<watt_hour>() as f64).or(wmi.design_wh);
    full_wh = full_wh.map(|x| round(x, 1));
    design_wh = design_wh.map(|x| round(x, 1));
    let health_pct = match (full_wh, design_wh) {
        (Some(f), Some(d)) if d > 0.0 => Some(round((f / d * 100.0).min(150.0), 1)),
        _ => None,
    };
    let pct = round(b.state_of_charge().get::<percent>() as f64, 1);
    let power = b.energy_rate().get::<watt>().abs() as f64;
    #[allow(unused_mut)]
    let mut info = BatteryInfo {
        percent: pct,
        state,
        plugged: state != "discharging" && state != "empty",
        time_to_empty_s: b.time_to_empty().map(|t| t.get::<second>() as u64).filter(|s| *s > 0),
        time_to_full_s: b.time_to_full().map(|t| t.get::<second>() as u64).filter(|s| *s > 0),
        power_w: pos(power).map(|p| round(p, 1)),
        health_pct,
        cycles: b.cycle_count().filter(|c| *c > 0).or(wmi.cycles),
        design_wh,
        full_wh,
        energy_wh: pos(b.energy().get::<watt_hour>() as f64).map(|x| round(x, 1)),
        voltage_v: pos(b.voltage().get::<volt>() as f64).map(|x| round(x, 2)),
        temp_c: b.temperature().map(|t| round(t.get::<degree_celsius>() as f64, 1)),
        vendor: b.vendor().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
        model: b.model().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
    };
    #[cfg(target_os = "macos")]
    if let Some(raw) = crate::platform::smart_battery_raw() {
        // Apple Silicon reports capacities as percentages through the generic IOKit keys.
        let v = raw.voltage_mv.or(info.voltage_v.map(|v| v * 1000.0));
        let wh = |mah: Option<f64>| Some(round(mah? * v? / 1_000_000.0, 1));
        if let Some(f) = wh(raw.max_mah) {
            info.full_wh = Some(f);
        }
        if let Some(d) = wh(raw.design_mah) {
            info.design_wh = Some(d);
        }
        if let Some(e) = wh(raw.current_mah) {
            info.energy_wh = Some(e);
        }
        if let (Some(m), Some(d)) = (raw.max_mah, raw.design_mah) {
            info.health_pct = Some(round((m / d * 100.0).min(150.0), 1));
        }
        if let (None, Some(a), Some(v)) = (info.power_w, raw.amperage_ma, v) {
            info.power_w = pos((a * v / 1_000_000.0).abs()).map(|p| round(p, 1));
        }
    }
    Some(info)
}

/// Blocking: `(chemistry, serial)` of the first battery pack, when the OS reports them.
pub fn pack_info() -> (Option<String>, Option<String>) {
    let Some(b) = starship_battery::Manager::new().ok().and_then(|m| m.batteries().ok()?.flatten().next()) else {
        return (None, None);
    };
    let chem = match b.technology() {
        starship_battery::Technology::Unknown => None,
        t => Some(t.to_string()),
    };
    let serial = b.serial_number().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    (chem, serial)
}

/// Refresh the WMI fallback cache (Windows). No-op elsewhere.
#[cfg_attr(not(windows), allow(dead_code))]
pub async fn refresh_wmi() {
    if !cfg!(windows) {
        return;
    }
    let script = "$c=(Get-CimInstance -Namespace root\\WMI -ClassName BatteryCycleCount -ErrorAction SilentlyContinue | Select-Object -First 1).CycleCount; \
                  $f=(Get-CimInstance -Namespace root\\WMI -ClassName BatteryFullChargedCapacity -ErrorAction SilentlyContinue | Select-Object -First 1).FullChargedCapacity; \
                  $d=(Get-CimInstance -Namespace root\\WMI -ClassName BatteryStaticData -ErrorAction SilentlyContinue | Select-Object -First 1).DesignedCapacity; \
                  Write-Output \"$c|$f|$d\"";
    let out = ao_core::cmd::powershell(script, std::time::Duration::from_secs(20)).await;
    if !out.ok() {
        return;
    }
    *WMI.lock() = Some(parse_wmi_line(&out.stdout));
}

/// `cycles|full_mWh|design_mWh` → values (empty fields → None).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn parse_wmi_line(s: &str) -> WmiBattery {
    let parts: Vec<&str> = s.trim().split('|').collect();
    let num = |i: usize| parts.get(i).and_then(|p| p.trim().parse::<f64>().ok()).filter(|x| *x > 0.0);
    WmiBattery {
        cycles: num(0).map(|c| c as u32),
        full_wh: num(1).map(|m| round(m / 1000.0, 1)),
        design_wh: num(2).map(|m| round(m / 1000.0, 1)),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn parses_wmi_line() {
        let w = super::parse_wmi_line("123|68420|76000\r\n");
        assert_eq!(w.cycles, Some(123));
        assert_eq!(w.full_wh, Some(68.4));
        assert_eq!(w.design_wh, Some(76.0));
        let w = super::parse_wmi_line("||");
        assert_eq!(w.cycles, None);
        assert_eq!(w.full_wh, None);
    }
}
