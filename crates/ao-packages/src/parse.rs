//! Output parsers for every package manager. Pure functions, unit tested with realistic samples.
use once_cell_regex::re;
use serde::Serialize;
use unicode_width::UnicodeWidthChar;

/// One available update.
#[derive(Debug, Clone, Serialize, PartialEq, Default)]
pub struct Update {
    pub id: String,
    pub name: String,
    pub current: String,
    pub latest: String,
    /// winget source (`winget`, `msstore`), apt suite, crates.io…
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    /// winget: package needs explicit targeting (pinned / excluded from `--all`).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub explicit: bool,
    /// winget truncated the id with `…` – it can't be targeted individually.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
    /// Extra info (Windows Update KB / size, rustup toolchain…).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// Release notes / KB article.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes_url: Option<String>,
    /// Installing needs a restart (Windows Update `RebootRequired`).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub reboot: bool,
    /// Installing interrupts the GPU (display driver) — mining pauses meanwhile.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub stops_miner: bool,
    /// BIOS / UEFI / firmware — never part of a bulk update.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub firmware: bool,
    /// Vendor-flagged security fix (MSRC severity / security category).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub security: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    /// Why this one is risky, in plain words.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub risk: Option<String>,
    /// A previous version can be restored (drivers: `POST /packages/rollback`).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub rollback: bool,
}

/// Leading major version number (`"10.0.404"` → 10, `"v2.1"` → 2).
fn major(v: &str) -> Option<u64> {
    let v = v.trim().trim_start_matches(['v', 'V']);
    let d: String = v.chars().take_while(|c| c.is_ascii_digit()).collect();
    d.parse().ok()
}

/// Fill the plain-words `risk` note for one update of manager `mgr` (pure; deterministic).
pub fn annotate(mgr: &str, u: &mut Update) {
    if u.risk.is_some() {
        return;
    }
    let semver = !matches!(mgr, "winupdate" | "rustup");
    u.risk = if u.firmware {
        Some("Firmware update: a failed flash can stop the PC from starting. Install it by hand with the vendor tool.".into())
    } else if u.truncated {
        Some("winget shortened this package id, so it can only be updated with Update All.".into())
    } else if u.explicit {
        Some("Pinned in winget: it is held back from Update All on purpose.".into())
    } else if u.stops_miner {
        Some("Display driver: the screen flickers and mining pauses while it installs.".into())
    } else if semver && matches!((major(&u.current), major(&u.latest)), (Some(a), Some(b)) if b > a) {
        Some(match mgr {
            "node" | "npm" => format!("Major version {} → {}: global npm packages may need reinstalling.", u.current, u.latest),
            _ => format!("Major version {} → {}: may change behaviour or settings.", u.current, u.latest),
        })
    } else {
        None
    };
}

/// A search hit.
#[derive(Debug, Clone, Serialize, PartialEq, Default)]
pub struct SearchHit {
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

mod once_cell_regex {
    macro_rules! re {
        ($s:expr) => {{
            static R: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
            R.get_or_init(|| regex::Regex::new($s).unwrap())
        }};
    }
    pub(crate) use re;
}

/// Normalise console output: strip ANSI escapes, resolve `\r` overwrites (spinners / progress bars)
/// by keeping the last non-blank segment of each physical line.
pub fn clean_lines(out: &str) -> Vec<String> {
    let ansi = re!(r"\x1B\[[0-?]*[ -/]*[@-~]");
    let out = ansi.replace_all(out, "");
    out.split('\n')
        .map(|l| {
            let seg = l.split('\r').rfind(|s| !s.trim().is_empty()).unwrap_or("");
            seg.trim_end().to_string()
        })
        .collect()
}

fn is_progress_noise(l: &str) -> bool {
    let t = l.trim();
    t.is_empty()
        || t.chars().all(|c| matches!(c, '-' | '\\' | '|' | '/' | ' '))
        || t.contains('█')
        || t.contains('▒')
}

/// Generic winget table parser. Returns tables (each a list of rows of cells). Column boundaries
/// come from the header line above the `-----` rule; cells are sliced by *display width* so wide
/// characters (CJK, emoji) in names don't shift columns.
pub fn winget_tables(out: &str) -> Vec<Vec<Vec<String>>> {
    let lines = clean_lines(out);
    let rule = re!(r"^-{5,}\s*$");
    let summary = re!(r"^\d+\s+[a-z(]");
    let mut tables = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        if rule.is_match(&lines[i]) && i > 0 {
            // header = closest non-noise line above
            let header = lines[..i].iter().rev().find(|l| !is_progress_noise(l)).cloned().unwrap_or_default();
            let starts = column_starts(&header);
            let mut rows = Vec::new();
            i += 1;
            while i < lines.len() {
                let l = &lines[i];
                if l.trim().is_empty() || summary.is_match(l.trim_start()) || rule.is_match(l) {
                    break;
                }
                if let Some(cells) = split_row(l, &starts) {
                    rows.push(cells);
                } else {
                    break;
                }
                i += 1;
            }
            tables.push(rows);
            continue;
        }
        i += 1;
    }
    tables
}

fn column_starts(header: &str) -> Vec<usize> {
    let mut starts = Vec::new();
    let mut col = 0usize;
    let mut prev_space = true;
    for ch in header.chars() {
        let is_space = ch == ' ';
        if !is_space && prev_space {
            starts.push(col);
        }
        prev_space = is_space;
        col += ch.width().unwrap_or(0);
    }
    starts
}

/// Slice a row by display columns, falling back to right-to-left token parsing when the
/// columns don't line up (localised / oddly padded output).
fn split_row(line: &str, starts: &[usize]) -> Option<Vec<String>> {
    if starts.len() < 2 {
        return None;
    }
    let mut cells = vec![String::new(); starts.len()];
    let mut col = 0usize;
    for ch in line.chars() {
        let idx = starts.iter().rposition(|s| *s <= col).unwrap_or(0);
        cells[idx].push(ch);
        col += ch.width().unwrap_or(0);
    }
    let cells: Vec<String> = cells.into_iter().map(|c| c.trim().to_string()).collect();
    let id_ok = !cells[1].is_empty() && !cells[1].contains(' ');
    let last_ok = !cells.last().unwrap().contains(' ') || starts.len() < 4;
    if id_ok && last_ok && !cells[0].is_empty() {
        return Some(cells);
    }
    // fallback: tokens from the right
    let mut toks: Vec<&str> = line.split_whitespace().collect();
    let n = starts.len();
    if toks.len() < n {
        return None;
    }
    let mut out = vec![String::new(); n];
    for k in (1..n).rev() {
        let mut t = toks.pop()?.to_string();
        // versions like "< 1.2.3" / "> 2.0"
        if k == 2 && matches!(toks.last(), Some(&"<") | Some(&">")) && toks.len() > 2 {
            t = format!("{} {t}", toks.pop()?);
        }
        out[k] = t;
    }
    out[0] = toks.join(" ");
    if out[0].is_empty() {
        return None;
    }
    Some(out)
}

/// `winget upgrade` → updates. The first table is regular upgrades; later tables (packages that
/// "require explicit targeting", e.g. pinned) are marked `explicit`.
pub fn parse_winget_upgrade(out: &str) -> Vec<Update> {
    let mut v: Vec<Update> = Vec::new();
    for (t, rows) in winget_tables(out).into_iter().enumerate() {
        for c in rows {
            if c.len() < 4 {
                continue;
            }
            let (available, source) = if c.len() >= 5 { (c[3].clone(), Some(c[c.len() - 1].clone())) } else { (c[3].clone(), None) };
            let id = c[1].clone();
            if v.iter().any(|u| u.id == id && u.source == source) {
                continue;
            }
            v.push(Update {
                truncated: id.ends_with('…') || id.ends_with("..."),
                id,
                name: c[0].trim_end_matches('…').trim().to_string(),
                current: c[2].clone(),
                latest: available,
                source,
                explicit: t > 0,
                ..Default::default()
            });
        }
    }
    v
}

/// `winget search` → hits (columns: Name Id Version [Match] Source).
pub fn parse_winget_search(out: &str) -> Vec<SearchHit> {
    winget_tables(out)
        .into_iter()
        .next()
        .unwrap_or_default()
        .into_iter()
        .filter(|c| c.len() >= 3)
        .map(|c| SearchHit {
            id: c[1].clone(),
            name: c[0].clone(),
            version: c[2].clone(),
            source: if c.len() >= 4 { Some(c[c.len() - 1].clone()).filter(|s| !s.is_empty()) } else { None },
            description: if c.len() >= 5 { Some(c[3].clone()).filter(|s| !s.is_empty()) } else { None },
        })
        .collect()
}

/// `apt list --upgradable`:
/// `firefox/jammy-updates 120.0+build2 amd64 [upgradable from: 119.0+build2]`
pub fn parse_apt_upgradable(out: &str) -> Vec<Update> {
    let r = re!(r"^([^/\s]+)/(\S+)\s+(\S+)\s+(\S+)\s+\[upgradable from:\s*([^\]]+)\]");
    out.lines()
        .filter_map(|l| r.captures(l.trim()))
        .map(|c| Update {
            id: c[1].to_string(),
            name: c[1].to_string(),
            current: c[5].trim().to_string(),
            latest: c[3].to_string(),
            source: Some(c[2].to_string()),
            detail: Some(c[4].to_string()),
            ..Default::default()
        })
        .collect()
}

/// `apt-cache search --names-only q` → `name - description`.
pub fn parse_apt_search(out: &str) -> Vec<SearchHit> {
    out.lines()
        .filter_map(|l| l.split_once(" - "))
        .map(|(n, d)| SearchHit { id: n.trim().into(), name: n.trim().into(), description: Some(d.trim().into()), ..Default::default() })
        .collect()
}

/// `cargo install --list` → `(name, version)` for registry installs (path/git installs skipped).
pub fn parse_cargo_install_list(out: &str) -> Vec<(String, String)> {
    let r = re!(r"^([A-Za-z0-9_\-]+) v([0-9][^\s:]*):\s*$");
    out.lines().filter_map(|l| r.captures(l)).map(|c| (c[1].to_string(), c[2].to_string())).collect()
}

/// `cargo install-update -l` table (`Package Installed Latest Needs update`).
pub fn parse_cargo_install_update(out: &str) -> Vec<Update> {
    let r = re!(r"^([A-Za-z0-9_\-]+)\s+v?(\S+)\s+v?(\S+)\s+(Yes|No)\s*$");
    out.lines()
        .filter_map(|l| r.captures(l.trim()))
        .filter(|c| &c[4] == "Yes")
        .map(|c| Update { id: c[1].into(), name: c[1].into(), current: c[2].into(), latest: c[3].into(), source: Some("crates.io".into()), ..Default::default() })
        .collect()
}

/// `cargo search q` → `name = "1.2.3"    # description`.
pub fn parse_cargo_search(out: &str) -> Vec<SearchHit> {
    let r = re!(r#"^([A-Za-z0-9_\-]+)\s*=\s*"([^"]+)"\s*(?:#\s*(.*))?$"#);
    out.lines()
        .filter_map(|l| r.captures(l.trim()))
        .map(|c| SearchHit {
            id: c[1].into(),
            name: c[1].into(),
            version: c[2].into(),
            source: Some("crates.io".into()),
            description: c.get(3).map(|m| m.as_str().trim().to_string()).filter(|s| !s.is_empty()),
        })
        .collect()
}

/// `npm outdated -g --json` / `pnpm outdated -g --format json` (object keyed by package, or an
/// array with `packageName` in some pnpm versions).
pub fn parse_node_outdated(out: &str) -> Vec<Update> {
    let start = out.find(['{', '[']).unwrap_or(0);
    let v: serde_json::Value = match serde_json::from_str(out[start..].trim()) {
        Ok(v) => v,
        Err(_) => return vec![],
    };
    let mk = |name: &str, o: &serde_json::Value| -> Option<Update> {
        let s = |k: &str| o.get(k).and_then(|x| x.as_str()).map(String::from);
        let latest = s("latest").or_else(|| s("wanted"))?;
        let current = s("current").unwrap_or_else(|| "?".into());
        if current == latest {
            return None;
        }
        Some(Update { id: name.into(), name: name.into(), current, latest, source: Some("npm".into()), ..Default::default() })
    };
    let mut res = Vec::new();
    match &v {
        serde_json::Value::Object(m) => {
            for (k, o) in m {
                // npm may report an array when the same package appears in several locations
                let o = if let Some(a) = o.as_array() { a.first().cloned().unwrap_or_default() } else { o.clone() };
                if let Some(u) = mk(k, &o) {
                    res.push(u);
                }
            }
        }
        serde_json::Value::Array(a) => {
            for o in a {
                if let Some(n) = o.get("packageName").or_else(|| o.get("name")).and_then(|x| x.as_str()) {
                    if let Some(u) = mk(n, o) {
                        res.push(u);
                    }
                }
            }
        }
        _ => {}
    }
    res
}

/// `npm search --json q`.
pub fn parse_npm_search(out: &str) -> Vec<SearchHit> {
    let start = out.find('[').unwrap_or(0);
    let v: Vec<serde_json::Value> = serde_json::from_str(out[start..].trim()).unwrap_or_default();
    v.iter()
        .filter_map(|o| {
            let name = o.get("name")?.as_str()?.to_string();
            Some(SearchHit {
                id: name.clone(),
                name,
                version: o.get("version").and_then(|x| x.as_str()).unwrap_or("").into(),
                source: Some("npm".into()),
                description: o.get("description").and_then(|x| x.as_str()).map(String::from),
            })
        })
        .collect()
}

/// `rustup check`:
/// `stable-x86_64-pc-windows-msvc - Update available : 1.74.0 (79e9716c9 2023-11-13) -> 1.75.0 (82e1608df 2023-12-21)`
pub fn parse_rustup_check(out: &str) -> Vec<Update> {
    let r = re!(r"^(\S+) - Update available : (\S+)(?: \([^)]*\))? -> (\S+)");
    out.lines()
        .filter_map(|l| r.captures(l.trim()))
        .map(|c| Update { id: c[1].into(), name: c[1].into(), current: c[2].into(), latest: c[3].into(), ..Default::default() })
        .collect()
}

/// `brew outdated --json=v2`.
pub fn parse_brew_outdated(out: &str) -> Vec<Update> {
    let v: serde_json::Value = serde_json::from_str(out.trim()).unwrap_or_default();
    let mut res = Vec::new();
    for (kind, key) in [("formula", "formulae"), ("cask", "casks")] {
        for o in v.get(key).and_then(|x| x.as_array()).cloned().unwrap_or_default() {
            let Some(name) = o.get("name").and_then(|x| x.as_str()) else { continue };
            let current = match o.get("installed_versions") {
                Some(serde_json::Value::Array(a)) => a.last().and_then(|x| x.as_str()).unwrap_or("?").to_string(),
                Some(serde_json::Value::String(s)) => s.clone(),
                _ => "?".into(),
            };
            let latest = o.get("current_version").and_then(|x| x.as_str()).unwrap_or("?").to_string();
            res.push(Update { id: name.into(), name: name.into(), current, latest, source: Some(kind.into()), ..Default::default() });
        }
    }
    res
}

/// `brew search q` (plain names, possibly with section headers `==> Formulae`).
pub fn parse_brew_search(out: &str) -> Vec<SearchHit> {
    out.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("==>"))
        .flat_map(|l| l.split_whitespace())
        .map(|n| SearchHit { id: n.into(), name: n.into(), ..Default::default() })
        .collect()
}

/// Windows Update listing produced by our PowerShell COM script (JSON array or single object).
pub fn parse_winupdate_json(out: &str) -> Vec<Update> {
    let t = out.trim();
    if t.is_empty() {
        return vec![];
    }
    let v: serde_json::Value = match serde_json::from_str(t) {
        Ok(v) => v,
        Err(_) => return vec![],
    };
    let arr = match v {
        serde_json::Value::Array(a) => a,
        o @ serde_json::Value::Object(_) => vec![o],
        _ => vec![],
    };
    arr.iter()
        .filter_map(|o| {
            let id = o.get("id")?.as_str()?.to_string();
            let title = o.get("title").and_then(|x| x.as_str()).unwrap_or(&id).to_string();
            let kb = o.get("kb").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let size = o.get("size").and_then(|x| x.as_f64()).unwrap_or(0.0);
            let mut detail = Vec::new();
            if !kb.is_empty() {
                detail.push(format!("KB{kb}"));
            }
            if size > 0.0 {
                detail.push(format!("{:.0} MB", size / 1_048_576.0));
            }
            if o.get("reboot").and_then(|x| x.as_bool()).unwrap_or(false) {
                detail.push("reboot".into());
            }
            let category = o.get("category").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let severity = o.get("severity").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
            let low = format!("{title} {category}").to_lowercase();
            let driver = category.eq_ignore_ascii_case("Drivers") || low.contains(" driver");
            let display = driver && (low.contains("display") || low.contains("nvidia") || low.contains("advanced micro devices") || low.contains("amd ") || low.contains("intel corporation - display"));
            Some(Update {
                name: title.clone(),
                current: String::new(),
                latest: if kb.is_empty() { "new".into() } else { format!("KB{kb}") },
                source: Some(category.clone()).filter(|s| !s.is_empty()),
                detail: Some(detail.join(" · ")).filter(|s| !s.is_empty()),
                notes_url: (!kb.is_empty()).then(|| format!("https://support.microsoft.com/help/{kb}")),
                reboot: o.get("reboot").and_then(|x| x.as_bool()).unwrap_or(false),
                security: !severity.is_empty() || low.contains("security") || category.eq_ignore_ascii_case("Definition Updates"),
                firmware: ["firmware", "bios", "uefi"].iter().any(|k| low.contains(k)),
                stops_miner: display,
                size_bytes: (size > 0.0).then_some(size as u64),
                id,
                ..Default::default()
            })
        })
        .collect()
}

/// One installed package (`GET /packages/installed`).
#[derive(Debug, Clone, Serialize, PartialEq, Default)]
pub struct InstalledApp {
    pub id: String,
    pub name: String,
    pub version: String,
    pub source: Option<String>,
}

/// `winget list` (columns: Name Id Version [Available] [Source]). Source is empty for apps winget
/// only knows from Add/Remove Programs (`ARP\…` ids).
pub fn parse_winget_list(out: &str) -> Vec<InstalledApp> {
    let mut v: Vec<InstalledApp> = Vec::new();
    for c in winget_tables(out).into_iter().next().unwrap_or_default() {
        if c.len() < 3 {
            continue;
        }
        // 5 columns: the last is Source; 4 columns: Available *or* Source, so only trust known sources
        let last = c[c.len() - 1].clone();
        let source = (c.len() >= 4 && !last.is_empty() && (c.len() >= 5 || matches!(last.as_str(), "winget" | "msstore"))).then_some(last);
        if v.iter().any(|a| a.id == c[1]) {
            continue;
        }
        v.push(InstalledApp { id: c[1].clone(), name: c[0].trim_end_matches('…').trim().to_string(), version: c[2].clone(), source });
    }
    v
}

/// `dpkg-query -W -f '${Package}\t${Version}\n'`.
pub fn parse_dpkg_list(out: &str) -> Vec<InstalledApp> {
    out.lines()
        .filter_map(|l| {
            let (n, v) = l.trim().split_once('\t')?;
            (!n.is_empty() && !v.trim().is_empty()).then(|| InstalledApp { id: n.into(), name: n.into(), version: v.trim().into(), source: Some("apt".into()) })
        })
        .collect()
}

/// `npm ls -g --depth=0 --json` (`{dependencies: {name: {version}}}`) or `pnpm ls -g --json`
/// (`[{dependencies: …}]`).
pub fn parse_node_ls(out: &str, source: &str) -> Vec<InstalledApp> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(out.trim()) else { return vec![] };
    let roots: Vec<&serde_json::Value> = match &v {
        serde_json::Value::Array(a) => a.iter().collect(),
        o => vec![o],
    };
    let mut out = Vec::new();
    for r in roots {
        for key in ["dependencies", "devDependencies"] {
            if let Some(m) = r[key].as_object() {
                for (name, d) in m {
                    let Some(ver) = d["version"].as_str() else { continue };
                    out.push(InstalledApp { id: name.clone(), name: name.clone(), version: ver.into(), source: Some(source.into()) });
                }
            }
        }
    }
    out
}

/// `brew list --versions` → `name 1.0 1.1` (the newest installed version is last).
pub fn parse_brew_versions(out: &str) -> Vec<InstalledApp> {
    out.lines()
        .filter_map(|l| {
            let mut t = l.split_whitespace();
            let n = t.next()?;
            let v = t.last()?;
            Some(InstalledApp { id: n.into(), name: n.into(), version: v.into(), source: Some("homebrew".into()) })
        })
        .collect()
}

/// Sort by name (case-insensitive) for the phone list.
pub fn sort_installed(v: &mut [InstalledApp]) {
    v.sort_by_key(|a| a.name.to_lowercase());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installed_lists() {
        let wl = "Name                 Id                     Version     Available Source\r\n------------------------------------------------------------------------\r\nVLC media player     VideoLAN.VLC           3.0.20      3.0.21    winget\r\nSteam                Valve.Steam            2.10.91.91            winget\r\nAMD Software         ARP\\Machine\\X64\\AMD    24.10.1\r\n";
        let v = parse_winget_list(wl);
        assert_eq!(v.len(), 3, "{v:?}");
        assert_eq!(v[0], InstalledApp { id: "VideoLAN.VLC".into(), name: "VLC media player".into(), version: "3.0.20".into(), source: Some("winget".into()) });
        assert_eq!(v[1].version, "2.10.91.91");
        assert_eq!(v[1].source.as_deref(), Some("winget"));
        assert_eq!(v[2].id, "ARP\\Machine\\X64\\AMD");
        assert_eq!(v[2].source, None);
        let d = parse_dpkg_list("bash\t5.2.21-2ubuntu4\ncurl\t8.5.0-2ubuntu10.6\nbroken\t\n");
        assert_eq!(d.len(), 2);
        assert_eq!(d[1].version, "8.5.0-2ubuntu10.6");
        let n = parse_node_ls(r#"{"name":"lib","dependencies":{"npm":{"version":"10.9.2"},"typescript":{"version":"5.7.3","overridden":false}}}"#, "npm");
        assert_eq!(n.iter().map(|a| (a.id.as_str(), a.version.as_str())).collect::<Vec<_>>(), vec![("npm", "10.9.2"), ("typescript", "5.7.3")]);
        let p = parse_node_ls(r#"[{"path":"/x","dependencies":{"pnpm":{"from":"pnpm","version":"9.15.0"}}}]"#, "pnpm");
        assert_eq!(p[0].version, "9.15.0");
        let b = parse_brew_versions("git 2.47.0 2.47.1\nwget 1.25.0\n");
        assert_eq!(b[0].version, "2.47.1");
        assert_eq!(b.len(), 2);
    }

    const WINGET: &str = "   - \r   \\ \r                                                                                                                                                 \rName                                            Id                                     Version                   Available                 Source\r\n-------------------------------------------------------------------------------------------------------------------------------------------------\r\nAntigravity 2.38.0                              Google.Antigravity                     2.38.0                    2.39.0                    winget\r\nMicrosoft .NET SDK 10.0.404 (x64)               Microsoft.DotNet.SDK.10                10.0.404                  10.0.405                  winget\r\nSpotify                                         Spotify.Spotify                        1.3.12.2781.g1dd5c2566d12 1.3.13.2972.g6a2b09afd11e winget\r\nT3 Code (Beta) 0.1.13                           T3Tools.T3Code                         0.1.13                    0.1.15                    winget\r\n17 upgrades available.\r\n\r\nThe following packages have an upgrade available, but require explicit targeting for upgrade:\r\nName    Id                      Version  Available Source\r\n---------------------------------------------------------\r\nDiscord Discord.Discord         1.0.9271 1.0.9272  winget\r\nSlack   SlackTechnologies.Slack 4.53.292 4.53.304  winget\r\n1 package(s) have version numbers that cannot be determined. Use --include-unknown to see all results.\r\n";

    #[test]
    fn winget_upgrade_basic() {
        let u = parse_winget_upgrade(WINGET);
        assert_eq!(u.len(), 6, "{u:#?}");
        assert_eq!(u[0].id, "Google.Antigravity");
        assert_eq!(u[0].name, "Antigravity 2.38.0");
        assert_eq!(u[1].name, "Microsoft .NET SDK 10.0.404 (x64)");
        assert_eq!(u[2].current, "1.3.12.2781.g1dd5c2566d12");
        assert_eq!(u[2].latest, "1.3.13.2972.g6a2b09afd11e");
        assert_eq!(u[3].source.as_deref(), Some("winget"));
        assert!(!u[3].explicit);
        assert_eq!(u[4].id, "Discord.Discord");
        assert!(u[4].explicit);
        assert_eq!(u[5].latest, "4.53.304");
    }

    #[test]
    fn winget_truncated_and_unicode() {
        let out = "Name                           Id                           Version        Available      Source\n\
----------------------------------------------------------------------------------------------------\n\
Microsoft Visual C++ 2015-202… Microsoft.VCRedist.2015+.x64 14.38.33130.0  14.40.33810.0  winget\n\
网易云音乐                     NetEase.CloudMusic           2.10.10        3.0.1          winget\n\
Some Very Long Product Name W… Vendor.SomeVeryLongProduct… < 1.2.0        1.3.0          winget\n\
Windows Terminal               9N0DX20HK701                 Unknown        1.21.2911.0    msstore\n\
4 upgrades available.\n";
        let u = parse_winget_upgrade(out);
        assert_eq!(u.len(), 4, "{u:#?}");
        assert_eq!(u[0].name, "Microsoft Visual C++ 2015-202");
        assert_eq!(u[0].id, "Microsoft.VCRedist.2015+.x64");
        assert!(!u[0].truncated);
        assert_eq!(u[1].name, "网易云音乐");
        assert_eq!(u[1].id, "NetEase.CloudMusic");
        assert_eq!(u[1].latest, "3.0.1");
        assert!(u[2].truncated);
        assert_eq!(u[2].current, "< 1.2.0");
        assert_eq!(u[3].source.as_deref(), Some("msstore"));
        assert_eq!(u[3].current, "Unknown");
    }

    #[test]
    fn winget_none() {
        assert!(parse_winget_upgrade("No installed package found matching input criteria.\r\n").is_empty());
    }

    #[test]
    fn winget_search() {
        let out = "Name               Id                         Version    Match         Source\n\
---------------------------------------------------------------------------------\n\
Visual Studio Code Microsoft.VisualStudioCode 1.96.2     Tag: vscode   winget\n\
VSCodium           VSCodium.VSCodium          1.96.2.249                winget\n";
        let h = parse_winget_search(out);
        assert_eq!(h.len(), 2);
        assert_eq!(h[0].id, "Microsoft.VisualStudioCode");
        assert_eq!(h[0].description.as_deref(), Some("Tag: vscode"));
        assert_eq!(h[1].source.as_deref(), Some("winget"));
        assert_eq!(h[1].description, None);
    }

    #[test]
    fn apt() {
        let out = "Listing... Done\n\
firefox/jammy-updates,jammy-security 120.0+build2-0ubuntu0.22.04.1 amd64 [upgradable from: 119.0+build2-0ubuntu0.22.04.1]\n\
libssl3/noble-updates 3.0.13-0ubuntu3.4 amd64 [upgradable from: 3.0.13-0ubuntu3.1]\n\
N: There is 1 additional version. Please use the '-a' switch to see it\n";
        let u = parse_apt_upgradable(out);
        assert_eq!(u.len(), 2);
        assert_eq!(u[0].id, "firefox");
        assert_eq!(u[0].latest, "120.0+build2-0ubuntu0.22.04.1");
        assert_eq!(u[0].current, "119.0+build2-0ubuntu0.22.04.1");
        assert_eq!(u[1].source.as_deref(), Some("noble-updates"));
    }

    #[test]
    fn cargo() {
        let l = parse_cargo_install_list("ai-usage v0.1.0 (/home/t/ai-usage):\n    ai-usage\nripgrep v14.1.0:\n    rg\ncargo-update v13.4.0:\n    cargo-install-update\n");
        assert_eq!(l, vec![("ripgrep".into(), "14.1.0".into()), ("cargo-update".into(), "13.4.0".into())]);
        let u = parse_cargo_install_update("    Polling registry 'https://index.crates.io/'.......\n\nPackage       Installed  Latest   Needs update\nripgrep       v13.0.0    v14.1.1  Yes\ncargo-update  v13.4.0    v13.4.0  No\n");
        assert_eq!(u.len(), 1);
        assert_eq!(u[0].latest, "14.1.1");
        let s = parse_cargo_search("ripgrep = \"14.1.1\"    # ripgrep is a line-oriented search tool\nrg = \"0.1.0\"\n... and 300 crates more\n");
        assert_eq!(s.len(), 2);
        assert_eq!(s[1].description, None);
    }

    #[test]
    fn node() {
        let npm = r#"{"npm":{"current":"10.2.4","wanted":"10.9.2","latest":"10.9.2","dependent":"global","location":"/usr/lib/node_modules/npm"},"typescript":{"current":"5.3.3","wanted":"5.7.2","latest":"5.7.2"}}"#;
        let u = parse_node_outdated(npm);
        assert_eq!(u.len(), 2);
        assert_eq!(u[0].id, "npm");
        let pnpm = r#"[{"packageName":"pnpm","current":"9.1.0","latest":"9.15.0","wanted":"9.15.0"}]"#;
        assert_eq!(parse_node_outdated(pnpm)[0].latest, "9.15.0");
        assert!(parse_node_outdated("").is_empty());
    }

    #[test]
    fn rustup() {
        let out = "stable-x86_64-pc-windows-msvc - Update available : 1.74.0 (79e9716c9 2023-11-13) -> 1.75.0 (82e1608df 2023-12-21)\nnightly-x86_64-pc-windows-msvc - Up to date : 1.77.0-nightly\nrustup - Up to date : 1.26.0\n";
        let u = parse_rustup_check(out);
        assert_eq!(u.len(), 1);
        assert_eq!(u[0].current, "1.74.0");
        assert_eq!(u[0].latest, "1.75.0");
    }

    #[test]
    fn brew() {
        let out = r#"{"formulae":[{"name":"git","installed_versions":["2.42.0"],"current_version":"2.43.0","pinned":false}],"casks":[{"name":"firefox","installed_versions":"120.0","current_version":"121.0"}]}"#;
        let u = parse_brew_outdated(out);
        assert_eq!(u.len(), 2);
        assert_eq!(u[1].current, "120.0");
    }

    #[test]
    fn winupdate() {
        let out = r#"{"id":"abc","title":"2024-12 Cumulative Update","kb":"5048685","size":104857600,"reboot":true,"category":"Security Updates"}"#;
        let u = parse_winupdate_json(out);
        assert_eq!(u.len(), 1);
        assert_eq!(u[0].latest, "KB5048685");
        assert_eq!(u[0].detail.as_deref(), Some("KB5048685 · 100 MB · reboot"));
        assert!(u[0].reboot && u[0].security && !u[0].firmware && !u[0].stops_miner);
        assert_eq!(u[0].size_bytes, Some(104857600));
        assert_eq!(u[0].notes_url.as_deref(), Some("https://support.microsoft.com/help/5048685"));
        let out = r#"[{"id":"d1","title":"NVIDIA - Display - 32.0.15.9200","kb":"","size":0,"reboot":false,"severity":"","category":"Drivers"},
            {"id":"f1","title":"ASUSTeK COMPUTER INC. - Firmware - 317.0.0.0","kb":"","size":0,"reboot":true,"severity":"","category":"Drivers"}]"#;
        let u = parse_winupdate_json(out);
        assert!(u[0].stops_miner && !u[0].firmware && !u[0].security);
        assert!(u[1].firmware && !u[1].stops_miner);
        assert_eq!(u[0].size_bytes, None);
    }

    #[test]
    fn risk_notes() {
        let mut u = Update { current: "20.11.0".into(), latest: "22.1.0".into(), ..Default::default() };
        annotate("node", &mut u);
        assert!(u.risk.as_deref().unwrap().contains("npm packages"));
        let mut u = Update { current: "1.2".into(), latest: "1.3".into(), ..Default::default() };
        annotate("winget", &mut u);
        assert_eq!(u.risk, None);
        let mut u = Update { current: "1.2".into(), latest: "1.3".into(), explicit: true, ..Default::default() };
        annotate("winget", &mut u);
        assert!(u.risk.as_deref().unwrap().contains("Pinned"));
        let mut u = Update { current: "".into(), latest: "KB5".into(), firmware: true, ..Default::default() };
        annotate("winupdate", &mut u);
        assert!(u.risk.as_deref().unwrap().contains("flash"));
        assert_eq!(major("v12.0"), Some(12));
    }
}
