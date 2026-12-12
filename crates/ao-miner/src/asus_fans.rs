//! ASUS ROG/Zephyrus ATKACPI fan & GPU thermal profile while GPU mining.
//!
//! Mirrors the verified `\\.\ATKACPI` DEVS protocol used by `mining_thermal.py`
//! and G-Helper: sets Turbo mode (`0x00120075 = 1`), forces 100% CPU & GPU fan
//! curves (`0x00110024`, `0x00110025`), and raises TGP/boost (`0x00120098`,
//! `0x001200C0`, `0x001200C2`). Restores the prior mode when mining stops.

#[cfg(windows)]
mod imp {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    use windows_sys::Win32::Foundation::{CloseHandle, GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
    };
    use windows_sys::Win32::System::IO::DeviceIoControl;

    const IOCTL_ATKACPI: u32 = 0x0022_240C;
    const DSTS: u32 = 0x5354_5344;
    const DEVS: u32 = 0x5356_4544;

    const PERFORMANCE_MODE: u32 = 0x0012_0075;
    const CPU_FAN_CURVE: u32 = 0x0011_0024;
    const GPU_FAN_CURVE: u32 = 0x0011_0025;
    const GPU_POWER_VAR: u32 = 0x0012_0098;
    const GPU_BOOST_W: u32 = 0x0012_00C0;
    const GPU_TEMP_TARGET: u32 = 0x0012_00C2;

    const MAX_FAN_CURVE: [u8; 16] = [30, 40, 50, 55, 60, 65, 70, 80, 100, 100, 100, 100, 100, 100, 100, 100];
    const REAPPLY_INTERVAL: Duration = Duration::from_secs(45);

    #[derive(Default)]
    struct State {
        mining_applied: bool,
        saved_mode: Option<u32>,
        last_apply: Option<Instant>,
        unsupported: bool,
    }

    static STATE: Mutex<State> = Mutex::new(State {
        mining_applied: false,
        saved_mode: None,
        last_apply: None,
        unsupported: false,
    });
    static INFLIGHT: AtomicBool = AtomicBool::new(false);

    struct HandleGuard(HANDLE);
    impl Drop for HandleGuard {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }

    fn open_atkacpi() -> Option<HandleGuard> {
        let name: Vec<u16> = r"\\.\ATKACPI".encode_utf16().chain(std::iter::once(0)).collect();
        let h = unsafe {
            CreateFileW(
                name.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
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
            Some(HandleGuard(h))
        }
    }

    fn call(h: HANDLE, method: u32, args: &[u8]) -> Option<u32> {
        let mut in_buf = Vec::with_capacity(8 + args.len());
        in_buf.extend_from_slice(&method.to_le_bytes());
        in_buf.extend_from_slice(&(args.len() as u32).to_le_bytes());
        in_buf.extend_from_slice(args);
        let mut out_buf = [0u8; 16];
        let mut returned = 0u32;
        let ok = unsafe {
            DeviceIoControl(
                h,
                IOCTL_ATKACPI,
                in_buf.as_ptr().cast(),
                in_buf.len() as u32,
                out_buf.as_mut_ptr().cast(),
                out_buf.len() as u32,
                &mut returned,
                std::ptr::null_mut(),
            )
        };
        if ok == 0 || returned < 4 {
            None
        } else {
            Some(u32::from_le_bytes([out_buf[0], out_buf[1], out_buf[2], out_buf[3]]))
        }
    }

    fn dsts(h: HANDLE, device: u32) -> Option<u32> {
        let mut args = [0u8; 8];
        args[..4].copy_from_slice(&device.to_le_bytes());
        call(h, DSTS, &args)
    }

    fn devs_u32(h: HANDLE, device: u32, value: u32) -> bool {
        let mut args = [0u8; 8];
        args[..4].copy_from_slice(&device.to_le_bytes());
        args[4..].copy_from_slice(&value.to_le_bytes());
        call(h, DEVS, &args).is_some()
    }

    fn devs_bytes(h: HANDLE, device: u32, bytes: &[u8]) -> bool {
        let mut args = Vec::with_capacity(4 + bytes.len());
        args.extend_from_slice(&device.to_le_bytes());
        args.extend_from_slice(bytes);
        call(h, DEVS, &args).is_some()
    }

    fn apply_mining_blocking() {
        let Some(h) = open_atkacpi() else {
            if let Ok(mut st) = STATE.lock() {
                st.unsupported = true;
            }
            return;
        };
        let already_applied = STATE.lock().map(|s| s.mining_applied).unwrap_or(false);
        if !already_applied {
            if let Some(raw) = dsts(h.0, PERFORMANCE_MODE) {
                if (raw & 0x10000) != 0 {
                    let mode = raw & 0xFFFF;
                    // Avoid saving Turbo(1) as the restore baseline if already boosted.
                    let baseline = if mode == 1 { 0 } else { mode };
                    if let Ok(mut st) = STATE.lock() {
                        st.saved_mode.get_or_insert(baseline);
                    }
                }
            }
        }
        let ok_mode = devs_u32(h.0, PERFORMANCE_MODE, 1);
        std::thread::sleep(Duration::from_millis(150));
        let ok_cpu = devs_bytes(h.0, CPU_FAN_CURVE, &MAX_FAN_CURVE);
        let ok_gpu = devs_bytes(h.0, GPU_FAN_CURVE, &MAX_FAN_CURVE);
        std::thread::sleep(Duration::from_millis(400));
        let _ = devs_u32(h.0, GPU_POWER_VAR, 25);
        let _ = devs_u32(h.0, GPU_BOOST_W, 25);
        let _ = devs_u32(h.0, GPU_TEMP_TARGET, 87);
        if ok_mode && ok_cpu && ok_gpu {
            if let Ok(mut st) = STATE.lock() {
                st.mining_applied = true;
                st.last_apply = Some(Instant::now());
            }
            if !already_applied {
                tracing::info!("Applied maxed ASUS ATKACPI fan profile for GPU mining");
            }
        } else {
            tracing::warn!("Partial ASUS ATKACPI fan profile apply (mode={ok_mode}, cpu={ok_cpu}, gpu={ok_gpu})");
        }
    }

    fn restore_normal_blocking() {
        let restore_mode = {
            let Ok(st) = STATE.lock() else { return };
            if !st.mining_applied {
                return;
            }
            st.saved_mode.unwrap_or(0)
        };
        let Some(h) = open_atkacpi() else { return };
        let ok = devs_u32(h.0, PERFORMANCE_MODE, restore_mode);
        std::thread::sleep(Duration::from_millis(200));
        let _ = devs_u32(h.0, GPU_TEMP_TARGET, 87);
        if ok {
            if let Ok(mut st) = STATE.lock() {
                st.mining_applied = false;
                st.saved_mode = None;
                st.last_apply = None;
            }
            tracing::info!("Restored normal ASUS ATKACPI fan profile (mode {restore_mode})");
        }
    }

    pub fn ensure_mining() {
        let should_run = {
            let Ok(st) = STATE.lock() else { return };
            if st.unsupported {
                return;
            }
            !st.mining_applied || st.last_apply.is_none_or(|t| t.elapsed() >= REAPPLY_INTERVAL)
        };
        if !should_run || INFLIGHT.swap(true, Ordering::AcqRel) {
            return;
        }
        tokio::task::spawn_blocking(|| {
            apply_mining_blocking();
            INFLIGHT.store(false, Ordering::Release);
        });
    }

    pub fn ensure_normal() {
        let should_run = {
            let Ok(st) = STATE.lock() else { return };
            st.mining_applied
        };
        if !should_run || INFLIGHT.swap(true, Ordering::AcqRel) {
            return;
        }
        tokio::task::spawn_blocking(|| {
            restore_normal_blocking();
            INFLIGHT.store(false, Ordering::Release);
        });
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn ensure_mining() {}
    pub fn ensure_normal() {}
}

pub use imp::{ensure_mining, ensure_normal};
