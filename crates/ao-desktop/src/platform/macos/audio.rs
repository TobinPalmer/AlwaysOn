//! Master volume / mute, mic mute and default output selection through the CoreAudio HAL.
//! Per-app sessions (Windows volume mixer) don't exist on macOS → `sessions` empty and
//! `set_session` unsupported. Device ids are CoreAudio UIDs (stable across reboots).

use crate::platform::{AudioDevice, AudioSession, AudioState};
use ao_core::{ApiError, ApiResult};
use objc2::rc::Retained;
use objc2_foundation::NSString;
use std::ffi::c_void;

#[repr(C)]
struct Addr {
    selector: u32,
    scope: u32,
    element: u32,
}

#[link(name = "CoreAudio", kind = "framework")]
extern "C" {
    fn AudioObjectGetPropertyDataSize(id: u32, addr: *const Addr, qsize: u32, qdata: *const c_void, size: *mut u32) -> i32;
    fn AudioObjectGetPropertyData(id: u32, addr: *const Addr, qsize: u32, qdata: *const c_void, size: *mut u32, data: *mut c_void) -> i32;
    fn AudioObjectSetPropertyData(id: u32, addr: *const Addr, qsize: u32, qdata: *const c_void, size: u32, data: *const c_void) -> i32;
    fn AudioObjectHasProperty(id: u32, addr: *const Addr) -> u8;
    fn AudioObjectIsPropertySettable(id: u32, addr: *const Addr, out: *mut u8) -> i32;
}

const fn fourcc(s: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*s)
}

const SYSTEM: u32 = 1;
const GLOBAL: u32 = fourcc(b"glob");
const OUTPUT: u32 = fourcc(b"outp");
const INPUT: u32 = fourcc(b"inpt");
const DEVICES: u32 = fourcc(b"dev#");
const DEFAULT_OUT: u32 = fourcc(b"dOut");
const DEFAULT_IN: u32 = fourcc(b"dIn ");
const DEFAULT_SYS_OUT: u32 = fourcc(b"sOut");
const NAME: u32 = fourcc(b"lnam");
const UID: u32 = fourcc(b"uid ");
const STREAMS: u32 = fourcc(b"stm#");
const VOLUME: u32 = fourcc(b"volm");
const MUTE: u32 = fourcc(b"mute");

fn addr(selector: u32, scope: u32, element: u32) -> Addr {
    Addr { selector, scope, element }
}

fn has(id: u32, a: &Addr) -> bool {
    unsafe { AudioObjectHasProperty(id, a) != 0 }
}

fn settable(id: u32, a: &Addr) -> bool {
    let mut s = 0u8;
    has(id, a) && unsafe { AudioObjectIsPropertySettable(id, a, &mut s) } == 0 && s != 0
}

fn get<T: Copy + Default>(id: u32, a: &Addr) -> Option<T> {
    let mut v = T::default();
    let mut size = std::mem::size_of::<T>() as u32;
    let st = unsafe { AudioObjectGetPropertyData(id, a, 0, std::ptr::null(), &mut size, (&mut v as *mut T).cast()) };
    (st == 0).then_some(v)
}

fn set<T: Copy>(id: u32, a: &Addr, v: T) -> bool {
    unsafe { AudioObjectSetPropertyData(id, a, 0, std::ptr::null(), std::mem::size_of::<T>() as u32, (&v as *const T).cast()) == 0 }
}

fn size(id: u32, a: &Addr) -> u32 {
    let mut s = 0u32;
    if unsafe { AudioObjectGetPropertyDataSize(id, a, 0, std::ptr::null(), &mut s) } != 0 {
        return 0;
    }
    s
}

fn string(id: u32, selector: u32) -> Option<String> {
    let a = addr(selector, GLOBAL, 0);
    let mut p: *const c_void = std::ptr::null();
    let mut size = std::mem::size_of::<*const c_void>() as u32;
    let st = unsafe { AudioObjectGetPropertyData(id, &a, 0, std::ptr::null(), &mut size, (&mut p as *mut *const c_void).cast()) };
    if st != 0 {
        return None;
    }
    // CFStringRef, +1 (toll-free bridged to NSString).
    let s: Option<Retained<NSString>> = unsafe { Retained::from_raw(p as *mut NSString) };
    s.map(|s| s.to_string())
}

fn device_ids() -> Vec<u32> {
    let a = addr(DEVICES, GLOBAL, 0);
    let n = size(SYSTEM, &a) as usize / 4;
    if n == 0 {
        return Vec::new();
    }
    let mut ids = vec![0u32; n];
    let mut sz = (n * 4) as u32;
    let st = unsafe { AudioObjectGetPropertyData(SYSTEM, &a, 0, std::ptr::null(), &mut sz, ids.as_mut_ptr().cast()) };
    if st != 0 {
        return Vec::new();
    }
    ids.truncate(sz as usize / 4);
    ids
}

fn has_streams(id: u32, scope: u32) -> bool {
    size(id, &addr(STREAMS, scope, 0)) > 0
}

fn default_dev(sel: u32) -> Option<u32> {
    get::<u32>(SYSTEM, &addr(sel, GLOBAL, 0)).filter(|&d| d != 0)
}

/// Elements carrying a property: the main element if present, else channels 1 and 2.
fn elements(id: u32, sel: u32, scope: u32) -> Vec<u32> {
    if has(id, &addr(sel, scope, 0)) {
        return vec![0];
    }
    [1, 2].into_iter().filter(|&e| has(id, &addr(sel, scope, e))).collect()
}

fn read_volume(id: u32, scope: u32) -> Option<f32> {
    let els = elements(id, VOLUME, scope);
    let v: Vec<f32> = els.iter().filter_map(|&e| get::<f32>(id, &addr(VOLUME, scope, e))).collect();
    (!v.is_empty()).then(|| v.iter().sum::<f32>() / v.len() as f32)
}

fn read_mute(id: u32, scope: u32) -> Option<bool> {
    elements(id, MUTE, scope).first().and_then(|&e| get::<u32>(id, &addr(MUTE, scope, e))).map(|m| m != 0)
}

fn write_all<T: Copy>(id: u32, sel: u32, scope: u32, v: T) -> bool {
    let els: Vec<u32> = elements(id, sel, scope).into_iter().filter(|&e| settable(id, &addr(sel, scope, e))).collect();
    // Set every element (no short-circuit), then report whether all took.
    let failed = els.iter().filter(|&&e| !set(id, &addr(sel, scope, e), v)).count();
    !els.is_empty() && failed == 0
}

fn list(scope: u32, default: Option<u32>) -> Vec<AudioDevice> {
    device_ids()
        .into_iter()
        .filter(|&d| has_streams(d, scope))
        .filter_map(|d| {
            let id = string(d, UID)?;
            // Hide CoreAudio's private aggregate devices (e.g. CADefaultDeviceAggregate-…).
            if id.starts_with("CADefaultDeviceAggregate") {
                return None;
            }
            Some(AudioDevice { name: string(d, NAME).unwrap_or_else(|| id.clone()), id, default: Some(d) == default })
        })
        .collect()
}

pub fn audio_state() -> ApiResult<AudioState> {
    let out = default_dev(DEFAULT_OUT);
    let inp = default_dev(DEFAULT_IN);
    Ok(AudioState {
        volume: out.and_then(|d| read_volume(d, OUTPUT)).unwrap_or(1.0),
        muted: out.and_then(|d| read_mute(d, OUTPUT)).unwrap_or(false),
        mic_muted: inp.and_then(|d| read_mute(d, INPUT)),
        mic_volume: inp.and_then(|d| read_volume(d, INPUT)),
        devices: list(OUTPUT, out),
        inputs: list(INPUT, inp),
        can_switch: true,
        sessions: Vec::new(),
    })
}

pub fn set_volume(v: f32) -> ApiResult<()> {
    let d = default_dev(DEFAULT_OUT).ok_or_else(|| ApiError::unsupported("no output device"))?;
    if write_all(d, VOLUME, OUTPUT, v.clamp(0.0, 1.0)) {
        Ok(())
    } else {
        Err(ApiError::unsupported("this output device has no software volume control"))
    }
}

pub fn set_mute(m: bool) -> ApiResult<()> {
    let d = default_dev(DEFAULT_OUT).ok_or_else(|| ApiError::unsupported("no output device"))?;
    if write_all(d, MUTE, OUTPUT, m as u32) {
        Ok(())
    } else {
        Err(ApiError::unsupported("this output device can't be muted"))
    }
}

pub fn set_mic_mute(m: bool) -> ApiResult<()> {
    let d = default_dev(DEFAULT_IN).ok_or_else(|| ApiError::unsupported("no microphone"))?;
    if write_all(d, MUTE, INPUT, m as u32) {
        return Ok(());
    }
    Err(ApiError::unsupported("this microphone has no mute control"))
}

pub fn set_default_output(id: &str) -> ApiResult<()> {
    let dev = device_ids()
        .into_iter()
        .find(|&d| has_streams(d, OUTPUT) && string(d, UID).as_deref() == Some(id))
        .ok_or_else(|| ApiError::NotFound("unknown output device".into()))?;
    let old = default_dev(DEFAULT_OUT);
    if !set(SYSTEM, &addr(DEFAULT_OUT, GLOBAL, 0), dev) {
        return Err(ApiError::internal("CoreAudio refused the default device change"));
    }
    // Keep alerts on the same device if they followed the default before.
    if old.is_some() && default_dev(DEFAULT_SYS_OUT) == old {
        set(SYSTEM, &addr(DEFAULT_SYS_OUT, GLOBAL, 0), dev);
    }
    Ok(())
}

pub fn set_session(_id: &str, _volume: Option<f32>, _muted: Option<bool>) -> ApiResult<AudioSession> {
    Err(ApiError::unsupported("per-app volume isn't available on macOS"))
}

/// CoreAudio has no per-process output routing (apps pick their own device).
pub fn app_output_supported() -> bool {
    false
}

pub fn set_app_output(_pid: u32, _device: Option<&str>) -> ApiResult<()> {
    Err(ApiError::unsupported("per-app output devices aren't available on macOS"))
}

/// Apps recording from a mic right now. Not implemented (candidate: CoreAudio
/// `kAudioHardwarePropertyProcessObjectList` + `kAudioProcessPropertyIsRunningInput`, macOS 14+),
/// so the auto-switch "call" trigger is unavailable (cap `audio_switch_call` false).
pub fn capture_apps() -> ApiResult<Vec<String>> {
    Err(ApiError::unsupported("detecting apps using the mic on macOS"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fourccs() {
        assert_eq!(GLOBAL, 0x676c_6f62);
        assert_eq!(DEFAULT_IN, 0x6449_6e20);
    }

    #[test]
    #[ignore = "live: reads the audio hardware"]
    fn live_state() {
        println!("{:#?}", audio_state().unwrap());
    }
}
