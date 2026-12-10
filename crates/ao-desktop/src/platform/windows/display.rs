//! Display outputs: enumeration (CCD `QueryDisplayConfig` + `EnumDisplaySettingsExW`), refresh
//! rate (`ChangeDisplaySettingsExW`, `CDS_TEST` first), HDR / Advanced Color
//! (`DisplayConfigSetDeviceInfo(DISPLAYCONFIG_SET_ADVANCED_COLOR_STATE)`) and external-monitor
//! brightness over DDC/CI (dxva2 `SetVCPFeature` VCP 0x10).

use super::{wide, WinRes};
use crate::platform::DisplayInfo;
use ao_core::{ApiError, ApiResult};
use windows::core::{BOOL, PCWSTR};
use windows::Win32::Devices::Display::{
    DestroyPhysicalMonitors, DisplayConfigGetDeviceInfo, DisplayConfigSetDeviceInfo, GetDisplayConfigBufferSizes,
    GetNumberOfPhysicalMonitorsFromHMONITOR, GetPhysicalMonitorsFromHMONITOR, GetVCPFeatureAndVCPFeatureReply, QueryDisplayConfig,
    SetVCPFeature, DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO, DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
    DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME, DISPLAYCONFIG_DEVICE_INFO_HEADER, DISPLAYCONFIG_DEVICE_INFO_SET_ADVANCED_COLOR_STATE,
    DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO, DISPLAYCONFIG_MODE_INFO, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EMBEDDED,
    DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INTERNAL, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_LVDS, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EMBEDDED,
    DISPLAYCONFIG_PATH_INFO, DISPLAYCONFIG_SET_ADVANCED_COLOR_STATE, DISPLAYCONFIG_SOURCE_DEVICE_NAME, DISPLAYCONFIG_TARGET_DEVICE_NAME,
    PHYSICAL_MONITOR, QDC_ONLY_ACTIVE_PATHS,
};
use windows::Win32::Foundation::{ERROR_SUCCESS, LPARAM, LUID, RECT};
use windows::Win32::Graphics::Gdi::{
    ChangeDisplaySettingsExW, EnumDisplayMonitors, EnumDisplaySettingsExW, GetMonitorInfoW, CDS_TEST, CDS_UPDATEREGISTRY, DEVMODEW,
    DISP_CHANGE_SUCCESSFUL, DM_DISPLAYFREQUENCY, ENUM_CURRENT_SETTINGS, ENUM_DISPLAY_SETTINGS_FLAGS, ENUM_DISPLAY_SETTINGS_MODE, HDC,
    HMONITOR, MONITORINFO, MONITORINFOEXW,
};

fn from_wide(w: &[u16]) -> String {
    let n = w.iter().position(|&c| c == 0).unwrap_or(w.len());
    String::from_utf16_lossy(&w[..n])
}

/// `\\.\DISPLAY1` → `DISPLAY1`.
fn short_id(gdi: &str) -> String {
    gdi.trim_start_matches(r"\\.\").to_string()
}

struct Path {
    gdi: String,
    adapter: LUID,
    target: u32,
    info: DisplayInfo,
}

fn active_paths() -> ApiResult<Vec<DISPLAYCONFIG_PATH_INFO>> {
    for _ in 0..3 {
        let (mut np, mut nm) = (0u32, 0u32);
        let r = unsafe { GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut np, &mut nm) };
        if r != ERROR_SUCCESS {
            return Err(ApiError::internal(format!("GetDisplayConfigBufferSizes: {}", r.0)));
        }
        let mut paths = vec![DISPLAYCONFIG_PATH_INFO::default(); np as usize];
        let mut modes = vec![DISPLAYCONFIG_MODE_INFO::default(); nm as usize];
        let r = unsafe { QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, &mut np, paths.as_mut_ptr(), &mut nm, modes.as_mut_ptr(), None) };
        // ERROR_INSUFFICIENT_BUFFER (122): the topology changed between the two calls → retry.
        if r.0 == 122 {
            continue;
        }
        if r != ERROR_SUCCESS {
            return Err(ApiError::internal(format!("QueryDisplayConfig: {}", r.0)));
        }
        paths.truncate(np as usize);
        return Ok(paths);
    }
    Err(ApiError::Conflict("the display configuration keeps changing; try again".into()))
}

fn header<T>(ty: windows::Win32::Devices::Display::DISPLAYCONFIG_DEVICE_INFO_TYPE, adapter: LUID, id: u32) -> DISPLAYCONFIG_DEVICE_INFO_HEADER {
    DISPLAYCONFIG_DEVICE_INFO_HEADER { r#type: ty, size: std::mem::size_of::<T>() as u32, adapterId: adapter, id }
}

fn current_mode(gdi: &str) -> Option<DEVMODEW> {
    let w = wide(gdi);
    let mut dm = DEVMODEW { dmSize: std::mem::size_of::<DEVMODEW>() as u16, ..Default::default() };
    unsafe { EnumDisplaySettingsExW(PCWSTR(w.as_ptr()), ENUM_CURRENT_SETTINGS, &mut dm, ENUM_DISPLAY_SETTINGS_FLAGS(0)) }.as_bool().then_some(dm)
}

fn all_modes(gdi: &str) -> Vec<(u32, u32, u32, u32)> {
    let w = wide(gdi);
    let mut out = Vec::new();
    for i in 0..2000u32 {
        let mut dm = DEVMODEW { dmSize: std::mem::size_of::<DEVMODEW>() as u16, ..Default::default() };
        if !unsafe { EnumDisplaySettingsExW(PCWSTR(w.as_ptr()), ENUM_DISPLAY_SETTINGS_MODE(i), &mut dm, ENUM_DISPLAY_SETTINGS_FLAGS(0)) }.as_bool() {
            break;
        }
        out.push((dm.dmPelsWidth, dm.dmPelsHeight, dm.dmBitsPerPel, dm.dmDisplayFrequency));
    }
    out
}

fn paths() -> ApiResult<Vec<Path>> {
    let mut out = Vec::new();
    for p in active_paths()? {
        let mut src = DISPLAYCONFIG_SOURCE_DEVICE_NAME {
            header: header::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>(DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME, p.sourceInfo.adapterId, p.sourceInfo.id),
            ..Default::default()
        };
        if unsafe { DisplayConfigGetDeviceInfo(&mut src.header) } != 0 {
            continue;
        }
        let gdi = from_wide(&src.viewGdiDeviceName);
        let mut tgt = DISPLAYCONFIG_TARGET_DEVICE_NAME {
            header: header::<DISPLAYCONFIG_TARGET_DEVICE_NAME>(DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME, p.targetInfo.adapterId, p.targetInfo.id),
            ..Default::default()
        };
        let have_tgt = unsafe { DisplayConfigGetDeviceInfo(&mut tgt.header) } == 0;
        let tech = p.targetInfo.outputTechnology;
        let internal = [
            DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INTERNAL,
            DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EMBEDDED,
            DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EMBEDDED,
            DISPLAYCONFIG_OUTPUT_TECHNOLOGY_LVDS,
        ]
        .contains(&tech);
        let friendly = if have_tgt { from_wide(&tgt.monitorFriendlyDeviceName) } else { String::new() };
        let name = if !friendly.trim().is_empty() {
            friendly.trim().to_string()
        } else if internal {
            "Built-in Display".to_string()
        } else {
            short_id(&gdi)
        };
        let mut ac = DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO {
            header: header::<DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO>(DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO, p.targetInfo.adapterId, p.targetInfo.id),
            ..Default::default()
        };
        // Bits: 0 advancedColorSupported, 1 advancedColorEnabled, 2 wideColorEnforced (SDR panel with
        // ACM — not HDR), 3 advancedColorForceDisabled.
        let bits = if unsafe { DisplayConfigGetDeviceInfo(&mut ac.header) } == 0 { unsafe { ac.Anonymous.value } } else { 0 };
        let (supported, enabled, wide_enforced, forced_off) = (bits & 1 != 0, bits & 2 != 0, bits & 4 != 0, bits & 8 != 0);
        let cur = current_mode(&gdi);
        let (width, height, bpp, hz) = cur.map(|d| (d.dmPelsWidth, d.dmPelsHeight, d.dmBitsPerPel, d.dmDisplayFrequency)).unwrap_or_default();
        let primary = cur.is_some_and(|d| {
            let pos = unsafe { d.Anonymous1.Anonymous2.dmPosition };
            pos.x == 0 && pos.y == 0
        });
        let modes = crate::display::refresh_modes(&all_modes(&gdi), width, height, bpp);
        out.push(Path {
            adapter: p.targetInfo.adapterId,
            target: p.targetInfo.id,
            info: DisplayInfo {
                id: short_id(&gdi),
                name,
                internal,
                primary,
                width,
                height,
                hz,
                modes,
                hdr_supported: supported && !wide_enforced && !forced_off,
                hdr: enabled && !wide_enforced,
            },
            gdi,
        });
    }
    Ok(out)
}

pub fn displays() -> ApiResult<Vec<DisplayInfo>> {
    Ok(paths()?.into_iter().map(|p| p.info).collect())
}

fn find(id: &str) -> ApiResult<Path> {
    paths()?.into_iter().find(|p| p.info.id.eq_ignore_ascii_case(id)).ok_or_else(|| ApiError::NotFound(format!("no display {id}")))
}

/// Change the refresh rate of `id` at its current resolution (validated with `CDS_TEST` first,
/// then saved to the registry so it survives a reboot).
pub fn set_display_refresh(id: &str, hz: u32) -> ApiResult<()> {
    let p = find(id)?;
    if !p.info.modes.contains(&hz) {
        return Err(ApiError::bad(format!("{} doesn't support {hz} Hz at this resolution", p.info.name)));
    }
    let mut dm = current_mode(&p.gdi).ok_or_else(|| ApiError::internal("can't read the current display mode"))?;
    dm.dmDisplayFrequency = hz;
    dm.dmFields = DM_DISPLAYFREQUENCY;
    let w = wide(&p.gdi);
    let t = unsafe { ChangeDisplaySettingsExW(PCWSTR(w.as_ptr()), Some(&dm), None, CDS_TEST, None) };
    if t != DISP_CHANGE_SUCCESSFUL {
        return Err(ApiError::Conflict(format!("Windows rejected {hz} Hz for {} (code {})", p.info.name, t.0)));
    }
    let r = unsafe { ChangeDisplaySettingsExW(PCWSTR(w.as_ptr()), Some(&dm), None, CDS_UPDATEREGISTRY, None) };
    if r != DISP_CHANGE_SUCCESSFUL {
        return Err(ApiError::internal(format!("changing the refresh rate failed (code {})", r.0)));
    }
    Ok(())
}

/// Turn HDR (Advanced Color) on/off for `id`.
pub fn set_display_hdr(id: &str, on: bool) -> ApiResult<()> {
    let p = find(id)?;
    if !p.info.hdr_supported {
        return Err(ApiError::unsupported(format!("{} doesn't support HDR", p.info.name)));
    }
    let mut s = DISPLAYCONFIG_SET_ADVANCED_COLOR_STATE {
        header: header::<DISPLAYCONFIG_SET_ADVANCED_COLOR_STATE>(DISPLAYCONFIG_DEVICE_INFO_SET_ADVANCED_COLOR_STATE, p.adapter, p.target),
        ..Default::default()
    };
    s.Anonymous.value = on as u32;
    let r = unsafe { DisplayConfigSetDeviceInfo(&s.header) };
    if r != 0 {
        return Err(ApiError::internal(format!("DisplayConfigSetDeviceInfo failed ({r})")));
    }
    Ok(())
}

unsafe extern "system" fn monitor_proc(h: HMONITOR, _dc: HDC, _r: *mut RECT, l: LPARAM) -> BOOL {
    let v = unsafe { &mut *(l.0 as *mut Vec<HMONITOR>) };
    v.push(h);
    BOOL(1)
}

/// Physical monitor handles for a GDI device; destroyed on drop.
struct Physical(Vec<PHYSICAL_MONITOR>);

impl Drop for Physical {
    fn drop(&mut self) {
        let _ = unsafe { DestroyPhysicalMonitors(&self.0) };
    }
}

fn physical(id: &str) -> ApiResult<Physical> {
    let mut hs: Vec<HMONITOR> = Vec::new();
    unsafe { EnumDisplayMonitors(None, None, Some(monitor_proc), LPARAM(&mut hs as *mut _ as isize)) }.ok().ae()?;
    for h in hs {
        let mut mi = MONITORINFOEXW::default();
        mi.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if !unsafe { GetMonitorInfoW(h, &mut mi as *mut MONITORINFOEXW as *mut MONITORINFO) }.as_bool() {
            continue;
        }
        if !short_id(&from_wide(&mi.szDevice)).eq_ignore_ascii_case(id) {
            continue;
        }
        let mut n = 0u32;
        unsafe { GetNumberOfPhysicalMonitorsFromHMONITOR(h, &mut n) }.ae()?;
        if n == 0 {
            break;
        }
        let mut v = vec![PHYSICAL_MONITOR::default(); n as usize];
        unsafe { GetPhysicalMonitorsFromHMONITOR(h, &mut v) }.ae()?;
        return Ok(Physical(v));
    }
    Err(ApiError::unsupported(format!("no DDC/CI monitor behind {id}")))
}

/// External monitor brightness (VCP 0x10) as 0..1. Slow (I²C round trip, ~50-100 ms).
pub fn display_ddc_brightness(id: &str) -> ApiResult<f32> {
    let ph = physical(id)?;
    for m in &ph.0 {
        let (mut cur, mut max) = (0u32, 0u32);
        if unsafe { GetVCPFeatureAndVCPFeatureReply(m.hPhysicalMonitor, 0x10, None, &mut cur, Some(&mut max)) } != 0 && max > 0 {
            return Ok((cur as f32 / max as f32).clamp(0.0, 1.0));
        }
    }
    Err(ApiError::unsupported(format!("{id} doesn't answer DDC/CI brightness")))
}

pub fn set_display_ddc_brightness(id: &str, value: f32) -> ApiResult<f32> {
    let ph = physical(id)?;
    for m in &ph.0 {
        let (mut cur, mut max) = (0u32, 0u32);
        if unsafe { GetVCPFeatureAndVCPFeatureReply(m.hPhysicalMonitor, 0x10, None, &mut cur, Some(&mut max)) } == 0 || max == 0 {
            continue;
        }
        let raw = crate::display::ddc_raw(value, max);
        if unsafe { SetVCPFeature(m.hPhysicalMonitor, 0x10, raw) } == 0 {
            return Err(ApiError::internal(format!("{id} refused the DDC/CI brightness change")));
        }
        return Ok(raw as f32 / max as f32);
    }
    Err(ApiError::unsupported(format!("{id} doesn't answer DDC/CI brightness")))
}
