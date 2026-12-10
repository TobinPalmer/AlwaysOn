//! Live CPU clock and package power from PDH (topic `perf.sensors`), CPU boost policy (powercfg)
//! and the ASUS power-limit / GPU MUX devices.
use std::time::Duration;

use ao_core::ApiError;
use parking_lot::Mutex;
use windows_sys::Win32::System::Performance::*;

use super::{atk, atk_result, wide};

struct Query {
    query: PDH_HQUERY,
    freq: PDH_HCOUNTER,
    perf: PDH_HCOUNTER,
    power: Option<PDH_HCOUNTER>,
    /// Per-logical-processor `Processor Frequency` / `% Processor Performance` (`*` instances).
    core_freq: Option<PDH_HCOUNTER>,
    core_perf: Option<PDH_HCOUNTER>,
    last: Option<std::time::Instant>,
}
// SAFETY: PDH handles are process-global and only used under the mutex below.
unsafe impl Send for Query {}

static QUERY: Mutex<Option<Option<Query>>> = Mutex::new(None);

fn add(query: PDH_HQUERY, path: &str) -> Option<PDH_HCOUNTER> {
    let p = wide(path);
    let mut c: PDH_HCOUNTER = std::ptr::null_mut();
    // SAFETY: valid query handle, NUL-terminated path, valid out-pointer.
    (unsafe { PdhAddEnglishCounterW(query, p.as_ptr(), 0, &mut c) } == 0).then_some(c)
}

fn open() -> Option<Query> {
    let mut query: PDH_HQUERY = std::ptr::null_mut();
    // SAFETY: out-pointer is valid; a null data source means live data.
    if unsafe { PdhOpenQueryW(std::ptr::null(), 0, &mut query) } != 0 {
        return None;
    }
    let (Some(freq), Some(perf)) = (
        add(query, r"\Processor Information(_Total)\Processor Frequency"),
        add(query, r"\Processor Information(_Total)\% Processor Performance"),
    ) else {
        // SAFETY: query was opened above.
        unsafe { PdhCloseQuery(query) };
        return None;
    };
    // RAPL-style package power (Windows 11 on supported CPUs). Optional.
    let power = add(query, r"\Energy Meter(*)\Power");
    let core_freq = add(query, r"\Processor Information(*)\Processor Frequency");
    let core_perf = add(query, r"\Processor Information(*)\% Processor Performance");
    // SAFETY: valid query; rate counters need a first sample.
    unsafe { PdhCollectQueryData(query) };
    Some(Query { query, freq, perf, power, core_freq, core_perf, last: Some(std::time::Instant::now()) })
}

/// Collect a new sample unless one was taken in the last second (the `system` and
/// `perf.sensors` loops share this query; a tiny interval would make the rate counters noisy).
fn collect(q: &mut Query) -> bool {
    if q.last.is_some_and(|t| t.elapsed() < Duration::from_millis(1000)) {
        return true;
    }
    q.last = Some(std::time::Instant::now());
    // SAFETY: valid query.
    unsafe { PdhCollectQueryData(q.query) == 0 }
}

/// `"0,5"` → logical processor 5 (group 0); `_Total` / `0,_Total` → None.
fn core_index(instance: &str) -> Option<usize> {
    let (g, n) = instance.split_once(',')?;
    Some(g.trim().parse::<usize>().ok()? * 64 + n.trim().parse::<usize>().ok()?)
}

/// Effective clock per logical processor (MHz; base frequency × `% Processor Performance`), in
/// logical-processor order. Empty until two samples exist or when the counters are missing.
pub fn cpu_core_mhz() -> Vec<u32> {
    let mut g = QUERY.lock();
    let Some(q) = g.get_or_insert_with(open).as_mut() else { return vec![] };
    let (Some(fc), Some(pc)) = (q.core_freq, q.core_perf) else { return vec![] };
    if !collect(q) {
        return vec![];
    }
    let freq: std::collections::HashMap<usize, f64> = array(fc).into_iter().filter_map(|(n, v)| Some((core_index(&n)?, v))).collect();
    let mut cores: Vec<(usize, u32)> = array(pc)
        .into_iter()
        .filter_map(|(n, p)| {
            let i = core_index(&n)?;
            let f = *freq.get(&i)?;
            (f > 0.0 && p > 0.0).then(|| (i, (f * p / 100.0).round() as u32))
        })
        .collect();
    // Indexed by logical processor; a core whose counters were unreadable this round reads 0.
    let mut out = vec![0u32; cores.iter().map(|c| c.0 + 1).max().unwrap_or(0)];
    for (i, mhz) in cores.drain(..) {
        out[i] = mhz;
    }
    out
}

fn value(c: PDH_HCOUNTER) -> Option<f64> {
    // SAFETY: zeroed is a valid bit pattern for this plain C struct; valid counter handle.
    unsafe {
        let mut v: PDH_FMT_COUNTERVALUE = std::mem::zeroed();
        (PdhGetFormattedCounterValue(c, PDH_FMT_DOUBLE, std::ptr::null_mut(), &mut v) == 0 && v.CStatus == 0)
            .then(|| v.Anonymous.doubleValue)
    }
}

fn array(c: PDH_HCOUNTER) -> Vec<(String, f64)> {
    let mut out = Vec::new();
    // SAFETY: buffer sized from the PDH_MORE_DATA probe; u64 backing keeps items aligned.
    unsafe {
        let (mut size, mut count) = (0u32, 0u32);
        if PdhGetFormattedCounterArrayW(c, PDH_FMT_DOUBLE, &mut size, &mut count, std::ptr::null_mut()) != PDH_MORE_DATA || size == 0 {
            return out;
        }
        let mut buf = vec![0u64; (size as usize).div_ceil(8) + 1];
        let items = buf.as_mut_ptr().cast::<PDH_FMT_COUNTERVALUE_ITEM_W>();
        if PdhGetFormattedCounterArrayW(c, PDH_FMT_DOUBLE, &mut size, &mut count, items) != 0 {
            return out;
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
            out.push((String::from_utf16_lossy(std::slice::from_raw_parts(it.szName, len)), it.FmtValue.Anonymous.doubleValue));
        }
    }
    out
}

/// (effective CPU clock MHz, package power W). Clock = base frequency × "% Processor Performance"
/// (what Task Manager shows as Speed). Power comes from the Energy Meter package instance (mW)
/// when Windows exposes one.
pub fn cpu_sensors() -> (Option<u32>, Option<f64>) {
    let mut g = QUERY.lock();
    let Some(q) = g.get_or_insert_with(open).as_mut() else { return (None, None) };
    if !collect(q) {
        return (None, None);
    }
    let mhz = match (value(q.freq), value(q.perf)) {
        (Some(f), Some(p)) if f > 0.0 && p > 0.0 => Some((f * p / 100.0).round() as u32),
        _ => None,
    };
    let watts = q.power.and_then(|c| {
        array(c)
            .into_iter()
            .find(|(n, _)| n.to_ascii_uppercase().contains("PKG"))
            .map(|(_, mw)| mw / 1000.0)
            .filter(|w| *w > 0.0 && *w < 250.0)
    });
    (mhz, watts)
}

// ───────────────────────────── CPU boost (powercfg) ─────────────────────────────

/// PERFBOOSTMODE AC index of the active plan (hidden setting, so `/qh`).
pub async fn cpu_boost() -> Option<u32> {
    let out = ao_core::cmd::run("powercfg", &["/qh", "SCHEME_CURRENT", "SUB_PROCESSOR", "PERFBOOSTMODE"], Duration::from_secs(10)).await;
    if !out.ok() {
        return None;
    }
    crate::powerinfo::parse_rtc_setting(&out.stdout).0
}

pub async fn set_cpu_boost(v: u32) -> Result<(), ApiError> {
    let val = v.to_string();
    for flag in ["/setacvalueindex", "/setdcvalueindex"] {
        let out = ao_core::cmd::run("powercfg", &[flag, "SCHEME_CURRENT", "SUB_PROCESSOR", "PERFBOOSTMODE", &val], Duration::from_secs(10)).await;
        if !out.ok() {
            return Err(ApiError::internal(format!("powercfg {flag}: {}", out.stderr.trim())));
        }
    }
    let out = ao_core::cmd::run("powercfg", &["/setactive", "SCHEME_CURRENT"], Duration::from_secs(10)).await;
    if !out.ok() {
        return Err(ApiError::internal(format!("powercfg /setactive: {}", out.stderr.trim())));
    }
    Ok(())
}

// ───────────────────────────── ASUS power limits / MUX ─────────────────────────────

/// Is the (write-only) ACPI power-limit device present?
pub fn hw_ppt_supported(device: u32) -> bool {
    atk::device_get(device).is_some_and(|v| v >= 0)
}

pub fn hw_set_ppt(device: u32, watts: u32) -> Result<(), ApiError> {
    atk_result(atk::devs(device, watts), "power limit")
}

pub fn hw_gpu_mux_supported() -> bool {
    atk::device_get(atk::GPU_MUX).is_some_and(|v| v >= 0)
}

/// GPU MUX: 0 = dGPU only (Ultimate), 1 = Optimus. Takes effect after a restart.
pub fn hw_set_gpu_mux(ultimate: bool) -> Result<(), ApiError> {
    atk_result(atk::devs(atk::GPU_MUX, if ultimate { 0 } else { 1 }), "GPU MUX")
}

// ───────────────────────────── stability guard ─────────────────────────────

const CRASH_PS: &str = r#"$s=[DateTimeOffset]::FromUnixTimeMilliseconds(__MS__).LocalDateTime
$e=Get-WinEvent -FilterHashtable @{LogName='System';StartTime=$s;ProviderName='Microsoft-Windows-Kernel-Power';Id=41} -MaxEvents 1 -EA SilentlyContinue
if(-not $e){$e=Get-WinEvent -FilterHashtable @{LogName='System';StartTime=$s;ProviderName='Microsoft-Windows-WHEA-Logger';Level=1,2} -MaxEvents 1 -EA SilentlyContinue}
if($e){[pscustomobject]@{ts=[DateTimeOffset]::new($e.TimeCreated).ToUnixTimeMilliseconds();provider=$e.ProviderName;id=$e.Id}|ConvertTo-Json -Compress}"#;

/// First unexpected shutdown (Kernel-Power 41) or fatal/error WHEA hardware event since `since_ms`:
/// `(ts_ms, reason)`. `None` when there is none (or the log can't be read).
pub async fn crash_event_since(since_ms: i64) -> Option<(i64, String)> {
    #[derive(serde::Deserialize)]
    struct Ev {
        ts: i64,
        provider: String,
        id: u32,
    }
    let script = CRASH_PS.replace("__MS__", &since_ms.max(0).to_string());
    let out = ao_core::cmd::powershell(&script, Duration::from_secs(40)).await;
    let ev: Ev = serde_json::from_str(out.stdout.trim()).ok()?;
    let reason = if ev.provider.contains("Kernel-Power") {
        "Windows shut down unexpectedly (Kernel-Power 41)".to_string()
    } else {
        format!("Hardware error reported (WHEA-Logger {})", ev.id)
    };
    Some((ev.ts, reason))
}
