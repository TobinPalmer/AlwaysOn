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
    eCapture, eCommunications, eConsole, eMultimedia, eRender, AudioSessionStateActive, AudioSessionStateExpired, EDataFlow, ERole,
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
        Some(AudioSession { id, name, app, pid, volume: round2(vol.GetMasterVolume().ok()?), muted: vol.GetMute().ok()?.as_bool(), output: None })
    }
}

/// Live (non-expired) sessions on one output device, with their volume interface.
fn device_sessions(d: &IMMDevice, out: &mut Vec<(AudioSession, ISimpleAudioVolume, String)>) -> ApiResult<()> {
    let dev_id = device_id(d);
    let mgr: IAudioSessionManager2 = unsafe { d.Activate(CLSCTX_ALL, None).ae()? };
    let en = unsafe { mgr.GetSessionEnumerator().ae()? };
    let n = unsafe { en.GetCount().ae()? };
    for i in 0..n {
        let Ok(ctl) = (unsafe { en.GetSession(i) }) else { continue };
        if unsafe { ctl.GetState() }.map(|s| s == AudioSessionStateExpired).unwrap_or(true) {
            continue;
        }
        let (Ok(c2), Ok(vol)) = (ctl.cast::<IAudioSessionControl2>(), ctl.cast::<ISimpleAudioVolume>()) else { continue };
        if let Some(s) = session_info(&c2, &vol) {
            out.push((s, vol, dev_id.clone()));
        }
    }
    Ok(())
}

/// The mixer: sessions on the default output plus, when per-app routing is available, apps
/// routed to other outputs (one entry per process: the session on the device it's routed to).
fn sessions() -> ApiResult<Vec<(AudioSession, ISimpleAudioVolume)>> {
    let default = default_device(eRender)?;
    let default_id = device_id(&default);
    let mut all = Vec::new();
    device_sessions(&default, &mut all)?;
    let policy = policy_factory();
    if policy.is_some() {
        let en = enumerator()?;
        if let Ok(coll) = unsafe { en.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) } {
            for i in 0..unsafe { coll.GetCount() }.unwrap_or(0) {
                if let Ok(d) = unsafe { coll.Item(i) } {
                    if device_id(&d) != default_id {
                        let _ = device_sessions(&d, &mut all);
                    }
                }
            }
        }
    }
    let mut out: Vec<(AudioSession, ISimpleAudioVolume)> = Vec::new();
    let mut taken: Vec<u32> = Vec::new();
    // Resolve each process's routing once, then keep the session on its effective device.
    let mut routes: Vec<(u32, Option<String>)> = Vec::new();
    for (s, _, _) in &all {
        if s.app != "system" && !routes.iter().any(|r| r.0 == s.pid) {
            let r = policy.as_ref().and_then(|p| p.get(s.pid));
            routes.push((s.pid, r));
        }
    }
    for pass in 0..2 {
        for (s, vol, dev) in &all {
            let system = s.app == "system";
            if system && dev != &default_id {
                continue;
            }
            if !system && taken.contains(&s.pid) {
                continue;
            }
            let output = routes.iter().find(|r| r.0 == s.pid).and_then(|r| r.1.clone());
            let effective = output.clone().unwrap_or_else(|| default_id.clone());
            // Pass 0: sessions on their effective device; pass 1: anything left (route unknown).
            if pass == 0 && dev != &effective {
                continue;
            }
            if pass == 1 && dev != &default_id && output.is_none() {
                continue;
            }
            if !system {
                taken.push(s.pid);
            } else if out.iter().any(|(o, _)| o.app == "system") {
                continue;
            }
            out.push((AudioSession { output, ..s.clone() }, vol.clone()));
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

// ---- IAudioPolicyConfig (per-app default endpoints) ----
//
// Undocumented WinRT activation factory behind Settings → "App volume and device preferences"
// (Windows 10 1803+), used by EarTrumpet. It derives from IInspectable; after 19 methods we don't
// use come SetPersistedDefaultAudioEndpoint / GetPersistedDefaultAudioEndpoint /
// ClearAllPersistedApplicationDefaultEndpoints. The IID changed in build 21390.

#[repr(C)]
struct PolicyVtbl {
    /// IUnknown (3) + IInspectable (3) + 19 unused methods.
    _skip: [usize; 25],
    set_persisted: unsafe extern "system" fn(*mut core::ffi::c_void, u32, EDataFlow, ERole, *mut core::ffi::c_void) -> HRESULT,
    get_persisted: unsafe extern "system" fn(*mut core::ffi::c_void, u32, EDataFlow, ERole, *mut *mut core::ffi::c_void) -> HRESULT,
    _clear_all: unsafe extern "system" fn(*mut core::ffi::c_void) -> HRESULT,
}

macro_rules! policy_iface {
    ($name:ident, $iid:expr) => {
        #[repr(transparent)]
        #[derive(Clone)]
        struct $name(windows::core::IUnknown);
        unsafe impl Interface for $name {
            type Vtable = PolicyVtbl;
            const IID: GUID = GUID::from_u128($iid);
        }
    };
}
policy_iface!(PolicyFactory21H2, 0xab3d4648_e242_459f_b02f_541c70306324);
policy_iface!(PolicyFactoryOld, 0x2a59116d_6c4f_45e0_a74f_707e3fef9258);

enum Policy {
    New(PolicyFactory21H2),
    Old(PolicyFactoryOld),
}

impl Policy {
    fn raw(&self) -> (*mut core::ffi::c_void, &PolicyVtbl) {
        match self {
            Policy::New(f) => (f.as_raw(), f.vtable()),
            Policy::Old(f) => (f.as_raw(), f.vtable()),
        }
    }
    fn get(&self, pid: u32) -> Option<String> {
        let (this, vt) = self.raw();
        let mut h: *mut core::ffi::c_void = std::ptr::null_mut();
        let hr = unsafe { (vt.get_persisted)(this, pid, eRender, eMultimedia, &mut h) };
        if hr.is_err() || h.is_null() {
            return None;
        }
        // Takes ownership of the returned HSTRING (freed on drop).
        let s: windows::core::HSTRING = unsafe { std::mem::transmute::<*mut core::ffi::c_void, windows::core::HSTRING>(h) };
        crate::audio_route::mm_id_from_policy(&s.to_string_lossy())
    }
    fn set(&self, pid: u32, device: Option<&str>) -> ApiResult<()> {
        let (this, vt) = self.raw();
        let h = device.map(|d| windows::core::HSTRING::from(crate::audio_route::policy_endpoint_id(d)));
        let raw: *mut core::ffi::c_void = match &h {
            Some(h) => unsafe { std::mem::transmute_copy::<windows::core::HSTRING, *mut core::ffi::c_void>(h) },
            None => std::ptr::null_mut(), // empty HSTRING = back to the system default
        };
        for role in [eConsole, eMultimedia] {
            unsafe { (vt.set_persisted)(this, pid, eRender, role, raw).ok().ae()? };
        }
        Ok(())
    }
}

fn policy_factory() -> Option<Policy> {
    use windows::Win32::System::WinRT::RoGetActivationFactory;
    com();
    let class = windows::core::HSTRING::from("Windows.Media.Internal.AudioPolicyConfig");
    unsafe {
        if let Ok(f) = RoGetActivationFactory::<PolicyFactory21H2>(&class) {
            return Some(Policy::New(f));
        }
        RoGetActivationFactory::<PolicyFactoryOld>(&class).ok().map(Policy::Old)
    }
}

pub fn app_output_supported() -> bool {
    policy_factory().is_some()
}

pub fn set_app_output(pid: u32, device: Option<&str>) -> ApiResult<()> {
    let p = policy_factory().ok_or_else(|| ApiError::unsupported("Per-app output devices aren't available on this Windows version"))?;
    p.set(pid, device)
}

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

/// Executable file names of processes with an *active* capture session (an app recording from
/// any microphone right now), across every active capture endpoint. Sorted, deduplicated.
pub fn capture_apps() -> ApiResult<Vec<String>> {
    let en = enumerator()?;
    let coll = unsafe { en.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE).ae()? };
    let mut out = Vec::new();
    for i in 0..unsafe { coll.GetCount() }.unwrap_or(0) {
        let Ok(d) = (unsafe { coll.Item(i) }) else { continue };
        let Ok(mgr) = (unsafe { d.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) }) else { continue };
        let Ok(se) = (unsafe { mgr.GetSessionEnumerator() }) else { continue };
        for j in 0..unsafe { se.GetCount() }.unwrap_or(0) {
            let Ok(ctl) = (unsafe { se.GetSession(j) }) else { continue };
            if unsafe { ctl.GetState() }.map(|s| s != AudioSessionStateActive).unwrap_or(true) {
                continue;
            }
            let Ok(c2) = ctl.cast::<IAudioSessionControl2>() else { continue };
            let pid = unsafe { c2.GetProcessId() }.unwrap_or(0);
            if pid == 0 {
                continue;
            }
            let exe = crate::platform::exe_for_pid(pid).unwrap_or_default();
            if let Some(f) = std::path::Path::new(&exe).file_name() {
                out.push(f.to_string_lossy().into_owned());
            }
        }
    }
    out.sort();
    out.dedup();
    Ok(out)
}
