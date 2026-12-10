//! Per-process network byte counters from the Microsoft-Windows-Kernel-Network ETW provider (the
//! same source Resource Monitor uses). Needs an elevated agent (or membership of "Performance Log
//! Users"); without it `StartTraceW` fails with ERROR_ACCESS_DENIED and the feature reports why.
//!
//! One real-time session ("AlwaysOn-Net") is started on first use. A dedicated thread runs
//! `ProcessTrace`, whose callback adds each send/receive to a per-pid map; `take()` drains it.
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};

use parking_lot::Mutex;
use windows_sys::core::GUID;
use windows_sys::Win32::System::Diagnostics::Etw::*;

use super::wide;

const SESSION: &str = "AlwaysOn-Net";
/// Microsoft-Windows-Kernel-Network {7DD42A49-5329-4832-8DFD-43D979153A88}.
const KERNEL_NETWORK: GUID = GUID::from_u128(0x7dd42a49_5329_4832_8dfd_43d979153a88);
/// KERNEL_NETWORK_KEYWORD_IPV4 | KERNEL_NETWORK_KEYWORD_IPV6.
const KEYWORDS: u64 = 0x10 | 0x20;
const ERROR_ALREADY_EXISTS: u32 = 183;
const ERROR_ACCESS_DENIED: u32 = 5;

/// pid → (rx bytes, tx bytes) since the last `take()`.
static COUNTERS: Mutex<Option<HashMap<u32, (u64, u64)>>> = Mutex::new(None);
static RUNNING: AtomicBool = AtomicBool::new(false);
/// `None` = not tried yet; `Some(Err)` = start failed (reason kept for the API).
static STATE: Mutex<Option<Result<(), String>>> = Mutex::new(None);

/// Event ids → direction. TCP v4 send/recv 10/11, TCP v6 26/27, UDP v4 42/43, UDP v6 58/59.
fn direction(id: u16) -> Option<bool> {
    match id {
        11 | 27 | 43 | 59 => Some(true), // receive
        10 | 26 | 42 | 58 => Some(false), // send
        _ => None,
    }
}

unsafe extern "system" fn on_event(rec: *mut EVENT_RECORD) {
    // SAFETY: ETW passes a valid record for the duration of the callback.
    let r = unsafe { &*rec };
    let Some(rx) = direction(r.EventHeader.EventDescriptor.Id) else { return };
    if r.UserDataLength < 8 || r.UserData.is_null() {
        return;
    }
    // Payload starts with `PID: u32, size: u32` for every event above. The header's ProcessId is
    // the context the packet was processed in, not the owner, so it isn't used.
    let p = r.UserData as *const u8;
    // SAFETY: UserDataLength >= 8 was checked; reads are unaligned-safe.
    let (pid, size) = unsafe { (std::ptr::read_unaligned(p as *const u32), std::ptr::read_unaligned(p.add(4) as *const u32)) };
    let mut g = COUNTERS.lock();
    let e = g.get_or_insert_with(HashMap::new).entry(pid).or_default();
    if rx {
        e.0 += u64::from(size);
    } else {
        e.1 += u64::from(size);
    }
}

/// EVENT_TRACE_PROPERTIES followed by room for the session name, as the API requires.
#[repr(C)]
struct Props {
    p: EVENT_TRACE_PROPERTIES,
    name: [u16; 64],
}

fn props() -> Box<Props> {
    // SAFETY: plain-old-data.
    let mut b: Box<Props> = Box::new(unsafe { std::mem::zeroed() });
    b.p.Wnode.BufferSize = std::mem::size_of::<Props>() as u32;
    b.p.Wnode.Flags = WNODE_FLAG_TRACED_GUID;
    b.p.Wnode.ClientContext = 1; // QPC timestamps
    b.p.LogFileMode = EVENT_TRACE_REAL_TIME_MODE;
    b.p.FlushTimer = 1;
    b.p.LoggerNameOffset = std::mem::size_of::<EVENT_TRACE_PROPERTIES>() as u32;
    b
}

fn stop_session(name: &[u16]) {
    let mut p = props();
    // SAFETY: name is NUL-terminated; props buffer is sized as declared.
    unsafe { ControlTraceW(CONTROLTRACE_HANDLE { Value: 0 }, name.as_ptr(), &mut p.p, EVENT_TRACE_CONTROL_STOP) };
}

fn start() -> Result<(), String> {
    let name = wide(SESSION);
    let mut handle = CONTROLTRACE_HANDLE::default();
    let mut p = props();
    // SAFETY: valid out-pointer, NUL-terminated name, props sized as declared.
    let mut rc = unsafe { StartTraceW(&mut handle, name.as_ptr(), &mut p.p) };
    if rc == ERROR_ALREADY_EXISTS {
        // Left over from a previous agent run: its consumer is gone, so restart it.
        stop_session(&name);
        p = props();
        // SAFETY: as above.
        rc = unsafe { StartTraceW(&mut handle, name.as_ptr(), &mut p.p) };
    }
    if rc == ERROR_ACCESS_DENIED {
        return Err("per-app network usage needs the agent to run elevated (alwayson install --elevated)".into());
    }
    if rc != 0 {
        return Err(format!("could not start the ETW session (error {rc})"));
    }
    // SAFETY: handle came from StartTraceW; the GUID outlives the call.
    let rc = unsafe {
        EnableTraceEx2(handle, &KERNEL_NETWORK, EVENT_CONTROL_CODE_ENABLE_PROVIDER, TRACE_LEVEL_INFORMATION as u8, KEYWORDS, 0, 0, std::ptr::null())
    };
    if rc != 0 {
        stop_session(&name);
        return Err(format!("could not enable the kernel network provider (error {rc})"));
    }

    // SAFETY: plain-old-data; the logger name buffer outlives OpenTraceW.
    let mut log: EVENT_TRACE_LOGFILEW = unsafe { std::mem::zeroed() };
    let mut lname = wide(SESSION);
    log.LoggerName = lname.as_mut_ptr();
    log.Anonymous1.ProcessTraceMode = PROCESS_TRACE_MODE_REAL_TIME | PROCESS_TRACE_MODE_EVENT_RECORD;
    log.Anonymous2.EventRecordCallback = Some(on_event);
    // SAFETY: log is fully initialised for a real-time EVENT_RECORD consumer.
    let trace = unsafe { OpenTraceW(&mut log) };
    if trace.Value == u64::MAX {
        stop_session(&name);
        return Err("could not open the ETW session".into());
    }
    RUNNING.store(true, Ordering::SeqCst);
    std::thread::Builder::new()
        .name("etw-net".into())
        .spawn(move || {
            // SAFETY: trace is a valid handle; ProcessTrace blocks until the session stops.
            unsafe {
                ProcessTrace(&trace, 1, std::ptr::null(), std::ptr::null());
                CloseTrace(trace);
            }
            RUNNING.store(false, Ordering::SeqCst);
            *STATE.lock() = Some(Err("the ETW session stopped".into()));
        })
        .map_err(|e| format!("etw thread: {e}"))?;
    Ok(())
}

/// Bytes received / sent per pid since the previous call. Starts the session on first use.
pub fn net_app_take() -> Result<HashMap<u32, (u64, u64)>, String> {
    {
        let mut st = STATE.lock();
        if st.is_none() {
            *st = Some(start());
        }
        if let Some(Err(e)) = st.as_ref() {
            return Err(e.clone());
        }
    }
    if !RUNNING.load(Ordering::SeqCst) {
        return Err("the ETW session isn't running".into());
    }
    Ok(COUNTERS.lock().take().unwrap_or_default())
}

#[cfg(test)]
mod tests {
    #[test]
    fn directions() {
        assert_eq!(super::direction(11), Some(true));
        assert_eq!(super::direction(42), Some(false));
        assert_eq!(super::direction(12), None);
    }
}
