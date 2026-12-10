//! Core Audio: endpoint volume/mute, device list, default-device switching (IPolicyConfig).
#![allow(non_snake_case)] // IPolicyConfig vtable uses the COM method names

use super::{com, take_pwstr, wide, WinRes};
use crate::platform::{AudioDevice, AudioSession, AudioState};
use ao_core::{ApiError, ApiResult};
use windows::core::{GUID, HRESULT, PCWSTR};
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::core::Interface;
use windows::Win32::Media::Audio::{
    eCapture, eCommunications, eConsole, eMultimedia, eRender, AudioSessionStateExpired, EDataFlow, ERole,
    IAudioSessionControl2, IAudioSessionManager2, IMMDevice, IMMDeviceEnumerator, ISimpleAudioVolume,
    MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
};
use windows::Win32::System::Com::StructuredStorage::{PropVariantClear, PropVariantToStringAlloc};
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL, STGM_READ};

fn enumerator() -> ApiResult<IMMDeviceEnumerator> {
    com();
    unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ae() }
}

fn default_device(flow: EDataFlow) -> ApiResult<IMMDevice> {
    unsafe { enumerator()?.GetDefaultAudioEndpoint(flow, eConsole).ae() }
}

fn endpoint_volume(flow: EDataFlow) -> ApiResult<IAudioEndpointVolume> {
    let d = default_device(flow)?;
    unsafe { d.Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None).ae() }
}

fn device_id(d: &IMMDevice) -> String {
    unsafe { d.GetId().map(|p| take_pwstr(p)).unwrap_or_default() }
}

fn device_name(d: &IMMDevice) -> String {
    unsafe {
        let Ok(store) = d.OpenPropertyStore(STGM_READ) else { return String::new() };
        let Ok(mut pv) = store.GetValue(&PKEY_Device_FriendlyName) else { return String::new() };
        let name = PropVariantToStringAlloc(&pv).map(|p| take_pwstr(p)).unwrap_or_default();
        let _ = PropVariantClear(&mut pv);
        name
    }
}

fn list(flow: EDataFlow) -> ApiResult<Vec<AudioDevice>> {
    let en = enumerator()?;
    let default = unsafe { en.GetDefaultAudioEndpoint(flow, eConsole) }.ok().map(|d| device_id(&d)).unwrap_or_default();
    let coll = unsafe { en.EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE).ae()? };
    let n = unsafe { coll.GetCount().ae()? };
    let mut out = Vec::new();
    for i in 0..n {
        if let Ok(d) = unsafe { coll.Item(i) } {
            let id = device_id(&d);
            out.push(AudioDevice { default: id == default, name: device_name(&d), id });
        }
    }
    Ok(out)
}

pub fn audio_state() -> ApiResult<AudioState> {
    let ev = endpoint_volume(eRender)?;
    let (volume, muted) = unsafe { (ev.GetMasterVolumeLevelScalar().ae()?, ev.GetMute().ae()?.as_bool()) };
    let (mic_muted, mic_volume) = match endpoint_volume(eCapture) {
        Ok(m) => unsafe { (m.GetMute().ok().map(|b| b.as_bool()), m.GetMasterVolumeLevelScalar().ok()) },
        Err(_) => (None, None),
    };
    Ok(AudioState {
        volume: (volume * 100.0).round() / 100.0,
        muted,
        mic_muted,
        mic_volume: mic_volume.map(|v| (v * 100.0).round() / 100.0),
        devices: list(eRender).unwrap_or_default(),
        inputs: list(eCapture).unwrap_or_default(),
        can_switch: true,
        sessions: sessions().map(|v| v.into_iter().map(|(s, _)| s).collect()).unwrap_or_default(),
    })
}

// ---- per-app sessions (IAudioSessionManager2) ----

fn round2(v: f32) -> f32 {
    (v * 100.0).round() / 100.0
}

fn session_info(c2: &IAudioSessionControl2, vol: &ISimpleAudioVolume) -> Option<AudioSession> {
    unsafe {
        let id = c2.GetSessionInstanceIdentifier().map(|p| take_pwstr(p)).ok()?;
        let system = c2.IsSystemSoundsSession().0 == 0; // S_OK = yes, S_FALSE = no
        let pid = c2.GetProcessId().unwrap_or(0);
        let (app, name) = if system {
            ("system".to_string(), "System sounds".to_string())
        } else {
            let exe = crate::platform::exe_for_pid(pid).unwrap_or_default();
            let file = std::path::Path::new(&exe).file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default();
            let display = c2.GetDisplayName().map(|p| take_pwstr(p)).unwrap_or_default();
            let name = if !display.is_empty() && !display.starts_with('@') {
                display
            } else {
                let stem = std::path::Path::new(&file).file_stem().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default();
                let mut ch = stem.chars();
                match ch.next() {
                    Some(f) => f.to_uppercase().chain(ch).collect(),
                    None => format!("PID {pid}"),
                }
            };
            (if file.is_empty() { format!("pid-{pid}") } else { file }, name)
        };
        Some(AudioSession { id, name, app, pid, volume: round2(vol.GetMasterVolume().ok()?), muted: vol.GetMute().ok()?.as_bool() })
    }
}

/// Live (non-expired) sessions on the default output, with their volume interface.
fn sessions() -> ApiResult<Vec<(AudioSession, ISimpleAudioVolume)>> {
    let d = default_device(eRender)?;
    let mgr: IAudioSessionManager2 = unsafe { d.Activate(CLSCTX_ALL, None).ae()? };
    let en = unsafe { mgr.GetSessionEnumerator().ae()? };
    let n = unsafe { en.GetCount().ae()? };
    let mut out = Vec::new();
    for i in 0..n {
        let Ok(ctl) = (unsafe { en.GetSession(i) }) else { continue };
        if unsafe { ctl.GetState() }.map(|s| s == AudioSessionStateExpired).unwrap_or(true) {
            continue;
        }
        let (Ok(c2), Ok(vol)) = (ctl.cast::<IAudioSessionControl2>(), ctl.cast::<ISimpleAudioVolume>()) else { continue };
        if let Some(s) = session_info(&c2, &vol) {
            out.push((s, vol));
        }
    }
    out.sort_by(|a, b| (a.0.app == "system").cmp(&(b.0.app == "system")).then_with(|| a.0.name.to_lowercase().cmp(&b.0.name.to_lowercase())));
    Ok(out)
}

pub fn set_session(id: &str, volume: Option<f32>, muted: Option<bool>) -> ApiResult<AudioSession> {
    let (mut s, vol) = sessions()?
        .into_iter()
        .find(|(s, _)| s.id == id)
        .ok_or_else(|| ApiError::NotFound("That app is no longer playing audio".into()))?;
    unsafe {
        if let Some(v) = volume {
            let v = v.clamp(0.0, 1.0);
            vol.SetMasterVolume(v, std::ptr::null()).ae()?;
            s.volume = round2(v);
            if v > 0.0 && muted.is_none() && s.muted {
                let _ = vol.SetMute(false, std::ptr::null());
                s.muted = false;
            }
        }
        if let Some(m) = muted {
            vol.SetMute(m, std::ptr::null()).ae()?;
            s.muted = m;
        }
    }
    Ok(s)
}

pub fn set_volume(v: f32) -> ApiResult<()> {
    let ev = endpoint_volume(eRender)?;
    unsafe {
        ev.SetMasterVolumeLevelScalar(v.clamp(0.0, 1.0), std::ptr::null()).ae()?;
        if v > 0.0 {
            let _ = ev.SetMute(false, std::ptr::null());
        }
    }
    Ok(())
}

pub fn set_mute(m: bool) -> ApiResult<()> {
    let ev = endpoint_volume(eRender)?;
    unsafe { ev.SetMute(m, std::ptr::null()).ae() }
}

pub fn set_mic_mute(m: bool) -> ApiResult<()> {
    let ev = endpoint_volume(eCapture).map_err(|_| ApiError::Conflict("no microphone".into()))?;
    unsafe { ev.SetMute(m, std::ptr::null()).ae() }
}

// ---- IPolicyConfig (undocumented but stable since Vista; used by SoundSwitch, EarTrumpet…) ----

#[windows::core::interface("f8679f50-850a-41cf-9c72-430f290290c8")]
unsafe trait IPolicyConfig: windows::core::IUnknown {
    fn GetMixFormat(&self, device: PCWSTR, format: *mut *mut core::ffi::c_void) -> HRESULT;
    fn GetDeviceFormat(&self, device: PCWSTR, default: i32, format: *mut *mut core::ffi::c_void) -> HRESULT;
    fn ResetDeviceFormat(&self, device: PCWSTR) -> HRESULT;
    fn SetDeviceFormat(&self, device: PCWSTR, endpoint: *mut core::ffi::c_void, mix: *mut core::ffi::c_void) -> HRESULT;
    fn GetProcessingPeriod(&self, device: PCWSTR, default: i32, default_period: *mut i64, min_period: *mut i64) -> HRESULT;
    fn SetProcessingPeriod(&self, device: PCWSTR, period: *mut i64) -> HRESULT;
    fn GetShareMode(&self, device: PCWSTR, mode: *mut core::ffi::c_void) -> HRESULT;
    fn SetShareMode(&self, device: PCWSTR, mode: *mut core::ffi::c_void) -> HRESULT;
    fn GetPropertyValue(&self, device: PCWSTR, store: i32, key: *const core::ffi::c_void, value: *mut core::ffi::c_void) -> HRESULT;
    fn SetPropertyValue(&self, device: PCWSTR, store: i32, key: *const core::ffi::c_void, value: *mut core::ffi::c_void) -> HRESULT;
    fn SetDefaultEndpoint(&self, device: PCWSTR, role: ERole) -> HRESULT;
    fn SetEndpointVisibility(&self, device: PCWSTR, visible: i32) -> HRESULT;
}

const CLSID_POLICY_CONFIG_CLIENT: GUID = GUID::from_u128(0x870af99c_171d_4f9e_af0d_e63df40c2bc9);

pub fn set_default_output(id: &str) -> ApiResult<()> {
    let known = list(eRender)?.into_iter().chain(list(eCapture)?).any(|d| d.id == id);
    if !known {
        return Err(ApiError::NotFound(format!("audio device {id}")));
    }
    com();
    let pc: IPolicyConfig = unsafe { CoCreateInstance(&CLSID_POLICY_CONFIG_CLIENT, None, CLSCTX_ALL).ae()? };
    let w = wide(id);
    for role in [eConsole, eMultimedia, eCommunications] {
        unsafe { pc.SetDefaultEndpoint(PCWSTR(w.as_ptr()), role).ok().ae()? };
    }
    Ok(())
}
