//! Installed games for the miner's AppPicker: `GET /apps/installed?kind=game`.
//!
//! Sources: Steam (`libraryfolders.vdf` + `appmanifest_*.acf`, LastPlayed from the manifest and
//! `userdata/*/config/localconfig.vdf`), Epic (`Manifests/*.item`) and the Xbox app
//! (`<drive>:\XboxGames\*\Content\MicrosoftGame.config`). Install roots come from `platform::`.
//! Parsers are pure; the scan runs on a blocking thread and is cached for 10 minutes. Icons are
//! served by `GET /apps/installed/icon?id=`, which only serves files the scan itself found.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use ao_core::{ApiError, ApiResult};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::{json, Value};

use crate::platform;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Game {
    pub id: String,
    pub name: String,
    pub exe: String,
    pub source: &'static str,
    pub icon_url: Option<String>,
    pub last_played_ms: Option<i64>,
}

// ---------- VDF (Valve KeyValues text) ----------

#[derive(Debug, Clone, PartialEq)]
pub enum Vdf {
    Str(String),
    Obj(Vec<(String, Vdf)>),
}

impl Vdf {
    /// Case-insensitive child lookup.
    pub fn get(&self, key: &str) -> Option<&Vdf> {
        match self {
            Vdf::Obj(kv) => kv.iter().find(|(k, _)| k.eq_ignore_ascii_case(key)).map(|(_, v)| v),
            Vdf::Str(_) => None,
        }
    }
    pub fn str(&self) -> Option<&str> {
        match self {
            Vdf::Str(s) => Some(s),
            Vdf::Obj(_) => None,
        }
    }
    pub fn entries(&self) -> &[(String, Vdf)] {
        match self {
            Vdf::Obj(kv) => kv,
            Vdf::Str(_) => &[],
        }
    }
    pub fn path(&self, keys: &[&str]) -> Option<&Vdf> {
        keys.iter().try_fold(self, |v, k| v.get(k))
    }
}

enum Tok {
    Open,
    Close,
    S(String),
}

fn tokenize(s: &str) -> Vec<Tok> {
    let mut out = Vec::new();
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        match c {
            '{' => out.push(Tok::Open),
            '}' => out.push(Tok::Close),
            '"' => {
                let mut v = String::new();
                while let Some(c) = it.next() {
                    match c {
                        '"' => break,
                        '\\' => match it.next() {
                            Some('n') => v.push('\n'),
                            Some('t') => v.push('\t'),
                            Some(o) => v.push(o),
                            None => break,
                        },
                        o => v.push(o),
                    }
                }
                out.push(Tok::S(v));
            }
            '/' if it.peek() == Some(&'/') => {
                for c in it.by_ref() {
                    if c == '\n' {
                        break;
                    }
                }
            }
            c if c.is_whitespace() => {}
            '[' => {
                // Conditional like [$WIN32]: skip.
                for c in it.by_ref() {
                    if c == ']' {
                        break;
                    }
                }
            }
            c => {
                let mut v = String::from(c);
                while let Some(&n) = it.peek() {
                    if n.is_whitespace() || n == '{' || n == '}' || n == '"' {
                        break;
                    }
                    v.push(n);
                    it.next();
                }
                out.push(Tok::S(v));
            }
        }
    }
    out
}

/// Parse a KeyValues document into a root object. Malformed tails are ignored.
pub fn parse_vdf(s: &str) -> Vdf {
    fn obj(toks: &[Tok], i: &mut usize, depth: usize) -> Vec<(String, Vdf)> {
        let mut kv = Vec::new();
        while *i < toks.len() {
            match &toks[*i] {
                Tok::Close => {
                    *i += 1;
                    break;
                }
                Tok::Open => *i += 1, // stray brace
                Tok::S(k) => {
                    *i += 1;
                    match toks.get(*i) {
                        Some(Tok::S(v)) => {
                            kv.push((k.clone(), Vdf::Str(v.clone())));
                            *i += 1;
                        }
                        Some(Tok::Open) if depth < 64 => {
                            *i += 1;
                            kv.push((k.clone(), Vdf::Obj(obj(toks, i, depth + 1))));
                        }
                        _ => break,
                    }
                }
            }
        }
        kv
    }
    let toks = tokenize(s.trim_start_matches('\u{feff}'));
    let mut i = 0;
    Vdf::Obj(obj(&toks, &mut i, 0))
}

// ---------- Steam ----------

/// Library folders listed in `steamapps/libraryfolders.vdf` (new and old formats).
pub fn steam_library_paths(vdf: &Vdf) -> Vec<PathBuf> {
    let Some(root) = vdf.get("libraryfolders") else { return Vec::new() };
    root.entries()
        .iter()
        .filter(|(k, _)| k.chars().all(|c| c.is_ascii_digit()))
        .filter_map(|(_, v)| match v {
            Vdf::Str(p) => Some(PathBuf::from(p)),
            Vdf::Obj(_) => v.get("path").and_then(Vdf::str).map(PathBuf::from),
        })
        .collect()
}

#[derive(Debug, Clone, PartialEq)]
pub struct SteamApp {
    pub appid: String,
    pub name: String,
    pub installdir: String,
    pub last_played_ms: Option<i64>,
}

/// `appmanifest_<id>.acf` → app, skipping tools (Proton, runtimes, redistributables).
pub fn parse_appmanifest(s: &str) -> Option<SteamApp> {
    let v = parse_vdf(s);
    let st = v.get("AppState")?;
    let appid = st.get("appid")?.str()?.trim().to_string();
    let name = st.get("name").and_then(Vdf::str).unwrap_or_default().trim().to_string();
    let installdir = st.get("installdir")?.str()?.trim().to_string();
    if appid.is_empty() || installdir.is_empty() || is_steam_tool(&appid, &name) {
        return None;
    }
    let last_played_ms = st.get("LastPlayed").and_then(Vdf::str).and_then(secs_to_ms);
    Some(SteamApp { name: if name.is_empty() { installdir.clone() } else { name }, appid, installdir, last_played_ms })
}

fn is_steam_tool(appid: &str, name: &str) -> bool {
    const TOOLS: [&str; 4] = ["Proton", "Steam Linux Runtime", "Steamworks", "SteamVR"];
    appid == "228980" || TOOLS.iter().any(|t| name.starts_with(t))
}

fn secs_to_ms(s: &str) -> Option<i64> {
    s.trim().parse::<i64>().ok().filter(|t| *t > 0).map(|t| t * 1000)
}

/// `localconfig.vdf` → appid → LastPlayed (ms).
pub fn steam_last_played(vdf: &Vdf) -> HashMap<String, i64> {
    let Some(apps) = vdf.path(&["UserLocalConfigStore", "Software", "Valve", "Steam", "apps"]) else { return HashMap::new() };
    apps.entries()
        .iter()
        .filter_map(|(id, v)| Some((id.clone(), secs_to_ms(v.get("LastPlayed")?.str()?)?)))
        .collect()
}

/// Best icon in Steam's library cache for `appid` (old flat and new per-app layouts).
fn steam_icon(root: &Path, appid: &str) -> Option<PathBuf> {
    let cache = root.join("appcache").join("librarycache");
    let per_app = cache.join(appid);
    let flat = cache.join(format!("{appid}_icon.jpg"));
    if flat.is_file() {
        return Some(flat);
    }
    if let Ok(rd) = std::fs::read_dir(&per_app) {
        for e in rd.flatten() {
            let p = e.path();
            let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or_default();
            if p.extension().is_some_and(|x| x == "jpg") && stem.len() == 40 && stem.chars().all(|c| c.is_ascii_hexdigit()) {
                return Some(p);
            }
        }
    }
    [
        per_app.join("library_600x900.jpg"),
        cache.join(format!("{appid}_library_600x900.jpg")),
        per_app.join("header.jpg"),
        cache.join(format!("{appid}_header.jpg")),
    ]
    .into_iter()
    .find(|p| p.is_file())
}

// ---------- exe heuristic ----------

const SKIP_EXE: [&str; 16] = [
    "unins", "crash", "redist", "setup", "dxsetup", "vcredist", "vc_redist", "install", "update", "report", "easyanticheat", "battleye",
    "cefprocess", "helper", "dotnet", "directx",
];
const SKIP_DIR: [&str; 8] = ["_commonredist", "redist", "redistributables", "easyanticheat", "battleye", "directx", "vcredist", "__installer"];

/// Is `name` a plausible game executable (pure; `.exe` or a Linux native binary name)?
pub fn exe_candidate(name: &str) -> bool {
    let l = name.to_ascii_lowercase();
    (l.ends_with(".exe") || l.ends_with(".x86_64") || l.ends_with(".x86")) && !SKIP_EXE.iter().any(|s| l.contains(s))
}

/// Pick the main executable: the largest candidate within 4 directory levels.
pub fn pick_exe(files: &[(String, u64)]) -> Option<String> {
    files.iter().filter(|(n, _)| exe_candidate(n)).max_by_key(|(_, size)| *size).map(|(n, _)| n.clone())
}

fn scan_exes(dir: &Path) -> Vec<(String, u64)> {
    let mut out = Vec::new();
    let mut stack = vec![(dir.to_path_buf(), 0usize)];
    let mut seen = 0usize;
    while let Some((d, depth)) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            seen += 1;
            if seen > 5000 {
                return out;
            }
            let Ok(ft) = e.file_type() else { continue };
            let name = e.file_name().to_string_lossy().to_string();
            if ft.is_dir() {
                if depth < 3 && !SKIP_DIR.contains(&name.to_ascii_lowercase().as_str()) {
                    stack.push((e.path(), depth + 1));
                }
            } else if ft.is_file() && exe_candidate(&name) {
                out.push((name, e.metadata().map(|m| m.len()).unwrap_or(0)));
            }
        }
    }
    out
}

// ---------- Epic ----------

#[derive(Debug, Clone, PartialEq)]
pub struct EpicApp {
    pub name: String,
    pub exe: String,
}

/// Epic Games Launcher `*.item` manifest → game (complete installs in the "games" category).
pub fn parse_epic_item(s: &str) -> Option<EpicApp> {
    let v: Value = serde_json::from_str(s.trim_start_matches('\u{feff}')).ok()?;
    let cats = v.get("AppCategories").and_then(Value::as_array);
    if !cats.is_some_and(|c| c.iter().any(|x| x.as_str() == Some("games"))) || v.get("bIsIncompleteInstall").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    let launch = v.get("LaunchExecutable")?.as_str()?;
    let exe = file_name(launch)?;
    let name = v.get("DisplayName").and_then(Value::as_str).filter(|s| !s.trim().is_empty()).unwrap_or(&exe).trim().to_string();
    Some(EpicApp { name, exe })
}

fn file_name(p: &str) -> Option<String> {
    p.rsplit(['/', '\\']).next().map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

// ---------- Xbox app (MicrosoftGame.config) ----------

#[derive(Debug, Clone, PartialEq)]
pub struct XboxApp {
    pub name: Option<String>,
    pub exe: String,
    pub logo: Option<String>,
}

fn xml_attr(s: &str, attr: &str) -> Option<String> {
    let pat = format!("{attr}=\"");
    let mut from = 0;
    while let Some(i) = s[from..].find(&pat) {
        let at = from + i;
        // Attribute names must start at a word boundary (so `Name=` doesn't match `DisplayName=`).
        if at == 0 || s.as_bytes()[at - 1].is_ascii_whitespace() {
            let rest = &s[at + pat.len()..];
            return rest.find('"').map(|j| rest[..j].to_string());
        }
        from = at + pat.len();
    }
    None
}

/// `MicrosoftGame.config` → first executable, display name and square logo (relative path).
pub fn parse_xbox_config(s: &str) -> Option<XboxApp> {
    let exe_tag = s.find("<Executable ").map(|i| &s[i..])?;
    let exe_tag = &exe_tag[..exe_tag.find('>').unwrap_or(exe_tag.len())];
    let exe = file_name(&xml_attr(exe_tag, "Name")?)?;
    let visuals = s.find("<ShellVisuals").map(|i| &s[i..]).unwrap_or("");
    let visuals = &visuals[..visuals.find('>').unwrap_or(visuals.len())];
    let name = xml_attr(visuals, "DefaultDisplayName").filter(|n| !n.is_empty() && !n.starts_with("ms-resource:"));
    let logo = xml_attr(visuals, "Square150x150Logo").or_else(|| xml_attr(visuals, "StoreLogo")).filter(|l| !l.is_empty());
    Some(XboxApp { name, exe, logo })
}

// ---------- scan + cache ----------

fn pct(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

fn make(source: &'static str, name: String, exe: String, icon: Option<PathBuf>, last: Option<i64>, icons: &mut HashMap<String, PathBuf>) -> Game {
    let id = format!("{source}:{}", exe.to_lowercase());
    let icon_url = icon.map(|p| {
        icons.insert(id.clone(), p);
        format!("/api/v1/apps/installed/icon?id={}", pct(&id))
    });
    Game { id, name, exe, source, icon_url, last_played_ms: last }
}

fn dedupe_dirs(dirs: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut seen = Vec::new();
    let mut out = Vec::new();
    for d in dirs {
        let Ok(c) = std::fs::canonicalize(&d) else { continue };
        if !seen.contains(&c) {
            seen.push(c);
            out.push(d);
        }
    }
    out
}

fn scan_steam(games: &mut Vec<Game>, icons: &mut HashMap<String, PathBuf>) {
    for root in dedupe_dirs(platform::steam_roots()) {
        let mut last: HashMap<String, i64> = HashMap::new();
        if let Ok(rd) = std::fs::read_dir(root.join("userdata")) {
            for e in rd.flatten() {
                if let Ok(s) = std::fs::read_to_string(e.path().join("config").join("localconfig.vdf")) {
                    for (k, v) in steam_last_played(&parse_vdf(&s)) {
                        let cur = last.entry(k).or_insert(v);
                        *cur = (*cur).max(v);
                    }
                }
            }
        }
        let mut libs = vec![root.clone()];
        if let Ok(s) = std::fs::read_to_string(root.join("steamapps").join("libraryfolders.vdf")) {
            libs.extend(steam_library_paths(&parse_vdf(&s)));
        }
        for lib in dedupe_dirs(libs) {
            let apps = lib.join("steamapps");
            let Ok(rd) = std::fs::read_dir(&apps) else { continue };
            for e in rd.flatten() {
                let fname = e.file_name().to_string_lossy().to_string();
                if !(fname.starts_with("appmanifest_") && fname.ends_with(".acf")) {
                    continue;
                }
                let Some(app) = std::fs::read_to_string(e.path()).ok().and_then(|s| parse_appmanifest(&s)) else { continue };
                let Some(exe) = pick_exe(&scan_exes(&apps.join("common").join(&app.installdir))) else { continue };
                let lp = match (app.last_played_ms, last.get(&app.appid).copied()) {
                    (Some(a), Some(b)) => Some(a.max(b)),
                    (a, b) => a.or(b),
                };
                games.push(make("steam", app.name, exe, steam_icon(&root, &app.appid), lp, icons));
            }
        }
    }
}

fn scan_epic(games: &mut Vec<Game>, icons: &mut HashMap<String, PathBuf>) {
    for dir in platform::epic_manifest_dirs() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            if e.path().extension().is_some_and(|x| x == "item") {
                if let Some(app) = std::fs::read_to_string(e.path()).ok().and_then(|s| parse_epic_item(&s)) {
                    games.push(make("epic", app.name, app.exe, None, None, icons));
                }
            }
        }
    }
}

fn scan_xbox(games: &mut Vec<Game>, icons: &mut HashMap<String, PathBuf>) {
    for dir in platform::xbox_game_dirs() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            let content = e.path().join("Content");
            let Some(app) = std::fs::read_to_string(content.join("MicrosoftGame.config")).ok().and_then(|s| parse_xbox_config(&s)) else { continue };
            let name = app.name.unwrap_or_else(|| e.file_name().to_string_lossy().to_string());
            let icon = app.logo.map(|l| content.join(l.replace('\\', "/"))).filter(|p| p.is_file());
            games.push(make("xbox", name, app.exe, icon, None, icons));
        }
    }
}

/// Merge duplicates (same source + exe) and sort: most recently played first, then by name.
pub fn finish(mut games: Vec<Game>) -> Vec<Game> {
    let mut by_id: BTreeMap<String, Game> = BTreeMap::new();
    for g in games.drain(..) {
        match by_id.get_mut(&g.id) {
            Some(cur) => {
                cur.last_played_ms = cur.last_played_ms.max(g.last_played_ms);
                if cur.icon_url.is_none() {
                    cur.icon_url = g.icon_url;
                }
            }
            None => {
                by_id.insert(g.id.clone(), g);
            }
        }
    }
    let mut out: Vec<Game> = by_id.into_values().collect();
    out.sort_by(|a, b| b.last_played_ms.cmp(&a.last_played_ms).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    out
}

fn scan() -> (Vec<Game>, HashMap<String, PathBuf>) {
    let mut games = Vec::new();
    let mut icons = HashMap::new();
    scan_steam(&mut games, &mut icons);
    scan_epic(&mut games, &mut icons);
    scan_xbox(&mut games, &mut icons);
    (finish(games), icons)
}

struct Cache {
    at_ms: i64,
    games: Vec<Game>,
    icons: HashMap<String, PathBuf>,
}

static CACHE: Mutex<Option<Cache>> = Mutex::new(None);
const TTL_MS: i64 = 10 * 60_000;

async fn cached() -> ApiResult<Vec<Game>> {
    let now = ao_core::now_ms();
    if let Some(c) = CACHE.lock().as_ref().filter(|c| now - c.at_ms < TTL_MS) {
        return Ok(c.games.clone());
    }
    let (games, icons) = tokio::task::spawn_blocking(scan).await.map_err(ApiError::internal)?;
    *CACHE.lock() = Some(Cache { at_ms: now, games: games.clone(), icons });
    Ok(games)
}

pub async fn installed(kind: Option<&str>) -> ApiResult<Value> {
    match kind {
        None | Some("game") | Some("games") => Ok(json!({ "apps": cached().await? })),
        Some(k) => Err(ApiError::bad(format!("kind '{k}' isn't supported (only kind=game)"))),
    }
}

pub async fn icon(id: &str) -> Result<Response, ApiError> {
    let path = CACHE.lock().as_ref().and_then(|c| c.icons.get(id).cloned());
    let Some(path) = path else { return Err(ApiError::NotFound(format!("icon '{id}'"))) };
    let ct = match path.extension().and_then(|x| x.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("ico") => "image/x-icon",
        _ => return Err(ApiError::NotFound(format!("icon '{id}'"))),
    };
    let bytes = tokio::fs::read(&path).await.map_err(|_| ApiError::NotFound(format!("icon '{id}'")))?;
    Ok(([(header::CONTENT_TYPE, ct), (header::CACHE_CONTROL, "private, max-age=86400")], bytes).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIBRARYFOLDERS: &str = r#"
"libraryfolders"
{
	"0"
	{
		"path"		"C:\\Program Files (x86)\\Steam"
		"label"		""
		"apps"
		{
			"228980"		"171012342"
		}
	}
	"1"
	{
		"path"		"D:\\SteamLibrary"
		"apps" { "1245620" "50000000000" }
	}
}
"#;

    const OLD_LIBRARYFOLDERS: &str = "\"LibraryFolders\"\n{\n\t\"TimeNextStatsReport\"\t\"1600000000\"\n\t\"ContentStatsID\"\t\"-123\"\n\t\"1\"\t\"E:\\\\Games\\\\Steam\"\n}\n";

    const MANIFEST: &str = r#"
"AppState"
{
	"appid"		"1245620"
	"Universe"		"1"
	"name"		"ELDEN RING"
	"StateFlags"		"4"
	"installdir"		"ELDEN RING"
	"LastUpdated"		"1700000000"
	"LastPlayed"		"1733700000"
	"UserConfig" { "language" "english" }
}
"#;

    #[test]
    fn steam_library_and_manifest() {
        let libs = steam_library_paths(&parse_vdf(LIBRARYFOLDERS));
        assert_eq!(libs, vec![PathBuf::from("C:\\Program Files (x86)\\Steam"), PathBuf::from("D:\\SteamLibrary")]);
        assert_eq!(steam_library_paths(&parse_vdf(OLD_LIBRARYFOLDERS)), vec![PathBuf::from("E:\\Games\\Steam")]);
        let app = parse_appmanifest(MANIFEST).unwrap();
        assert_eq!(app, SteamApp { appid: "1245620".into(), name: "ELDEN RING".into(), installdir: "ELDEN RING".into(), last_played_ms: Some(1_733_700_000_000) });
        let proton = MANIFEST.replace("\"name\"\t\t\"ELDEN RING\"", "\"name\"\t\t\"Proton 9.0\"");
        assert!(parse_appmanifest(&proton).is_none());
        assert!(parse_appmanifest(&MANIFEST.replace("1245620", "228980")).is_none());
        assert!(parse_appmanifest("garbage {").is_none());
    }

    #[test]
    fn vdf_edge_cases() {
        let v = parse_vdf("// comment\n\"a\" { \"b\" \"x \\\"q\\\" \\\\ y\" bare value [$WIN32] \"c\" { } }");
        assert_eq!(v.path(&["a", "b"]).and_then(Vdf::str), Some("x \"q\" \\ y"));
        assert_eq!(v.path(&["A", "bare"]).and_then(Vdf::str), Some("value"));
        assert_eq!(v.path(&["a", "c"]), Some(&Vdf::Obj(vec![])));
        // Truncated input doesn't panic.
        let _ = parse_vdf("\"a\" { \"b\" { \"c\"");
    }

    #[test]
    fn localconfig_last_played() {
        let s = r#""UserLocalConfigStore" { "Software" { "Valve" { "Steam" { "apps" {
            "1245620" { "LastPlayed" "1733800000" "Playtime" "100" }
            "570" { "Playtime" "5" }
        } } } } }"#;
        let m = steam_last_played(&parse_vdf(s));
        assert_eq!(m.get("1245620"), Some(&1_733_800_000_000));
        assert!(!m.contains_key("570"));
    }

    #[test]
    fn exe_heuristic() {
        let files = vec![
            ("start_protected_game.exe".to_string(), 3_000_000),
            ("eldenring.exe".to_string(), 80_000_000),
            ("UnityCrashHandler64.exe".to_string(), 90_000_000),
            ("unins000.exe".to_string(), 95_000_000),
            ("EasyAntiCheat_EOS_Setup.exe".to_string(), 99_000_000),
            ("data0.bdt".to_string(), 999_000_000),
        ];
        assert_eq!(pick_exe(&files).as_deref(), Some("eldenring.exe"));
        assert_eq!(pick_exe(&[("game.x86_64".into(), 10)]).as_deref(), Some("game.x86_64"));
        assert!(pick_exe(&[("readme.txt".into(), 10)]).is_none());
    }

    #[test]
    fn epic_item() {
        let s = r#"{"FormatVersion":0,"bIsIncompleteInstall":false,"DisplayName":"Fortnite","InstallLocation":"C:\\Program Files\\Epic Games\\Fortnite",
            "LaunchExecutable":"FortniteGame/Binaries/Win64/FortniteLauncher.exe","AppCategories":["public","games","applications"]}"#;
        assert_eq!(parse_epic_item(s), Some(EpicApp { name: "Fortnite".into(), exe: "FortniteLauncher.exe".into() }));
        assert!(parse_epic_item(&s.replace("\"games\",", "")).is_none());
        assert!(parse_epic_item(&s.replace("\"bIsIncompleteInstall\":false", "\"bIsIncompleteInstall\":true")).is_none());
        assert!(parse_epic_item("{").is_none());
    }

    #[test]
    fn xbox_config() {
        let s = r#"<?xml version="1.0" encoding="utf-8"?>
<Game configVersion="1">
  <Identity Name="Microsoft.SunriseBaseGame" Publisher="CN=Microsoft" Version="1.0.0.0" />
  <ExecutableList>
    <Executable Name="ForzaHorizon5.exe" TargetDeviceFamily="PC" Id="Game" />
  </ExecutableList>
  <ShellVisuals DefaultDisplayName="Forza Horizon 5" PublisherDisplayName="Microsoft" Square150x150Logo="Assets\Logo150.png" StoreLogo="StoreLogo.png" />
</Game>"#;
        let x = parse_xbox_config(s).unwrap();
        assert_eq!(x, XboxApp { name: Some("Forza Horizon 5".into()), exe: "ForzaHorizon5.exe".into(), logo: Some("Assets\\Logo150.png".into()) });
        let r = parse_xbox_config(&s.replace("Forza Horizon 5\"", "ms-resource:Title\"")).unwrap();
        assert_eq!(r.name, None);
        assert!(parse_xbox_config("<Game/>").is_none());
    }

    #[test]
    fn merge_sort_and_ids() {
        let mut icons = HashMap::new();
        let a = make("steam", "B Game".into(), "B.exe".into(), None, Some(5), &mut icons);
        let b = make("steam", "B Game".into(), "b.exe".into(), Some(PathBuf::from("/x/icon.jpg")), Some(9), &mut icons);
        let c = make("epic", "A Game".into(), "a.exe".into(), None, None, &mut icons);
        let d = make("xbox", "C Game".into(), "c.exe".into(), None, Some(7), &mut icons);
        let out = finish(vec![a, b, c, d]);
        assert_eq!(out.iter().map(|g| g.id.as_str()).collect::<Vec<_>>(), vec!["steam:b.exe", "xbox:c.exe", "epic:a.exe"]);
        assert_eq!(out[0].last_played_ms, Some(9));
        assert_eq!(out[0].icon_url.as_deref(), Some("/api/v1/apps/installed/icon?id=steam%3Ab.exe"));
        assert_eq!(icons.get("steam:b.exe"), Some(&PathBuf::from("/x/icon.jpg")));
    }
}
