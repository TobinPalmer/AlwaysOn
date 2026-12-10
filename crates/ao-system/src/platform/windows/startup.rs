//! Startup apps on Windows: Run keys, Startup folders, logon-triggered scheduled tasks, with
//! Task Manager's `StartupApproved` enabled state. See `crate::startup`.
use std::collections::HashMap;
use std::time::Duration;

use ao_core::{ApiError, ApiResult};
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use windows_sys::Win32::Foundation::{ERROR_ACCESS_DENIED, ERROR_MORE_DATA};
use windows_sys::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegEnumValueW, RegOpenKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_QUERY_VALUE,
    KEY_SET_VALUE, REG_BINARY, REG_EXPAND_SZ, REG_OPTION_NON_VOLATILE, REG_SZ,
};

use super::wide;
use crate::startup::{approved_blob, approved_enabled, command_exe, filetime_from_ms, make_id, parse_lnk, parse_tasks_json, publisher_name, StartupItem, StartupSrc};

const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const RUN_WOW: &str = r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run";
const APPROVED: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved";

/// exe path (lower-case) → publisher (signer), cached for the agent's lifetime.
static PUBLISHERS: Lazy<Mutex<HashMap<String, Option<String>>>> = Lazy::new(|| Mutex::new(HashMap::new()));

struct Key(HKEY);

impl Drop for Key {
    fn drop(&mut self) {
        unsafe { RegCloseKey(self.0) };
    }
}

fn open(root: HKEY, sub: &str) -> Option<Key> {
    let sub_w = wide(sub);
    let mut h: HKEY = std::ptr::null_mut();
    let rc = unsafe { RegOpenKeyExW(root, sub_w.as_ptr(), 0, KEY_QUERY_VALUE, &mut h) };
    (rc == 0).then_some(Key(h))
}

/// All values of a key: (name, type, data).
fn values(root: HKEY, sub: &str) -> Vec<(String, u32, Vec<u8>)> {
    let Some(k) = open(root, sub) else { return Vec::new() };
    let mut out = Vec::new();
    let mut name = vec![0u16; 16384];
    let mut data = vec![0u8; 8192];
    let mut i = 0u32;
    loop {
        let mut name_len = name.len() as u32;
        let mut data_len = data.len() as u32;
        let mut ty = 0u32;
        let rc = unsafe {
            RegEnumValueW(k.0, i, name.as_mut_ptr(), &mut name_len, std::ptr::null(), &mut ty, data.as_mut_ptr(), &mut data_len)
        };
        if rc == ERROR_MORE_DATA && (data_len as usize) > data.len() && data_len < (1 << 20) {
            data.resize(data_len as usize, 0);
            continue;
        }
        if rc != 0 {
            break; // ERROR_NO_MORE_ITEMS, or a real error
        }
        let n = String::from_utf16_lossy(&name[..name_len as usize]);
        out.push((n, ty, data[..(data_len as usize).min(data.len())].to_vec()));
        i += 1;
    }
    out
}

fn reg_string(data: &[u8]) -> String {
    let u: Vec<u16> = data.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).take_while(|c| *c != 0).collect();
    String::from_utf16_lossy(&u).trim().to_string()
}

fn approved_map(root: HKEY, kind: &str) -> HashMap<String, Vec<u8>> {
    values(root, &format!(r"{APPROVED}\{kind}")).into_iter().filter(|v| v.1 == REG_BINARY).map(|(n, _, d)| (n.to_ascii_lowercase(), d)).collect()
}

fn env(k: &str) -> Option<String> {
    std::env::var(k).ok()
}

fn registry_items(out: &mut Vec<StartupItem>) {
    let sources: [(HKEY, bool, bool, &str, &str, &str); 3] = [
        (HKEY_CURRENT_USER, false, false, RUN, "Run", "hkcu-run"),
        (HKEY_LOCAL_MACHINE, true, false, RUN, "Run", "hklm-run"),
        (HKEY_LOCAL_MACHINE, true, true, RUN_WOW, "Run32", "hklm-run32"),
    ];
    for (root, machine, wow, sub, kind, prefix) in sources {
        let approved = approved_map(root, kind);
        for (name, ty, data) in values(root, sub) {
            if name.is_empty() || (ty != REG_SZ && ty != REG_EXPAND_SZ) {
                continue;
            }
            let command = reg_string(&data);
            if command.is_empty() {
                continue;
            }
            out.push(StartupItem {
                id: make_id(prefix, &name),
                enabled: approved_enabled(approved.get(&name.to_ascii_lowercase()).map(Vec::as_slice)),
                name: name.clone(),
                publisher: None,
                command,
                location: "registry",
                impact: "none",
                delay_ms: None,
                scope: if machine { "machine" } else { "user" },
                src: StartupSrc::Registry { machine, wow, value: name },
            });
        }
    }
}

fn folder_items(out: &mut Vec<StartupItem>) {
    let dirs = [
        (false, env("APPDATA").map(|a| format!(r"{a}\Microsoft\Windows\Start Menu\Programs\Startup")), HKEY_CURRENT_USER, "folder"),
        (true, env("ProgramData").map(|a| format!(r"{a}\Microsoft\Windows\Start Menu\Programs\StartUp")), HKEY_LOCAL_MACHINE, "common-folder"),
    ];
    for (machine, dir, root, prefix) in dirs {
        let Some(dir) = dir else { continue };
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        let approved = approved_map(root, "StartupFolder");
        for e in rd.flatten() {
            let file = e.file_name().to_string_lossy().into_owned();
            if file.eq_ignore_ascii_case("desktop.ini") || e.file_type().map(|t| t.is_dir()).unwrap_or(true) {
                continue;
            }
            let path = e.path();
            let is_lnk = path.extension().is_some_and(|x| x.eq_ignore_ascii_case("lnk"));
            let command = if is_lnk {
                match std::fs::read(&path).ok().as_deref().and_then(parse_lnk) {
                    Some((t, Some(a))) => format!("\"{t}\" {a}"),
                    Some((t, None)) => format!("\"{t}\""),
                    None => path.display().to_string(),
                }
            } else {
                path.display().to_string()
            };
            let name = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| file.clone());
            out.push(StartupItem {
                id: make_id(prefix, &file),
                enabled: approved_enabled(approved.get(&file.to_ascii_lowercase()).map(Vec::as_slice)),
                name,
                publisher: None,
                command,
                location: "folder",
                impact: "none",
                delay_ms: None,
                scope: if machine { "machine" } else { "user" },
                src: StartupSrc::Folder { machine, file },
            });
        }
    }
}

const TASKS_PS: &str = r#"$ErrorActionPreference='SilentlyContinue'
$t = @(Get-ScheduledTask | Where-Object { $_.TaskPath -notlike '\Microsoft\*' -and @($_.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' }).Count -gt 0 } | ForEach-Object {
  $a = @($_.Actions | Where-Object { $_.Execute })[0]
  [pscustomobject]@{ path = $_.TaskPath; name = $_.TaskName; author = $_.Author; state = [string]$_.State; exe = $a.Execute; args = $a.Arguments }
})
ConvertTo-Json -InputObject $t -Compress"#;

async fn task_items() -> Vec<StartupItem> {
    let out = ao_core::cmd::powershell(TASKS_PS, Duration::from_secs(20)).await;
    if !out.ok() {
        tracing::debug!("scheduled tasks: {}", out.stderr.trim());
        return Vec::new();
    }
    parse_tasks_json(&out.stdout)
}

async fn fill_publishers(items: &mut [StartupItem]) {
    let exes: Vec<Option<String>> = items.iter().map(|it| command_exe(&it.command, &env).filter(|p| p.contains(":\\"))).collect();
    let missing: Vec<String> = {
        let cache = PUBLISHERS.lock();
        let mut m: Vec<String> = exes.iter().flatten().filter(|p| !cache.contains_key(&p.to_ascii_lowercase())).cloned().collect();
        m.sort();
        m.dedup();
        m
    };
    if !missing.is_empty() {
        let got = super::exe_meta(&missing).await;
        let mut cache = PUBLISHERS.lock();
        for p in missing {
            let lc = p.to_ascii_lowercase();
            let publ = got.get(&lc).and_then(|m| m.signer.as_deref()).and_then(publisher_name);
            cache.insert(lc, publ);
        }
    }
    let cache = PUBLISHERS.lock();
    for (it, exe) in items.iter_mut().zip(exes) {
        if let Some(Some(p)) = exe.map(|e| cache.get(&e.to_ascii_lowercase()).cloned().flatten()) {
            it.publisher = Some(p);
        }
    }
}

pub async fn startup_list() -> ApiResult<Vec<StartupItem>> {
    let local = tokio::task::spawn_blocking(|| {
        let mut v = Vec::new();
        registry_items(&mut v);
        folder_items(&mut v);
        v
    });
    let (local, tasks) = tokio::join!(local, task_items());
    let mut items = local.map_err(|e| ApiError::internal(format!("startup scan: {e}")))?;
    items.extend(tasks);
    fill_publishers(&mut items).await;
    Ok(items)
}

fn needs_admin(it: &StartupItem) -> ApiError {
    ApiError::bad(format!(
        "{} is set up for all users, so changing it needs the agent to run as administrator. Change it in Task Manager on the PC instead.",
        it.name
    ))
}

fn write_approved(root: HKEY, kind: &str, value: &str, enabled: bool) -> Result<(), u32> {
    let sub = wide(&format!(r"{APPROVED}\{kind}"));
    let name = wide(value);
    let blob = approved_blob(enabled, filetime_from_ms(crate::util::now_ms()));
    let mut h: HKEY = std::ptr::null_mut();
    let rc = unsafe {
        RegCreateKeyExW(root, sub.as_ptr(), 0, std::ptr::null(), REG_OPTION_NON_VOLATILE, KEY_SET_VALUE, std::ptr::null(), &mut h, std::ptr::null_mut())
    };
    if rc != 0 {
        return Err(rc);
    }
    let k = Key(h);
    let rc = unsafe { RegSetValueExW(k.0, name.as_ptr(), 0, REG_BINARY, blob.as_ptr(), blob.len() as u32) };
    if rc != 0 {
        return Err(rc);
    }
    Ok(())
}

fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

pub async fn startup_set(it: &StartupItem, enabled: bool) -> ApiResult<()> {
    let reg = |root: HKEY, kind: &'static str, value: String| -> ApiResult<()> {
        match write_approved(root, kind, &value, enabled) {
            Ok(()) => Ok(()),
            Err(rc) if rc == ERROR_ACCESS_DENIED => Err(needs_admin(it)),
            Err(rc) => Err(ApiError::internal(format!("writing StartupApproved\\{kind}\\{value}: error {rc}"))),
        }
    };
    match &it.src {
        StartupSrc::Registry { machine, wow, value } => {
            reg(if *machine { HKEY_LOCAL_MACHINE } else { HKEY_CURRENT_USER }, if *wow { "Run32" } else { "Run" }, value.clone())
        }
        StartupSrc::Folder { machine, file } => reg(if *machine { HKEY_LOCAL_MACHINE } else { HKEY_CURRENT_USER }, "StartupFolder", file.clone()),
        StartupSrc::Task { path, name } => {
            let verb = if enabled { "Enable-ScheduledTask" } else { "Disable-ScheduledTask" };
            let script = format!("{verb} -TaskPath {} -TaskName {} -ErrorAction Stop | Out-Null", ps_quote(path), ps_quote(name));
            let out = ao_core::cmd::powershell(&script, Duration::from_secs(20)).await;
            if out.ok() {
                return Ok(());
            }
            let err = out.stderr.trim();
            if err.contains("Access is denied") || err.contains("0x80070005") {
                return Err(needs_admin(it));
            }
            Err(ApiError::internal(format!("{verb} {name}: {}", err.lines().next().unwrap_or("failed"))))
        }
        StartupSrc::None => Err(ApiError::bad("this entry can't be changed")),
    }
}
