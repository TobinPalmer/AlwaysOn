//! Startup apps: `GET /startup`, `POST /startup/{id} {enabled}` and the `startup.set_enabled`
//! action.
//!
//! Windows sources: HKCU/HKLM `…\CurrentVersion\Run` (+ the WOW6432Node view), the per-user and
//! all-users Startup folders, and non-Microsoft scheduled tasks with a logon trigger. Enabled
//! state for Run/Startup-folder entries lives where Task Manager keeps it,
//! `…\Explorer\StartupApproved\{Run,Run32,StartupFolder}` (12-byte blobs; see [`approved_enabled`]).
//! Scheduled tasks are enabled/disabled as tasks.
//!
//! `impact` is always `"none"` ("Not measured") and `delay_ms` is `null`: Windows measures the
//! startup impact Task Manager shows in a private diagnostics database with no supported API, and
//! inventing a number would mislead.
#![cfg_attr(not(windows), allow(dead_code))] // the helpers are used by the Windows backend
use ao_core::actions::spec;
use ao_core::{ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::platform;
use crate::util::args;

/// Where a startup entry is registered (needed to change it; never serialized).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
#[allow(dead_code)] // variants are only built on Windows
pub enum StartupSrc {
    #[default]
    None,
    /// `Software\Microsoft\Windows\CurrentVersion\Run` value. `machine` = HKLM, `wow` = the 32-bit view.
    Registry { machine: bool, wow: bool, value: String },
    /// A file in the user's (`machine = false`) or all-users Startup folder.
    Folder { machine: bool, file: String },
    /// A scheduled task (`\Path\`, `Name`).
    Task { path: String, name: String },
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct StartupItem {
    pub id: String,
    pub name: String,
    pub publisher: Option<String>,
    pub command: String,
    /// `registry` | `folder` | `task`
    pub location: &'static str,
    pub enabled: bool,
    /// Always `none` ("not measured"; see the module docs).
    pub impact: &'static str,
    pub delay_ms: Option<u64>,
    /// `user` (current user, changeable without elevation) or `machine` (all users; HKLM /
    /// all-users folder / system task, needs an elevated agent to change).
    pub scope: &'static str,
    #[serde(skip)]
    pub src: StartupSrc,
}

impl StartupItem {
    /// The agent's own entry (turning it off would cut remote access after the next restart).
    pub fn is_self(&self) -> bool {
        let lc = format!("{} {} {}", self.id, self.name, self.command).to_ascii_lowercase();
        if lc.contains("alwayson") {
            return true;
        }
        std::env::current_exe()
            .ok()
            .and_then(|p| p.file_name().map(|f| f.to_string_lossy().to_ascii_lowercase()))
            .is_some_and(|exe| self.command.to_ascii_lowercase().contains(&exe))
    }
}

// ───────────────────────────── pure helpers ─────────────────────────────

/// `StartupApproved` blob → enabled. Task Manager writes byte 0 = `0x02`/`0x06` for enabled and
/// `0x03`/`0x07` for disabled (odd = disabled); a missing / short value means enabled.
pub fn approved_enabled(blob: Option<&[u8]>) -> bool {
    match blob.and_then(|b| b.first()) {
        Some(b) => b & 1 == 0,
        None => true,
    }
}

/// The 12-byte `StartupApproved` value Task Manager writes: `02 00 00 00` + 8 zero bytes when
/// enabling; `03 00 00 00` + the FILETIME it was disabled at when disabling.
#[allow(dead_code)] // used on Windows
pub fn approved_blob(enabled: bool, filetime: u64) -> [u8; 12] {
    let mut b = [0u8; 12];
    if enabled {
        b[0] = 0x02;
    } else {
        b[0] = 0x03;
        b[4..12].copy_from_slice(&filetime.to_le_bytes());
    }
    b
}

/// FILETIME (100 ns ticks since 1601-01-01) for a Unix ms timestamp.
#[allow(dead_code)]
pub fn filetime_from_ms(ms: i64) -> u64 {
    ((ms.max(0) as u64) * 10_000).saturating_add(116_444_736_000_000_000)
}

/// Stable, URL-safe id: `<prefix>-<slug>-<hash>` (hash of the exact key, so similar names never collide).
pub fn make_id(prefix: &str, key: &str) -> String {
    let mut slug = String::new();
    for ch in key.chars() {
        let c = ch.to_ascii_lowercase();
        if c.is_ascii_alphanumeric() {
            slug.push(c);
        } else if !slug.ends_with('-') && !slug.is_empty() {
            slug.push('-');
        }
        if slug.len() >= 32 {
            break;
        }
    }
    let slug = slug.trim_end_matches('-');
    // FNV-1a, 32-bit.
    let mut h: u32 = 0x811c_9dc5;
    for b in key.as_bytes() {
        h ^= *b as u32;
        h = h.wrapping_mul(0x0100_0193);
    }
    if slug.is_empty() {
        format!("{prefix}-{h:08x}")
    } else {
        format!("{prefix}-{slug}-{h:08x}")
    }
}

/// The executable a Run command line starts (`"C:\x y\a.exe" -arg` → `C:\x y\a.exe`,
/// `C:\x y\a.exe /bg` → `C:\x y\a.exe`, `rundll32 x.dll,Entry` → `rundll32`). Environment
/// variables are expanded with `env`.
pub fn command_exe(cmd: &str, env: &dyn Fn(&str) -> Option<String>) -> Option<String> {
    let cmd = expand_env(cmd.trim(), env);
    if cmd.is_empty() {
        return None;
    }
    if let Some(rest) = cmd.strip_prefix('"') {
        let end = rest.find('"').unwrap_or(rest.len());
        let p = rest[..end].trim();
        return (!p.is_empty()).then(|| p.to_string());
    }
    let lc = cmd.to_ascii_lowercase();
    if let Some(i) = lc.find(".exe") {
        let end = i + 4;
        if end == cmd.len() || cmd[end..].starts_with([' ', '\t']) {
            return Some(cmd[..end].to_string());
        }
    }
    cmd.split_whitespace().next().map(str::to_string)
}

/// Expand `%VAR%` references (unknown variables are left as-is).
pub fn expand_env(s: &str, env: &dyn Fn(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('%') {
        out.push_str(&rest[..i]);
        let after = &rest[i + 1..];
        match after.find('%') {
            Some(j) if j > 0 && !after[..j].contains([' ', '\\', '"']) => {
                let name = &after[..j];
                match env(name) {
                    Some(v) => out.push_str(&v),
                    None => {
                        out.push('%');
                        out.push_str(name);
                        out.push('%');
                    }
                }
                rest = &after[j + 1..];
            }
            _ => {
                out.push('%');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// Clean a certificate subject / author into a publisher name (`CN="Glzr, Ltd.", O=x` → `Glzr, Ltd.`).
pub fn publisher_name(s: &str) -> Option<String> {
    let s = s.trim();
    let v = match s.find("CN=") {
        Some(i) => {
            let rest = &s[i + 3..];
            if let Some(q) = rest.strip_prefix('"') {
                q.split('"').next().unwrap_or("")
            } else {
                rest.split(',').next().unwrap_or("")
            }
        }
        None => s,
    };
    let v = v.trim();
    (!v.is_empty()).then(|| v.to_string())
}

/// Minimal `.lnk` (MS-SHLLINK) reader: the target path (LinkInfo local base path, falling back to
/// the relative path) and the arguments. `None` if it isn't a shell link.
pub fn parse_lnk(b: &[u8]) -> Option<(String, Option<String>)> {
    let u16_at = |o: usize| b.get(o..o + 2).map(|x| u16::from_le_bytes([x[0], x[1]]) as usize);
    let u32_at = |o: usize| b.get(o..o + 4).map(|x| u32::from_le_bytes([x[0], x[1], x[2], x[3]]) as usize);
    if u32_at(0)? != 0x4C {
        return None;
    }
    let flags = u32_at(0x14)?;
    let unicode = flags & 0x80 != 0;
    let mut off = 0x4C;
    if flags & 0x01 != 0 {
        off += 2 + u16_at(off)?;
    }
    let mut target: Option<String> = None;
    if flags & 0x02 != 0 {
        let li = off;
        let size = u32_at(li)?;
        let header = u32_at(li + 4)?;
        let li_flags = u32_at(li + 8)?;
        if li_flags & 1 != 0 {
            if header >= 0x24 {
                let uo = u32_at(li + 0x1C)?;
                target = utf16z(b.get(li + uo..)?);
            }
            if target.is_none() {
                let ao = u32_at(li + 0x10)?;
                target = ansiz(b.get(li + ao..)?);
            }
        }
        off = li + size;
    }
    // StringData: NAME, RELATIVE_PATH, WORKING_DIR, ARGUMENTS, ICON_LOCATION (each optional).
    let read_str = |off: &mut usize| -> Option<String> {
        let n = u16_at(*off)?;
        *off += 2;
        let s = if unicode {
            let bytes = b.get(*off..*off + n * 2)?;
            *off += n * 2;
            String::from_utf16_lossy(&bytes.as_chunks::<2>().0.iter().map(|c| u16::from_le_bytes(*c)).collect::<Vec<_>>())
        } else {
            let bytes = b.get(*off..*off + n)?;
            *off += n;
            String::from_utf8_lossy(bytes).into_owned()
        };
        Some(s)
    };
    let mut relative = None;
    let mut arguments = None;
    if flags & 0x04 != 0 {
        read_str(&mut off)?;
    }
    if flags & 0x08 != 0 {
        relative = read_str(&mut off);
    }
    if flags & 0x10 != 0 {
        read_str(&mut off)?;
    }
    if flags & 0x20 != 0 {
        arguments = read_str(&mut off).filter(|a| !a.trim().is_empty());
    }
    let target = target.or(relative).filter(|t| !t.is_empty())?;
    Some((target, arguments))
}

fn utf16z(b: &[u8]) -> Option<String> {
    let u: Vec<u16> = b.as_chunks::<2>().0.iter().map(|c| u16::from_le_bytes(*c)).take_while(|c| *c != 0).collect();
    (!u.is_empty()).then(|| String::from_utf16_lossy(&u))
}

fn ansiz(b: &[u8]) -> Option<String> {
    let end = b.iter().position(|c| *c == 0).unwrap_or(b.len());
    (end > 0).then(|| String::from_utf8_lossy(&b[..end]).into_owned())
}

/// `Get-ScheduledTask` JSON (see the Windows platform code): one object or an array of
/// `{path,name,author,state,exe,args}`.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn parse_tasks_json(json: &str) -> Vec<StartupItem> {
    let v: Value = match serde_json::from_str(json.trim()) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let arr = match v {
        Value::Array(a) => a,
        Value::Object(_) => vec![v],
        _ => return Vec::new(),
    };
    let s = |o: &Value, k: &str| o.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    arr.iter()
        .filter_map(|o| {
            let path = s(o, "path").unwrap_or_else(|| "\\".into());
            let name = s(o, "name")?;
            let exe = s(o, "exe").unwrap_or_default();
            let command = match s(o, "args") {
                Some(a) if exe.contains(' ') && !exe.starts_with('"') => format!("\"{exe}\" {a}"),
                Some(a) => format!("{exe} {a}"),
                None => exe,
            };
            let state = s(o, "state").unwrap_or_default().to_ascii_lowercase();
            // Tasks registered by the current user live in the root folder or a vendor folder;
            // a task authored by SYSTEM/admins may still need elevation – `scope` stays `user`
            // and a failure is reported honestly.
            Some(StartupItem {
                id: make_id("task", &format!("{path}{name}")),
                publisher: s(o, "author").and_then(|a| publisher_name(&a)).filter(|a| !a.starts_with('$')),
                name: name.clone(),
                command,
                location: "task",
                enabled: state != "disabled",
                impact: "none",
                delay_ms: None,
                scope: "user",
                src: StartupSrc::Task { path, name },
            })
        })
        .collect()
}

// ───────────────────────────── handlers ─────────────────────────────

async fn list(_: State<Ctx>) -> ApiResult<Json<Value>> {
    let items = platform::startup_list().await?;
    Ok(Json(json!({ "items": items })))
}

#[derive(Deserialize)]
struct SetBody {
    enabled: Option<Value>,
}

async fn set_post(State(ctx): State<Ctx>, Path(id): Path<String>, Json(b): Json<SetBody>) -> ApiResult<Json<StartupItem>> {
    let enabled = match b.enabled {
        Some(Value::Bool(v)) => v,
        _ => return Err(ApiError::bad("enabled must be true or false")),
    };
    Ok(Json(set_enabled(&ctx, &id, enabled).await?))
}

pub async fn set_enabled(ctx: &Ctx, id: &str, enabled: bool) -> ApiResult<StartupItem> {
    let items = platform::startup_list().await?;
    let mut it = items.into_iter().find(|x| x.id == id).ok_or_else(|| ApiError::NotFound(format!("No startup entry {id}")))?;
    if !enabled && it.is_self() {
        return Err(ApiError::bad("AlwaysOn can't disable its own agent: you'd lose remote access after the next restart"));
    }
    if it.enabled == enabled {
        return Ok(it);
    }
    platform::startup_set(&it, enabled).await?;
    it.enabled = enabled;
    ctx.timeline().info("processes", format!("{} {} at startup", if enabled { "Enabled" } else { "Disabled" }, it.name));
    Ok(it)
}

pub fn router() -> ModRouter {
    axum::Router::new().route("/startup", get(list)).route("/startup/{id}", post(set_post))
}

pub fn start(ctx: &Ctx) {
    ctx.set_cap("startup", cfg!(windows));
    if !cfg!(windows) {
        return;
    }
    ctx.actions().register(
        spec("startup.set_enabled", "Enable or disable a startup app").args(json!({"id": "string", "enabled": "bool"})),
        |ctx, v| async move {
            #[derive(Deserialize)]
            struct A {
                id: String,
                enabled: bool,
            }
            let a: A = args(v)?;
            let it = set_enabled(&ctx, &a.id, a.enabled).await?;
            Ok(serde_json::to_value(it)?)
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(k: &str) -> Option<String> {
        match k.to_ascii_lowercase().as_str() {
            "windir" => Some(r"C:\Windows".into()),
            "localappdata" => Some(r"C:\Users\t\AppData\Local".into()),
            _ => None,
        }
    }

    #[test]
    fn approved_blobs() {
        assert!(approved_enabled(None));
        assert!(approved_enabled(Some(&[])));
        assert!(approved_enabled(Some(&[0x02, 0, 0, 0])));
        assert!(approved_enabled(Some(&[0x06, 0, 0, 0])));
        assert!(!approved_enabled(Some(&[0x03, 0, 0, 0])));
        assert!(!approved_enabled(Some(&[0x07, 0, 0, 0])));
        let on = approved_blob(true, 123);
        assert_eq!(on, [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        let off = approved_blob(false, 0x0102_0304_0506_0708);
        assert_eq!(off, [3, 0, 0, 0, 8, 7, 6, 5, 4, 3, 2, 1]);
        assert!(!approved_enabled(Some(&off)));
        // 1970-01-01 in FILETIME.
        assert_eq!(filetime_from_ms(0), 116_444_736_000_000_000);
        assert_eq!(filetime_from_ms(1), 116_444_736_000_010_000);
    }

    #[test]
    fn ids() {
        let a = make_id("hkcu-run", "Steam");
        assert!(a.starts_with("hkcu-run-steam-"), "{a}");
        assert_eq!(a, make_id("hkcu-run", "Steam"));
        assert_ne!(make_id("hkcu-run", "Steam"), make_id("hkcu-run", "steam"));
        let b = make_id("folder", "Ollama (beta).lnk");
        assert!(b.starts_with("folder-ollama-beta-lnk-"), "{b}");
        assert!(b.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));
        assert!(make_id("x", "日本").starts_with("x-"));
    }

    #[test]
    fn command_exes() {
        assert_eq!(command_exe(r#""C:\Program Files (x86)\Steam\steam.exe" -silent"#, &env).as_deref(), Some(r"C:\Program Files (x86)\Steam\steam.exe"));
        assert_eq!(command_exe(r"%windir%\system32\SecurityHealthSystray.exe", &env).as_deref(), Some(r"C:\Windows\system32\SecurityHealthSystray.exe"));
        assert_eq!(command_exe(r"C:\Program Files\App X\app.exe /background", &env).as_deref(), Some(r"C:\Program Files\App X\app.exe"));
        assert_eq!(command_exe(r#""%LOCALAPPDATA%\Discord\Update.exe" --processStart Discord.exe"#, &env).as_deref(), Some(r"C:\Users\t\AppData\Local\Discord\Update.exe"));
        assert_eq!(command_exe("rundll32.exe x.dll,Entry", &env).as_deref(), Some("rundll32.exe"));
        assert_eq!(command_exe("ms-teams.exe msteams:system-initiated", &env).as_deref(), Some("ms-teams.exe"));
        assert_eq!(command_exe("   ", &env), None);
        assert_eq!(expand_env("%NOPE%\\a 100% %windir%", &env), r"%NOPE%\a 100% C:\Windows");
    }

    #[test]
    fn publishers() {
        assert_eq!(publisher_name(r#"CN="Glzr Software Pte. Ltd.", O=x"#).as_deref(), Some("Glzr Software Pte. Ltd."));
        assert_eq!(publisher_name("CN=Valve Corp., O=Valve Corp., L=Bellevue").as_deref(), Some("Valve Corp."));
        assert_eq!(publisher_name("ASUSTeK Computer Inc.").as_deref(), Some("ASUSTeK Computer Inc."));
        assert_eq!(publisher_name("  "), None);
    }

    /// Build a minimal unicode shell link: LinkInfo with a unicode local base path + arguments.
    fn lnk(target: &str, args: Option<&str>) -> Vec<u8> {
        let mut b = vec![0u8; 0x4C];
        b[0] = 0x4C;
        let mut flags: u32 = 0x02 | 0x80;
        if args.is_some() {
            flags |= 0x20;
        }
        b[0x14..0x18].copy_from_slice(&flags.to_le_bytes());
        let path: Vec<u8> = target.encode_utf16().chain([0]).flat_map(|c| c.to_le_bytes()).collect();
        let header = 0x24u32;
        let ansi_off = header;
        let uni_off = header + 1; // one-byte empty ANSI path
        let size = uni_off + path.len() as u32;
        let mut li = Vec::new();
        for v in [size, header, 1, 0, ansi_off, 0, 0, uni_off, 0] {
            li.extend_from_slice(&v.to_le_bytes());
        }
        li.push(0);
        li.extend_from_slice(&path);
        b.extend_from_slice(&li);
        if let Some(a) = args {
            let u: Vec<u16> = a.encode_utf16().collect();
            b.extend_from_slice(&(u.len() as u16).to_le_bytes());
            b.extend(u.iter().flat_map(|c| c.to_le_bytes()));
        }
        b
    }

    #[test]
    fn lnk_files() {
        let b = lnk(r"C:\Program Files\glzr.io\GlazeWM\glazewm.exe", Some("start --config x"));
        let (t, a) = parse_lnk(&b).unwrap();
        assert_eq!(t, r"C:\Program Files\glzr.io\GlazeWM\glazewm.exe");
        assert_eq!(a.as_deref(), Some("start --config x"));
        let (t, a) = parse_lnk(&lnk(r"C:\x\ollama app.exe", None)).unwrap();
        assert_eq!(t, r"C:\x\ollama app.exe");
        assert_eq!(a, None);
        assert!(parse_lnk(b"not a link").is_none());
        assert!(parse_lnk(&b[..0x50]).is_none());
    }

    #[test]
    fn tasks_json() {
        let one = r#"{"path":"\\","name":"AlwaysOn Agent","author":"tobin","state":"Ready","exe":"C:\\Users\\t\\AppData\\Local\\AlwaysOn\\alwayson-agent.exe","args":"--service"}"#;
        let v = parse_tasks_json(one);
        assert_eq!(v.len(), 1);
        assert_eq!(v[0].command, r"C:\Users\t\AppData\Local\AlwaysOn\alwayson-agent.exe --service");
        assert!(v[0].enabled && v[0].is_self());
        assert_eq!(v[0].location, "task");
        assert_eq!(v[0].src, StartupSrc::Task { path: "\\".into(), name: "AlwaysOn Agent".into() });
        let arr = r#"[{"path":"\\ASUS\\","name":"ArmouryCrate","author":"$(@%SystemRoot%\\x.dll,-1)","state":"Disabled","exe":"C:\\Program Files\\ASUS\\ac.exe","args":"-s"},{"name":null}]"#;
        let v = parse_tasks_json(arr);
        assert_eq!(v.len(), 1);
        assert!(!v[0].enabled);
        assert_eq!(v[0].publisher, None);
        assert_eq!(v[0].command, r#""C:\Program Files\ASUS\ac.exe" -s"#);
        assert!(parse_tasks_json("").is_empty());
    }
}
