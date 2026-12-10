//! ASUS ATKACPI driver access (`\\.\ATKACPI`), the same interface Armoury Crate and G-Helper use.
//!
//! Buffer layout for IOCTL `0x0022240C`: `[method u32 LE][args_len u32 LE][args…]`, 16-byte reply.
//! * `DSTS` (0x53545344) – read a device: args = `[device_id u32][arg u32]`. Reply u32: bit 16 =
//!   "present", low 16 bits = value. Fan curves return a 16-byte buffer `[8 temps][8 percents]`.
//! * `DEVS` (0x53564544) – write a device: args = `[device_id u32][value u32]` or
//!   `[device_id u32][bytes…]`. Reply u32 `1` = OK.
use parking_lot::Mutex;
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{CloseHandle, GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
};
use windows_sys::Win32::System::IO::DeviceIoControl;

const CONTROL_CODE: u32 = 0x0022_240C;
const DSTS: u32 = 0x5354_5344;
const DEVS: u32 = 0x5356_4544;

pub const CPU_FAN: u32 = 0x0011_0013;
pub const GPU_FAN: u32 = 0x0011_0014;
pub const MID_FAN: u32 = 0x0011_0031;
pub const PERFORMANCE_MODE: u32 = 0x0012_0075;
pub const CPU_FAN_CURVE: u32 = 0x0011_0024;
pub const GPU_FAN_CURVE: u32 = 0x0011_0025;
pub const BATTERY_LIMIT: u32 = 0x0012_0057;
pub const GPU_ECO: u32 = 0x0009_0020;
pub const GPU_MUX: u32 = 0x0009_0016;
/// Keyboard backlight level (asus-wmi `ASUS_WMI_DEVID_KBD_BACKLIGHT`): DSTS low 7 bits = level 0-3,
/// DEVS `0x80 | level`.
pub const KBD_BACKLIGHT: u32 = 0x0005_0021;
pub const TEMP_CPU: u32 = 0x0012_0094;
#[allow(dead_code)] // dGPU temp is read via NVML; kept for reference
pub const TEMP_GPU: u32 = 0x0012_0097;

struct Device {
    handle: HANDLE,
    writable: bool,
}
// The handle is only ever used while holding the mutex.
unsafe impl Send for Device {}

impl Drop for Device {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.handle) };
    }
}

struct State {
    dev: Option<Device>,
    /// Back-off after a failed open so we don't hammer CreateFile every tick on non-ASUS machines.
    retry_at: Option<Instant>,
}

static STATE: Mutex<State> = Mutex::new(State { dev: None, retry_at: None });

fn open(access: u32) -> Option<HANDLE> {
    let name: Vec<u16> = r"\\.\ATKACPI".encode_utf16().chain(std::iter::once(0)).collect();
    let h = unsafe {
        CreateFileW(
            name.as_ptr(),
            access,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_ATTRIBUTE_NORMAL,
            std::ptr::null_mut(),
        )
    };
    if h == INVALID_HANDLE_VALUE || h.is_null() {
        None
    } else {
        Some(h)
    }
}

fn with_device<R>(need_write: bool, f: impl FnOnce(HANDLE) -> Option<R>) -> Option<R> {
    let mut st = STATE.lock();
    if st.dev.as_ref().map(|d| need_write && !d.writable).unwrap_or(false) {
        st.dev = None; // reopen read-write
    }
    if st.dev.is_none() {
        if let Some(t) = st.retry_at {
            if Instant::now() < t {
                return None;
            }
        }
        if let Some(h) = open(GENERIC_READ | GENERIC_WRITE) {
            st.dev = Some(Device { handle: h, writable: true });
        } else if !need_write {
            if let Some(h) = open(GENERIC_READ) {
                st.dev = Some(Device { handle: h, writable: false });
            }
        }
        if st.dev.is_none() {
            st.retry_at = Some(Instant::now() + Duration::from_secs(60));
            return None;
        }
        st.retry_at = None;
    }
    let h = st.dev.as_ref().unwrap().handle;
    let r = f(h);
    if r.is_none() {
        // Driver hiccup or device went away: reopen next time.
        st.dev = None;
    }
    r
}

fn call(method: u32, args: &[u8]) -> Option<[u8; 16]> {
    let mut buf = Vec::with_capacity(8 + args.len());
    buf.extend_from_slice(&method.to_le_bytes());
    buf.extend_from_slice(&(args.len() as u32).to_le_bytes());
    buf.extend_from_slice(args);
    with_device(method == DEVS, |h| {
        let mut out = [0u8; 16];
        let mut returned = 0u32;
        let ok = unsafe {
            DeviceIoControl(
                h,
                CONTROL_CODE,
                buf.as_ptr().cast(),
                buf.len() as u32,
                out.as_mut_ptr().cast(),
                out.len() as u32,
                &mut returned,
                std::ptr::null_mut(),
            )
        };
        if ok == 0 || returned < 4 {
            None
        } else {
            Some(out)
        }
    })
}

fn u32_at(b: &[u8; 16]) -> u32 {
    u32::from_le_bytes([b[0], b[1], b[2], b[3]])
}

/// Raw DSTS reply (first u32).
pub fn dsts_raw(device: u32, arg: u32) -> Option<u32> {
    let mut a = [0u8; 8];
    a[..4].copy_from_slice(&device.to_le_bytes());
    a[4..].copy_from_slice(&arg.to_le_bytes());
    call(DSTS, &a).map(|b| u32_at(&b))
}

/// Full 16-byte DSTS reply (fan curves).
pub fn dsts_buf(device: u32, arg: u32) -> Option<[u8; 16]> {
    let mut a = [0u8; 8];
    a[..4].copy_from_slice(&device.to_le_bytes());
    a[4..].copy_from_slice(&arg.to_le_bytes());
    call(DSTS, &a)
}

/// G-Helper's `DeviceGet`: value with the presence bit removed; negative = unsupported.
pub fn device_get(device: u32) -> Option<i32> {
    dsts_raw(device, 0).map(|v| (v as i32).wrapping_sub(0x10000))
}

/// DEVS with a u32 value. Returns `true` when the BIOS acknowledged (status 1).
pub fn devs(device: u32, value: u32) -> Option<bool> {
    let mut a = [0u8; 8];
    a[..4].copy_from_slice(&device.to_le_bytes());
    a[4..].copy_from_slice(&value.to_le_bytes());
    call(DEVS, &a).map(|b| u32_at(&b) == 1)
}

/// DEVS with a byte payload (fan curves).
pub fn devs_bytes(device: u32, params: &[u8]) -> Option<bool> {
    let mut a = Vec::with_capacity(4 + params.len());
    a.extend_from_slice(&device.to_le_bytes());
    a.extend_from_slice(params);
    call(DEVS, &a).map(|b| u32_at(&b) == 1)
}

pub fn present() -> bool {
    with_device(false, |_| Some(())).is_some()
}

/// Fan speed in RPM (BIOS reports hundreds of RPM). Validation mirrors the reference C#.
pub fn fan_rpm(device: u32) -> Option<u32> {
    let status = dsts_raw(device, 0)?;
    let speed = status & 0xFFFF;
    if status & 0x10000 == 0 || speed > 120 {
        return None;
    }
    Some(speed * 100)
}

/// Temperature sensor in °C (ASUS exposes CPU/GPU temps on newer models).
pub fn temp(device: u32) -> Option<f32> {
    let v = device_get(device)?;
    (1..=120).contains(&v).then_some(v as f32)
}
