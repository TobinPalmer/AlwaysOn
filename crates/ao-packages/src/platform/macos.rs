//! macOS-only package managers: "macOS Updates" (`softwareupdate`, mirrors Windows Update) and the
//! Mac App Store through the optional `mas` CLI (`brew install mas`).
use crate::managers::{Manager, MgrFeatures, Side, Step};
use crate::parse::{SearchHit, Update};
use ao_core::cmd::{self, Output};
use ao_core::{ApiError, Ctx};
use futures::future::BoxFuture;
use std::time::Duration;
use tokio::process::Command;

const SOFTWAREUPDATE: &str = "/usr/sbin/softwareupdate";

fn command(program: &str, args: &[&str]) -> Command {
    let mut c = cmd::command(program);
    c.args(args).env("NO_COLOR", "1");
    c
}

fn step(label: impl Into<String>, cmd: Command, pkgs: Vec<String>) -> Step {
    Step { label: label.into(), cmd: Some(cmd), pkgs, ok_codes: vec![] }
}

fn err_text(o: &Output) -> String {
    let s = if o.stderr.trim().is_empty() { &o.stdout } else { &o.stderr };
    let tail: Vec<&str> = s.trim().lines().rev().take(3).collect();
    let tail: Vec<&str> = tail.into_iter().rev().collect();
    format!("exit {}: {}", o.code, tail.join(" | ").chars().take(300).collect::<String>())
}

/// Ids requested by the client must be ones we listed (labels contain spaces, so they can't go
/// through the generic id validator).
fn pick(ids: Option<&[String]>, updates: &[Update]) -> Result<Vec<String>, ApiError> {
    match ids {
        None => Ok(updates.iter().map(|u| u.id.clone()).collect()),
        Some(ids) => {
            for i in ids {
                if !updates.iter().any(|u| &u.id == i) {
                    return Err(ApiError::bad(format!("unknown update {i}; refresh the list first")));
                }
            }
            Ok(ids.to_vec())
        }
    }
}

// ------------------------------------------------------------------------------- softwareupdate

/// Parse `softwareupdate -l`:
///
/// ```text
/// * Label: macOS Sequoia 15.1-24B83
///     Title: macOS Sequoia 15.1, Version: 15.1, Size: 3145728KiB, Recommended: YES, Action: restart,
/// ```
pub fn parse_softwareupdate(out: &str) -> Vec<Update> {
    let mut v: Vec<Update> = Vec::new();
    for line in out.lines() {
        let t = line.trim();
        if let Some(label) = t.strip_prefix("* Label:") {
            let label = label.trim().to_string();
            v.push(Update { id: label.clone(), name: label, current: String::new(), latest: String::new(), source: Some("Apple".into()), ..Default::default() });
        } else if let (Some(u), true) = (v.last_mut(), t.starts_with("Title:")) {
            let mut detail = Vec::new();
            for field in t.split(',').map(str::trim).filter(|f| !f.is_empty()) {
                let Some((k, val)) = field.split_once(':') else { continue };
                let val = val.trim();
                match k.trim() {
                    "Title" => u.name = val.to_string(),
                    "Version" => u.latest = val.to_string(),
                    "Size" => {
                        if let Ok(kib) = val.trim_end_matches("KiB").trim_end_matches('K').trim().parse::<f64>() {
                            detail.push(format!("{:.0} MB", kib / 1024.0));
                        }
                    }
                    "Action" if val.eq_ignore_ascii_case("restart") => detail.push("restart".into()),
                    "Recommended" if val.eq_ignore_ascii_case("YES") => detail.push("recommended".into()),
                    _ => {}
                }
            }
            if !detail.is_empty() {
                u.detail = Some(detail.join(" · "));
            }
        }
    }
    v
}

pub struct SoftwareUpdate;

impl Manager for SoftwareUpdate {
    fn id(&self) -> &'static str {
        "softwareupdate"
    }
    fn name(&self) -> &'static str {
        "macOS Updates"
    }
    fn side(&self) -> Side {
        Side::Host
    }
    fn features(&self) -> MgrFeatures {
        MgrFeatures { check: true, upgrade_selected: true, ..Default::default() }
    }
    fn detect<'a>(&'a self, _ctx: &'a Ctx) -> BoxFuture<'a, bool> {
        Box::pin(async { std::path::Path::new(SOFTWAREUPDATE).is_file() })
    }
    fn version<'a>(&'a self, _ctx: &'a Ctx) -> BoxFuture<'a, Option<String>> {
        Box::pin(async {
            let o = cmd::run("/usr/bin/sw_vers", &["-productVersion"], Duration::from_secs(5)).await;
            o.ok().then(|| format!("macOS {}", o.stdout.trim()))
        })
    }
    fn check<'a>(&'a self, _ctx: &'a Ctx) -> BoxFuture<'a, Result<Vec<Update>, String>> {
        Box::pin(async {
            let o = cmd::run(SOFTWAREUPDATE, &["--list"], Duration::from_secs(600)).await;
            if !o.ok() {
                return Err(err_text(&o));
            }
            Ok(parse_softwareupdate(&o.stdout))
        })
    }
    fn upgrade(&self, _ctx: &Ctx, ids: Option<&[String]>, updates: &[Update]) -> Result<Vec<Step>, ApiError> {
        let labels = pick(ids, updates)?;
        if labels.is_empty() {
            return Ok(vec![]);
        }
        // Installing needs root (passwordless sudo for softwareupdate); macOS upgrades on Apple
        // Silicon additionally need a volume owner's password, so those fail here with the reason
        // and are best installed from System Settings → General → Software Update.
        let mut args = vec!["-n", SOFTWAREUPDATE, "--install", "--agree-to-license"];
        args.extend(labels.iter().map(String::as_str));
        Ok(vec![step("softwareupdate --install", command("/usr/bin/sudo", &args), labels.clone())])
    }
}

// ------------------------------------------------------------------------------------------ mas

fn mas_bin() -> Option<&'static str> {
    // LaunchAgents start with a minimal PATH.
    ["/opt/homebrew/bin/mas", "/usr/local/bin/mas"].into_iter().find(|p| std::path::Path::new(p).is_file()).or(cmd::which("mas").then_some("mas"))
}

/// `mas outdated`: `497799835 Xcode (15.0 -> 15.1)` (older mas: `497799835 Xcode (15.1)`).
pub fn parse_mas_outdated(out: &str) -> Vec<Update> {
    out.lines()
        .filter_map(|l| {
            let l = l.trim();
            let (id, rest) = l.split_once(char::is_whitespace)?;
            if !id.chars().all(|c| c.is_ascii_digit()) {
                return None;
            }
            let (name, vers) = match rest.rfind('(') {
                Some(i) => (rest[..i].trim(), rest[i + 1..].trim_end_matches(')').trim()),
                None => (rest.trim(), ""),
            };
            let (current, latest) = match vers.split_once("->") {
                Some((a, b)) => (a.trim().to_string(), b.trim().to_string()),
                None => (String::new(), vers.to_string()),
            };
            Some(Update { id: id.into(), name: name.into(), current, latest, source: Some("App Store".into()), ..Default::default() })
        })
        .collect()
}

/// `mas search`: `6445813049  Spark Mail - AI Email & Inbox   (3.33.3)`.
pub fn parse_mas_search(out: &str) -> Vec<SearchHit> {
    parse_mas_outdated(out)
        .into_iter()
        .map(|u| SearchHit { id: u.id, name: u.name, version: u.latest, source: Some("App Store".into()), description: None })
        .collect()
}

fn app_id(id: &str) -> Result<(), ApiError> {
    if id.is_empty() || id.len() > 20 || !id.chars().all(|c| c.is_ascii_digit()) {
        return Err(ApiError::bad(format!("invalid App Store id: {id}")));
    }
    Ok(())
}

pub struct Mas;

impl Manager for Mas {
    fn id(&self) -> &'static str {
        "mas"
    }
    fn name(&self) -> &'static str {
        "Mac App Store"
    }
    fn side(&self) -> Side {
        Side::Host
    }
    fn features(&self) -> MgrFeatures {
        // `mas uninstall` needs root and only removes the bundle; leave uninstalling to Finder.
        MgrFeatures { check: true, upgrade_selected: true, search: true, install: true, uninstall: false }
    }
    fn detect<'a>(&'a self, _ctx: &'a Ctx) -> BoxFuture<'a, bool> {
        Box::pin(async { mas_bin().is_some() })
    }
    fn version<'a>(&'a self, _ctx: &'a Ctx) -> BoxFuture<'a, Option<String>> {
        Box::pin(async {
            let o = cmd::run(mas_bin()?, &["version"], Duration::from_secs(10)).await;
            o.ok().then(|| o.stdout.trim().to_string())
        })
    }
    fn check<'a>(&'a self, _ctx: &'a Ctx) -> BoxFuture<'a, Result<Vec<Update>, String>> {
        Box::pin(async {
            let bin = mas_bin().ok_or("mas not installed")?;
            let o = cmd::run(bin, &["outdated"], Duration::from_secs(180)).await;
            if !o.ok() {
                return Err(err_text(&o));
            }
            Ok(parse_mas_outdated(&o.stdout))
        })
    }
    fn upgrade(&self, _ctx: &Ctx, ids: Option<&[String]>, updates: &[Update]) -> Result<Vec<Step>, ApiError> {
        let bin = mas_bin().ok_or_else(|| ApiError::unsupported("mas not installed"))?;
        let mut args = vec!["upgrade".to_string()];
        if let Some(ids) = ids {
            for i in ids {
                app_id(i)?;
            }
            args.extend(ids.iter().cloned());
        }
        let a: Vec<&str> = args.iter().map(String::as_str).collect();
        let pkgs = ids.map(<[String]>::to_vec).unwrap_or_else(|| updates.iter().map(|u| u.id.clone()).collect());
        Ok(vec![step("mas upgrade", command(bin, &a), pkgs)])
    }
    fn search<'a>(&'a self, _ctx: &'a Ctx, q: &'a str) -> BoxFuture<'a, Result<Vec<SearchHit>, ApiError>> {
        Box::pin(async move {
            let bin = mas_bin().ok_or_else(|| ApiError::unsupported("mas not installed"))?;
            let o = cmd::run(bin, &["search", q], Duration::from_secs(60)).await;
            Ok(parse_mas_search(&o.stdout))
        })
    }
    fn install(&self, _ctx: &Ctx, id: &str, _source: Option<&str>) -> Result<Vec<Step>, ApiError> {
        let bin = mas_bin().ok_or_else(|| ApiError::unsupported("mas not installed"))?;
        app_id(id)?;
        Ok(vec![step(format!("mas install {id}"), command(bin, &["install", id]), vec![id.into()])])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SU: &str = "Software Update Tool

Finding available software
Software Update found the following new or updated software:
* Label: macOS Sequoia 15.1-24B83
\tTitle: macOS Sequoia 15.1, Version: 15.1, Size: 3145728KiB, Recommended: YES, Action: restart, 
* Label: Command Line Tools for Xcode-16.1
\tTitle: Command Line Tools for Xcode, Version: 16.1, Size: 768000KiB, Recommended: YES, 
";

    #[test]
    fn softwareupdate() {
        let u = parse_softwareupdate(SU);
        assert_eq!(u.len(), 2);
        assert_eq!(u[0].id, "macOS Sequoia 15.1-24B83");
        assert_eq!(u[0].name, "macOS Sequoia 15.1");
        assert_eq!(u[0].latest, "15.1");
        assert_eq!(u[0].detail.as_deref(), Some("3072 MB · recommended · restart"));
        assert_eq!(u[1].id, "Command Line Tools for Xcode-16.1");
        assert_eq!(u[1].detail.as_deref(), Some("750 MB · recommended"));
        assert!(parse_softwareupdate("Software Update Tool\n\nFinding available software\n").is_empty());
    }

    #[test]
    fn picking() {
        let u = parse_softwareupdate(SU);
        assert_eq!(pick(None, &u).unwrap().len(), 2);
        assert!(pick(Some(&["Command Line Tools for Xcode-16.1".into()]), &u).is_ok());
        assert!(pick(Some(&["; rm -rf /".into()]), &u).is_err());
    }

    #[test]
    fn mas() {
        let u = parse_mas_outdated("497799835 Xcode (15.0 -> 15.1)\n1176895641 Spark Classic – Email App (2.11.72)\nWarning: something\n");
        assert_eq!(u.len(), 2);
        assert_eq!((u[0].id.as_str(), u[0].name.as_str(), u[0].current.as_str(), u[0].latest.as_str()), ("497799835", "Xcode", "15.0", "15.1"));
        assert_eq!(u[1].latest, "2.11.72");
        let s = parse_mas_search("6445813049  Spark Mail - AI Email & Inbox   (3.33.3)\n 310633997  WhatsApp                        (26.48.74)\n");
        assert_eq!(s.len(), 2);
        assert_eq!(s[1].id, "310633997");
        assert_eq!(s[1].name, "WhatsApp");
        assert!(app_id("497799835").is_ok() && app_id("12; ls").is_err());
    }
}
