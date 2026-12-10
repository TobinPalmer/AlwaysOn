//! Per-process extras on Windows: GPU engine utilisation (PDH), thread counts / base priority
//! (Toolhelp), efficiency mode (power throttling), suspend / resume (ntdll), exe metadata.
use std::collections::HashMap;
use std::time::Duration;

use ao_core::ApiError;
use parking_lot::Mutex;
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Performance::*;
use windows_sys::Win32::System::Threading::*;

use super::{open_process, wide};
use crate::platform::{ExeMeta, ProcExtra};
use crate::processes::Priority;

// ───────────────────────────── GPU (PDH) ─────────────────────────────

struct GpuQuery {
    query: PDH_HQUERY,
    counter: PDH_HCOUNTER,
}
// SAFETY: PDH handles are process-global and only used under the mutex below.
unsafe impl Send for GpuQuery {}

static GPU_QUERY: Mutex<Option<Option<GpuQuery>>> = Mutex::new(None);

fn open_gpu_query() -> Option<GpuQuery> {
    let mut query: PDH_HQUERY = std::ptr::null_mut();
    // SAFETY: out-pointer is valid; a null data source means "live data".
    if unsafe { PdhOpenQueryW(std::ptr::null(), 0, &mut query) } != 0 {
        return None;
    }
    let path = wide(r"\GPU Engine(*)\Utilization Percentage");
    let mut counter: PDH_HCOUNTER = std::ptr::null_mut();
    // SAFETY: valid query handle and NUL-terminated path.
    if unsafe { PdhAddEnglishCounterW(query, path.as_ptr(), 0, &mut counter) } != 0 {
        // SAFETY: query was opened above.
        unsafe { PdhCloseQuery(query) };
        return None;
    }
    // Rate counters need a first collection before values are available.
    // SAFETY: valid query.
    unsafe { PdhCollectQueryData(query) };
    Some(GpuQuery { query, counter })
}

/// `pid_1234_luid_..._engtype_3D` → (1234, "3D")
fn parse_engine_instance(name: &str) -> Option<(u32, String)> {
    let rest = name.strip_prefix("pid_")?;
    let pid: u32 = rest.split('_').next()?.parse().ok()?;
    let eng = name.rsplit_once("engtype_").map(|(_, e)| e.to_string()).unwrap_or_default();
    Some((pid, eng))
}

/// Per-process GPU utilisation in %: the busiest engine type (3D, copy, video…) summed over all
/// adapters and engines of that type, like Task Manager's "GPU" column.
pub fn process_gpu() -> HashMap<u32, f64> {
    let mut g = GPU_QUERY.lock();
    let Some(q) = g.get_or_insert_with(open_gpu_query).as_ref() else {
        return HashMap::new();
    };
    let mut out: HashMap<(u32, String), f64> = HashMap::new();
    // SAFETY: valid query; buffers are sized from the first PDH_MORE_DATA call.
    unsafe {
        if PdhCollectQueryData(q.query) != 0 {
            return HashMap::new();
        }
        let (mut size, mut count) = (0u32, 0u32);
        let rc = PdhGetFormattedCounterArrayW(q.counter, PDH_FMT_DOUBLE, &mut size, &mut count, std::ptr::null_mut());
        if rc != PDH_MORE_DATA || size == 0 {
            return HashMap::new();
        }
        // u64 backing keeps the item array suitably aligned.
        let mut buf = vec![0u64; (size as usize).div_ceil(8) + 1];
        let items = buf.as_mut_ptr().cast::<PDH_FMT_COUNTERVALUE_ITEM_W>();
        if PdhGetFormattedCounterArrayW(q.counter, PDH_FMT_DOUBLE, &mut size, &mut count, items) != 0 {
            return HashMap::new();
        }
        for i in 0..count as usize {
            let it = &*items.add(i);
            if it.FmtValue.CStatus != 0 || it.szName.is_null() {
                continue;
            }
            let mut len = 0;
            while *it.szName.add(len) != 0 {
                len += 1;
            }
            let name = String::from_utf16_lossy(std::slice::from_raw_parts(it.szName, len));
            let v = it.FmtValue.Anonymous.doubleValue;
            if let Some(k) = parse_engine_instance(&name) {
                if v > 0.0 {
                    *out.entry(k).or_default() += v;
                }
            }
        }
    }
    let mut per_pid: HashMap<u32, f64> = HashMap::new();
    for ((pid, _), v) in out {
        let e = per_pid.entry(pid).or_default();
        *e = e.max(v.min(100.0));
    }
    per_pid
}

// ───────────────────────────── Toolhelp / priority / efficiency ─────────────────────────────

fn priority_from_base(base: i32) -> Option<Priority> {
    Some(match base {
        4 => Priority::Idle,
        6 => Priority::BelowNormal,
        8 => Priority::Normal,
        10 => Priority::AboveNormal,
        13 | 24 => Priority::High,
        _ => return None,
    })
}

fn efficiency_of(h: HANDLE) -> Option<bool> {
    let mut st = PROCESS_POWER_THROTTLING_STATE { Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION, ControlMask: 0, StateMask: 0 };
    // SAFETY: valid handle, correctly sized struct.
    let ok = unsafe {
        GetProcessInformation(h, ProcessPowerThrottling, (&mut st as *mut PROCESS_POWER_THROTTLING_STATE).cast(), std::mem::size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32)
    };
    (ok != 0).then_some(st.ControlMask & st.StateMask & PROCESS_POWER_THROTTLING_EXECUTION_SPEED != 0)
}

/// Thread count, base priority and efficiency mode for every process (one Toolhelp snapshot).
pub fn process_extras() -> HashMap<u32, ProcExtra> {
    use windows_sys::Win32::System::Diagnostics::ToolHelp::*;
    let mut out = HashMap::new();
    // SAFETY: plain FFI; the snapshot handle is closed below.
    let snap = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snap == INVALID_HANDLE_VALUE || snap.is_null() {
        return out;
    }
    let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
    // SAFETY: valid snapshot and correctly sized entry.
    let mut ok = unsafe { Process32FirstW(snap, &mut e) } != 0;
    while ok {
        let pid = e.th32ProcessID;
        if pid != 0 {
            let efficiency = open_process(pid, PROCESS_QUERY_LIMITED_INFORMATION).ok().and_then(|h| efficiency_of(h.0));
            out.insert(pid, ProcExtra { threads: Some(e.cntThreads), priority: priority_from_base(e.pcPriClassBase), efficiency });
        }
        // SAFETY: as above.
        ok = unsafe { Process32NextW(snap, &mut e) } != 0;
    }
    // SAFETY: snapshot handle from CreateToolhelp32Snapshot.
    unsafe { CloseHandle(snap) };
    out
}

pub fn process_handles(pid: u32) -> Option<u32> {
    let h = open_process(pid, PROCESS_QUERY_LIMITED_INFORMATION).ok()?;
    let mut n = 0u32;
    // SAFETY: valid handle and out-pointer.
    (unsafe { GetProcessHandleCount(h.0, &mut n) } != 0).then_some(n)
}

/// Windows 11 "Efficiency mode": EcoQoS (execution-speed throttling) plus idle priority, exactly
/// what Task Manager toggles. Turning it off restores normal priority.
pub fn set_efficiency(pid: u32, on: bool) -> Result<(), ApiError> {
    let h = open_process(pid, PROCESS_SET_INFORMATION)?;
    let st = PROCESS_POWER_THROTTLING_STATE {
        Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        ControlMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
        StateMask: if on { PROCESS_POWER_THROTTLING_EXECUTION_SPEED } else { 0 },
    };
    // SAFETY: valid handle opened with PROCESS_SET_INFORMATION; correctly sized struct.
    let ok = unsafe {
        SetProcessInformation(h.0, ProcessPowerThrottling, (&st as *const PROCESS_POWER_THROTTLING_STATE).cast(), std::mem::size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32)
    };
    if ok == 0 {
        return Err(ApiError::bad(format!("can't change efficiency mode: {}", std::io::Error::last_os_error())));
    }
    let class = if on { IDLE_PRIORITY_CLASS } else { NORMAL_PRIORITY_CLASS };
    // SAFETY: as above.
    unsafe { SetPriorityClass(h.0, class) };
    Ok(())
}

// ───────────────────────────── suspend / resume ─────────────────────────────

#[link(name = "ntdll")]
extern "system" {
    fn NtSuspendProcess(process: HANDLE) -> i32;
    fn NtResumeProcess(process: HANDLE) -> i32;
}

/// Freeze / thaw every thread of a process (what Resource Monitor's "Suspend process" does).
pub fn suspend_process(pid: u32, suspend: bool) -> Result<(), ApiError> {
    let h = open_process(pid, PROCESS_SUSPEND_RESUME)?;
    // SAFETY: valid handle opened with PROCESS_SUSPEND_RESUME.
    let st = unsafe {
        if suspend {
            NtSuspendProcess(h.0)
        } else {
            NtResumeProcess(h.0)
        }
    };
    if st < 0 {
        return Err(ApiError::bad(format!("{} failed (NTSTATUS {st:#x})", if suspend { "suspend" } else { "resume" })));
    }
    Ok(())
}

// ───────────────────────────── exe metadata / relaunch ─────────────────────────────

/// FileDescription / version / Authenticode signer for each exe, in one PowerShell call.
pub async fn exe_meta(paths: &[String]) -> HashMap<String, ExeMeta> {
    if paths.is_empty() {
        return HashMap::new();
    }
    let list = paths.iter().map(|p| format!("'{}'", p.replace('\'', "''"))).collect::<Vec<_>>().join(",");
    let script = format!(
        "$ErrorActionPreference='SilentlyContinue'; @({list}) | ForEach-Object {{ $v=(Get-Item -LiteralPath $_).VersionInfo; \
         $s=Get-AuthenticodeSignature -LiteralPath $_; [pscustomobject]@{{path=$_; description=$v.FileDescription; product=$v.ProductName; \
         version=$v.ProductVersion; status=\"$($s.Status)\"; subject=$s.SignerCertificate.Subject}} }} | ConvertTo-Json -Compress"
    );
    let out = ao_core::cmd::powershell(&script, Duration::from_secs(30 + paths.len() as u64)).await;
    crate::processes::parse_exe_meta(&out.stdout)
}

/// Start an executable as the signed-in user, un-elevated, through the shell (explorer.exe), the
/// same way `open_path` does. Original command-line arguments are not passed on.
pub async fn relaunch(exe: &str, _args: &[String]) -> Result<(), ApiError> {
    let mut c = ao_core::cmd::command("explorer.exe");
    c.arg(exe);
    c.kill_on_drop(false);
    c.spawn().map_err(|e| ApiError::internal(format!("explorer.exe: {e}")))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn engine_instance() {
        assert_eq!(
            parse_engine_instance("pid_11204_luid_0x00000000_0x0000D1C5_phys_0_eng_0_engtype_3D"),
            Some((11204, "3D".into()))
        );
        assert_eq!(parse_engine_instance("_Total"), None);
        assert_eq!(priority_from_base(8), Some(Priority::Normal));
        assert_eq!(priority_from_base(7), None);
    }
}
