//! Package manager implementations behind one trait.
use ao_core::cmd::{self, Output};
use ao_core::{ApiError, Ctx};
use futures::future::BoxFuture;
use serde::Serialize;
use std::time::Duration;
use tokio::process::Command;

use crate::parse::{self, InstalledApp, SearchHit, Update};

/// Where a manager's commands run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    /// Native on the agent's OS.
    Host,
    /// Inside Linux: WSL on a Windows host, native on Linux.
    Linux,
}

/// One command of a job (an upgrade may be several commands, e.g. one per winget package).
pub struct Step {
    pub label: String,
    /// `None` = can't run (reason in `label`); recorded as a failed step.
    pub cmd: Option<Command>,
    /// Package ids this step covers (for per-package results).
    pub pkgs: Vec<String>,
    /// Exit codes that count as success besides 0.
    pub ok_codes: Vec<i32>,
}

#[derive(Debug, Clone, Copy, Default, Serialize)]
pub struct MgrFeatures {
    pub check: bool,
    pub upgrade_selected: bool,
    pub search: bool,
    pub install: bool,
    pub uninstall: bool,
}

pub trait Manager: Send + Sync {
    fn id(&self) -> &'static str;
    fn name(&self) -> &'static str;
    fn side(&self) -> Side;
    fn features(&self) -> MgrFeatures;
    fn detect<'a>(&'a self, ctx: &'a Ctx) -> BoxFuture<'a, bool>;
    fn check<'a>(&'a self, ctx: &'a Ctx) -> BoxFuture<'a, Result<Vec<Update>, String>>;
    /// `ids = None` → upgrade everything in `updates`.
    fn upgrade(&self, ctx: &Ctx, ids: Option<&[String]>, updates: &[Update]) -> Result<Vec<Step>, ApiError>;
    fn search<'a>(&'a self, _ctx: &'a Ctx, _q: &'a str) -> BoxFuture<'a, Result<Vec<SearchHit>, ApiError>> {
        Box::pin(async move { Err(ApiError::unsupported(format!("{} search", self.name()))) })
    }
    fn install(&self, _ctx: &Ctx, _id: &str, _source: Option<&str>) -> Result<Vec<Step>, ApiError> {
        Err(ApiError::unsupported(format!("{} install", self.name())))
    }
    fn uninstall(&self, _ctx: &Ctx, _id: &str) -> Result<Vec<Step>, ApiError> {
        Err(ApiError::unsupported(format!("{} uninstall", self.name())))
    }
    /// Optional version string of the tool itself.
    fn version<'a>(&'a self, _ctx: &'a Ctx) -> BoxFuture<'a, Option<String>> {
        Box::pin(async { None })
    }
    /// Everything this manager has installed (`GET /packages/installed`).
    fn installed<'a>(&'a self, _ctx: &'a Ctx) -> BoxFuture<'a, Result<Vec<InstalledApp>, ApiError>> {
        Box::pin(async move { Err(ApiError::unsupported(format!("{} can't list installed packages", self.name()))) })
    }
}

/// Run a listing command and parse it; a failed command with nothing parsed is an error.
async fn list_with(c: Command, secs: u64, ok_codes: &[i32], parse: impl Fn(&str) -> Vec<InstalledApp>) -> Result<Vec<InstalledApp>, ApiError> {
    let o = run(c, secs).await;
    let v = parse(&o.stdout);
    if v.is_empty() && !o.ok() && !ok_codes.contains(&o.code) {
        return Err(ApiError::internal(err_text(&o)));
    }
    Ok(v)
}

// ---------------------------------------------------------------------------------------------
// helpers

/// Package ids/names we pass to tools must be boring (no shell metacharacters).
pub fn valid_id(s: &str) -> bool {
    !s.is_empty() && s.len() < 200 && s.chars().all(|c| c.is_ascii_alphanumeric() || "._+-@/:~".contains(c)) && !s.starts_with('-')
}

fn check_ids(ids: &[String]) -> Result<(), ApiError> {
    for i in ids {
        if !valid_id(i) {
            return Err(ApiError::bad(format!("invalid package id: {i}")));
        }
    }
    Ok(())
}

pub fn sh_quote(s: &str) -> String {
    if !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || "._+-@/:=~,".contains(c)) {
        s.to_string()
    } else {
        format!("'{}'", s.replace('\'', r"'\''"))
    }
}

const LINUX_PATH: &str = "export PATH=\"$HOME/.local/bin:$HOME/.cargo/bin:$HOME/.local/share/pnpm:$HOME/.local/share/pnpm/bin:$HOME/.npm-global/bin:/usr/local/bin:$PATH\"; export NO_COLOR=1 CARGO_TERM_COLOR=never DEBIAN_FRONTEND=noninteractive;";

/// Build a command running `program args` on `side`. `shim` = Windows batch/cmd shim (npm, pnpm).
pub fn mk(ctx: &Ctx, side: Side, program: &str, args: &[&str], as_root: bool) -> Command {
    match side {
        Side::Linux => {
            let line: Vec<String> = std::iter::once(program).chain(args.iter().copied()).map(sh_quote).collect();
            let script = format!("{LINUX_PATH} {}", line.join(" "));
            cmd::linux_command(ctx, "bash", &["-lc", &script], as_root)
        }
        Side::Host => host(program, args),
    }
}

/// Raw bash script on the Linux side.
pub fn mk_script(ctx: &Ctx, script: &str, as_root: bool) -> Command {
    let script = format!("{LINUX_PATH} {script}");
    cmd::linux_command(ctx, "bash", &["-lc", &script], as_root)
}

fn host(program: &str, args: &[&str]) -> Command {
    let mut c = if cfg!(windows) && matches!(program, "npm" | "pnpm" | "agy") {
        // .cmd shims need cmd.exe; ids are validated so no metacharacters reach cmd.
        let mut c = cmd::command("cmd.exe");
        c.arg("/D").arg("/C").arg(program);
        c
    } else {
        cmd::command(program)
    };
    c.args(args).env("NO_COLOR", "1");
    c
}

async fn run(c: Command, secs: u64) -> Output {
    cmd::run_cmd(c, Duration::from_secs(secs)).await
}

async fn detect_on(ctx: &Ctx, side: Side, program: &str) -> bool {
    match side {
        Side::Host => {
            if cfg!(windows) || !matches!(program, "winget") {
                cmd::which(program)
            } else {
                false
            }
        }
        Side::Linux => {
            if cfg!(windows) && !ctx.config().wsl.enabled {
                return false;
            }
            let o = run(mk_script(ctx, &format!("command -v {} >/dev/null", sh_quote(program)), false), 30).await;
            o.ok()
        }
    }
}

fn step(label: impl Into<String>, cmd: Command, pkgs: Vec<String>) -> Step {
    Step { label: label.into(), cmd: Some(cmd), pkgs, ok_codes: vec![] }
}

fn err_text(o: &Output) -> String {
    let s = if o.stderr.trim().is_empty() { &o.stdout } else { &o.stderr };
    let s = s.trim();
    let tail: String = s.lines().rev().take(3).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" | ");
    format!("exit {}: {}", o.code, tail.chars().take(300).collect::<String>())
}

fn selected<'a>(ids: Option<&'a [String]>, updates: &'a [Update]) -> Vec<String> {
    match ids {
        Some(ids) => ids.to_vec(),
        None => updates.iter().map(|u| u.id.clone()).collect(),
    }
}

// ---------------------------------------------------------------------------------------------
// winget

pub struct Winget {
    pub include_unknown: bool,
}

const WINGET_COMMON: &[&str] = &["--accept-source-agreements", "--disable-interactivity"];
/// APPINSTALLER_CLI_ERROR_NO_APPLICATIONS_FOUND / UPDATE_NOT_APPLICABLE
const WINGET_NONE: i32 = -1978335212;
const WINGET_NOT_APPLICABLE: i32 = -1978335189;
/// Install succeeded, reboot required.
const WINGET_REBOOT: i32 = -1978334967;

impl Manager for Winget {
    fn id(&self) -> &'static str {
        "winget"
    }
    fn name(&self) -> &'static str {
        "WinGet"
    }
    fn side(&self) -> Side {
        Side::Host
    }
    fn features(&self) -> MgrFeatures {
        MgrFeatures { check: true, upgrade_selected: true, search: true, install: true, uninstall: true }
    }
    fn detect<'a>(&'a self, _ctx: &'a Ctx) -> BoxFuture<'a, bool> {
        Box::pin(async { cfg!(windows) && cmd::which("winget") })
    }
    fn version<'a>(&'a self, _ctx: &'a Ctx) -> BoxFuture<'a, Option<String>> {
        Box::pin(async {
            let o = run(host("winget", &["--version"]), 30).await;
            o.ok().then(|| o.stdout.trim().to_string())
        })
    }
    fn check<'a>(&'a self, _ctx: &'a Ctx) -> BoxFuture<'a, Result<Vec<Update>, String>> {
        Box::pin(async move {
            let mut args = vec!["upgrade"];
            if self.include_unknown {
                args.push("--include-unknown");
            }
            args.extend_from_slice(WINGET_COMMON);
            let o = run(host("winget", &args), 300).await;
            if o.code == WINGET_NONE {
                return Ok(vec![]);
            }
            let ups = parse::parse_winget_upgrade(&o.stdout);
            if !o.ok() && ups.is_empty() {
                return Err(err_text(&o));
            }
            Ok(ups)
        })
    }
    fn upgrade(&self, _ctx: &Ctx, ids: Option<&[String]>, updates: &[Update]) -> Result<Vec<Step>, ApiError> {
        let want = selected(ids, updates);
        let mut steps = Vec::new();
        for id in want {
            let u = updates.iter().find(|u| u.id == id);
            if u.map(|u| u.truncated).unwrap_or(false) || id.ends_with('…') {
                // can't target a truncated id
                steps.push(Step { label: format!("{id}: winget truncated the id – upgrade it from the PC"), cmd: None, pkgs: vec![id], ok_codes: vec![] });
                continue;
            }
            check_ids(std::slice::from_ref(&id))?;
            let mut args: Vec<&str> = vec!["upgrade", "--id", &id, "--exact", "--silent", "--accept-package-agreements"];
            let src = u.and_then(|u| u.source.clone());
            if let Some(s) = src.as_deref() {
                args.extend_from_slice(&["--source", s]);
            }
            args.extend_from_slice(WINGET_COMMON);
            let label = u.map(|u| format!("{} {} → {}", u.name, u.current, u.latest)).unwrap_or_else(|| id.clone());
            let mut s = step(label, host("winget", &args), vec![id.clone()]);
            s.ok_codes = vec![WINGET_NOT_APPLICABLE, WINGET_REBOOT];
            steps.push(s);
        }
        Ok(steps)
    }
    fn search<'a>(&'a self, _ctx: &'a Ctx, q: &'a str) -> BoxFuture<'a, Result<Vec<SearchHit>, ApiError>> {
        Box::pin(async move {
            let mut args = vec!["search", "--query", q, "--count", "40"];
            args.extend_from_slice(WINGET_COMMON);
            let o = run(host("winget", &args), 120).await;
            if o.code == WINGET_NONE {
                return Ok(vec![]);
            }
            let hits = parse::parse_winget_search(&o.stdout);
            if !o.ok() && hits.is_empty() {
                return Err(ApiError::internal(err_text(&o)));
            }
            Ok(hits)
        })
    }
    fn install(&self, _ctx: &Ctx, id: &str, source: Option<&str>) -> Result<Vec<Step>, ApiError> {
        check_ids(&[id.to_string()])?;
        let mut args = vec!["install", "--id", id, "--exact", "--silent", "--accept-package-agreements"];
        if let Some(s) = source {
            check_ids(&[s.to_string()])?;
            args.extend_from_slice(&["--source", s]);
        }
        args.extend_from_slice(WINGET_COMMON);
        let mut s = step(format!("install {id}"), host("winget", &args), vec![id.into()]);
        s.ok_codes = vec![WINGET_REBOOT];
        Ok(vec![s])
    }
    fn uninstall(&self, _ctx: &Ctx, id: &str) -> Result<Vec<Step>, ApiError> {
        check_ids(&[id.to_string()])?;
        let mut args = vec!["uninstall", "--id", id, "--exact", "--silent"];
        args.extend_from_slice(WINGET_COMMON);
        Ok(vec![step(format!("uninstall {id}"), host("winget", &args), vec![id.into()])])
    }
    fn installed<'a>(&'a self, _ctx: &'a Ctx) -> BoxFuture<'a, Result<Vec<InstalledApp>, ApiError>> {
        Box::pin(async move {
            let mut args = vec!["list"];
            args.extend_from_slice(WINGET_COMMON);
            list_with(host("winget", &args), 180, &[WINGET_NONE], parse::parse_winget_list).await
        })
    }
}

// ---------------------------------------------------------------------------------------------
// apt (WSL / native Linux), always as root

pub struct Apt;

const APT_OPTS: &str = "-y -q -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold";

impl Manager for Apt {
    fn id(&self) -> &'static str {
        "apt"
    }
    fn name(&self) -> &'static str {
        if cfg!(windows) {
            "APT (WSL)"
        } else {
            "APT"
        }
    }
    fn side(&self) -> Side {
        Side::Linux
    }
    fn features(&self) -> MgrFeatures {
        MgrFeatures { check: true, upgrade_selected: true, search: true, install: true, uninstall: true }
    }
    fn detect<'a>(&'a self, ctx: &'a Ctx) -> BoxFuture<'a, bool> {
        Box::pin(async move { !cfg!(target_os = "macos") && detect_on(ctx, Side::Linux, "apt-get").await })
    }
    fn installed<'a>(&'a self, ctx: &'a Ctx) -> BoxFuture<'a, Result<Vec<InstalledApp>, ApiError>> {
        Box::pin(async move { list_with(mk_script(ctx, "dpkg-query -W -f '${Package}\\t${Version}\\n'", false), 60, &[], parse::parse_dpkg_list).await })
    }
    fn check<'a>(&'a self, ctx: &'a Ctx) -> BoxFuture<'a, Result<Vec<Update>, String>> {
        Box::pin(async move {
            let o = run(mk_script(ctx, "apt-get update -qq >/dev/null 2>&1; apt list --upgradable 2>/dev/null", true), 600).await;
            if !o.ok() {
                return Err(err_text(&o));
            }
            Ok(parse::parse_apt_upgradable(&o.stdout))
        })
    }
    fn upgrade(&self, ctx: &Ctx, ids: Option<&[String]>, _updates: &[Update]) -> Result<Vec<Step>, ApiError> {
        let script = match ids {
            Some(ids) => {
                check_ids(ids)?;
                format!("apt-get {APT_OPTS} install --only-upgrade {}", ids.join(" "))
            }
            None => format!("apt-get {APT_OPTS} upgrade"),
        };
        let pkgs = ids.map(|i| i.to_vec()).unwrap_or_default();
        Ok(vec![step("apt-get upgrade", mk_script(ctx, &script, true), pkgs)])
    }
    fn search<'a>(&'a self, ctx: &'a Ctx, q: &'a str) -> BoxFuture<'a, Result<Vec<SearchHit>, ApiError>> {
        Box::pin(async move {
            let o = run(mk_script(ctx, &format!("apt-cache search --names-only {} | head -n 60", sh_quote(q)), false), 60).await;
            Ok(parse::parse_apt_search(&o.stdout))
        })
    }
    fn install(&self, ctx: &Ctx, id: &str, _s: Option<&str>) -> Result<Vec<Step>, ApiError> {
        check_ids(&[id.to_string()])?;
        Ok(vec![step(format!("install {id}"), mk_script(ctx, &format!("apt-get {APT_OPTS} install {id}"), true), vec![id.into()])])
    }
    fn uninstall(&self, ctx: &Ctx, id: &str) -> Result<Vec<Step>, ApiError> {
        check_ids(&[id.to_string()])?;
        Ok(vec![step(format!("remove {id}"), mk_script(ctx, &format!("apt-get {APT_OPTS} remove {id}"), true), vec![id.into()])])
    }
}

// ---------------------------------------------------------------------------------------------
// cargo

pub struct Cargo {
    pub side: Side,
    pub id: &'static str,
    pub name: &'static str,
}

impl Cargo {
    async fn has_install_update(&self, ctx: &Ctx) -> bool {
        run(mk(ctx, self.side, "cargo", &["install-update", "--version"], false), 30).await.ok()
    }
}

impl Manager for Cargo {
    fn id(&self) -> &'static str {
        self.id
    }
    fn name(&self) -> &'static str {
        self.name
    }
    fn side(&self) -> Side {
        self.side
    }
    fn features(&self) -> MgrFeatures {
        MgrFeatures { check: true, upgrade_selected: true, search: true, install: true, uninstall: true }
    }
    fn detect<'a>(&'a self, ctx: &'a Ctx) -> BoxFuture<'a, bool> {
        Box::pin(detect_on(ctx, self.side, "cargo"))
    }
    fn installed<'a>(&'a self, ctx: &'a Ctx) -> BoxFuture<'a, Result<Vec<InstalledApp>, ApiError>> {
        Box::pin(async move {
            list_with(mk(ctx, self.side, "cargo", &["install", "--list"], false), 60, &[], |out| {
                parse::parse_cargo_install_list(out).into_iter().map(|(n, v)| InstalledApp { id: n.clone(), name: n, version: v, source: Some("crates.io".into()) }).collect()
            })
            .await
        })
    }
    fn check<'a>(&'a self, ctx: &'a Ctx) -> BoxFuture<'a, Result<Vec<Update>, String>> {
        Box::pin(async move {
            if self.has_install_update(ctx).await {
                let o = run(mk(ctx, self.side, "cargo", &["install-update", "-l"], false), 300).await;
                if o.ok() {
                    return Ok(parse::parse_cargo_install_update(&o.stdout));
                }
            }
            let o = run(mk(ctx, self.side, "cargo", &["install", "--list"], false), 60).await;
            if !o.ok() {
                return Err(err_text(&o));
            }
            let list = parse::parse_cargo_install_list(&o.stdout);
            let futs = list.into_iter().map(|(name, cur)| async move {
                let url = format!("https://crates.io/api/v1/crates/{name}");
                let v: serde_json::Value = ctx.http().get(&url).send().await.ok()?.json().await.ok()?;
                let latest = v["crate"]["max_stable_version"].as_str().or(v["crate"]["newest_version"].as_str())?.to_string();
                (newer(&latest, &cur)).then(|| Update {
                    id: name.clone(),
                    name,
                    current: cur,
                    latest,
                    source: Some("crates.io".into()),
                    ..Default::default()
                })
            });
            Ok(futures::future::join_all(futs).await.into_iter().flatten().collect())
        })
    }
    fn upgrade(&self, ctx: &Ctx, ids: Option<&[String]>, updates: &[Update]) -> Result<Vec<Step>, ApiError> {
        let want = selected(ids, updates);
        check_ids(&want)?;
        // `cargo install <crate>` reinstalls when a newer version exists; works without cargo-update.
        Ok(want
            .into_iter()
            .map(|n| {
                let c = mk(ctx, self.side, "cargo", &["install", "--locked", &n], false);
                step(format!("cargo install {n}"), c, vec![n])
            })
            .collect())
    }
    fn search<'a>(&'a self, ctx: &'a Ctx, q: &'a str) -> BoxFuture<'a, Result<Vec<SearchHit>, ApiError>> {
        Box::pin(async move {
            let o = run(mk(ctx, self.side, "cargo", &["search", "--limit", "30", q], false), 60).await;
            if !o.ok() {
                return Err(ApiError::internal(err_text(&o)));
            }
            Ok(parse::parse_cargo_search(&o.stdout))
        })
    }
    fn install(&self, ctx: &Ctx, id: &str, _s: Option<&str>) -> Result<Vec<Step>, ApiError> {
        check_ids(&[id.to_string()])?;
        Ok(vec![step(format!("cargo install {id}"), mk(ctx, self.side, "cargo", &["install", "--locked", id], false), vec![id.into()])])
    }
    fn uninstall(&self, ctx: &Ctx, id: &str) -> Result<Vec<Step>, ApiError> {
        check_ids(&[id.to_string()])?;
        Ok(vec![step(format!("cargo uninstall {id}"), mk(ctx, self.side, "cargo", &["uninstall", id], false), vec![id.into()])])
    }
}

/// Loose semver-ish comparison: true when `a` > `b`.
pub fn newer(a: &str, b: &str) -> bool {
    let p = |s: &str| -> Vec<u64> { s.split(['.', '-', '+']).map_while(|x| x.parse().ok()).collect() };
    let (pa, pb) = (p(a), p(b));
    if pa.is_empty() || pb.is_empty() {
        return a != b;
    }
    pa > pb
}

// ---------------------------------------------------------------------------------------------
// npm / pnpm (global)

pub struct Node {
    pub tool: &'static str, // "npm" | "pnpm"
    pub side: Side,
    pub id: &'static str,
    pub name: &'static str,
}

impl Manager for Node {
    fn id(&self) -> &'static str {
        self.id
    }
    fn name(&self) -> &'static str {
        self.name
    }
    fn side(&self) -> Side {
        self.side
    }
    fn features(&self) -> MgrFeatures {
        MgrFeatures { check: true, upgrade_selected: true, search: self.tool == "npm", install: true, uninstall: true }
    }
    fn detect<'a>(&'a self, ctx: &'a Ctx) -> BoxFuture<'a, bool> {
        Box::pin(detect_on(ctx, self.side, self.tool))
    }
    fn installed<'a>(&'a self, ctx: &'a Ctx) -> BoxFuture<'a, Result<Vec<InstalledApp>, ApiError>> {
        Box::pin(async move {
            let args: &[&str] = if self.tool == "npm" { &["ls", "-g", "--depth=0", "--json"] } else { &["ls", "-g", "--json"] };
            let tool = self.tool;
            list_with(mk(ctx, self.side, tool, args, false), 120, &[1], |out| parse::parse_node_ls(out, tool)).await
        })
    }
    fn version<'a>(&'a self, ctx: &'a Ctx) -> BoxFuture<'a, Option<String>> {
        Box::pin(async move {
            let o = run(mk(ctx, self.side, self.tool, &["--version"], false), 30).await;
            o.ok().then(|| o.stdout.trim().to_string())
        })
    }
    fn check<'a>(&'a self, ctx: &'a Ctx) -> BoxFuture<'a, Result<Vec<Update>, String>> {
        Box::pin(async move {
            let args: &[&str] = if self.tool == "npm" { &["outdated", "-g", "--json"] } else { &["outdated", "-g", "--format", "json"] };
            let o = run(mk(ctx, self.side, self.tool, args, false), 180).await;
            // exit 1 just means "something is outdated"
            if o.code != 0 && o.code != 1 {
                return Err(err_text(&o));
            }
            Ok(parse::parse_node_outdated(&o.stdout))
        })
    }
    fn upgrade(&self, ctx: &Ctx, ids: Option<&[String]>, updates: &[Update]) -> Result<Vec<Step>, ApiError> {
        let want = selected(ids, updates);
        check_ids(&want)?;
        if want.is_empty() {
            return Ok(vec![]);
        }
        let specs: Vec<String> = want.iter().map(|n| format!("{n}@latest")).collect();
        let mut args: Vec<&str> = if self.tool == "npm" { vec!["install", "-g"] } else { vec!["add", "-g"] };
        args.extend(specs.iter().map(String::as_str));
        Ok(vec![step(format!("{} {}", self.tool, args.join(" ")), mk(ctx, self.side, self.tool, &args, false), want)])
    }
    fn search<'a>(&'a self, ctx: &'a Ctx, q: &'a str) -> BoxFuture<'a, Result<Vec<SearchHit>, ApiError>> {
        Box::pin(async move {
            if self.tool != "npm" {
                return Err(ApiError::unsupported("pnpm search (use npm)"));
            }
            let o = run(mk(ctx, self.side, "npm", &["search", "--json", "--searchlimit=30", q], false), 60).await;
            if !o.ok() {
                return Err(ApiError::internal(err_text(&o)));
            }
            Ok(parse::parse_npm_search(&o.stdout))
        })
    }
    fn install(&self, ctx: &Ctx, id: &str, _s: Option<&str>) -> Result<Vec<Step>, ApiError> {
        check_ids(&[id.to_string()])?;
        let verb = if self.tool == "npm" { "install" } else { "add" };
        Ok(vec![step(format!("{} {verb} -g {id}", self.tool), mk(ctx, self.side, self.tool, &[verb, "-g", id], false), vec![id.into()])])
    }
    fn uninstall(&self, ctx: &Ctx, id: &str) -> Result<Vec<Step>, ApiError> {
        check_ids(&[id.to_string()])?;
        let verb = if self.tool == "npm" { "uninstall" } else { "remove" };
        Ok(vec![step(format!("{} {verb} -g {id}", self.tool), mk(ctx, self.side, self.tool, &[verb, "-g", id], false), vec![id.into()])])
    }
}

// ---------------------------------------------------------------------------------------------
// rustup

pub struct Rustup {
    pub side: Side,
    pub id: &'static str,
    pub name: &'static str,
}

impl Manager for Rustup {
    fn id(&self) -> &'static str {
        self.id
    }
    fn name(&self) -> &'static str {
        self.name
    }
    fn side(&self) -> Side {
        self.side
    }
    fn features(&self) -> MgrFeatures {
        MgrFeatures { check: true, ..Default::default() }
    }
    fn detect<'a>(&'a self, ctx: &'a Ctx) -> BoxFuture<'a, bool> {
        Box::pin(detect_on(ctx, self.side, "rustup"))
    }
    fn check<'a>(&'a self, ctx: &'a Ctx) -> BoxFuture<'a, Result<Vec<Update>, String>> {
        Box::pin(async move {
            let o = run(mk(ctx, self.side, "rustup", &["check"], false), 120).await;
            let ups = parse::parse_rustup_check(&o.stdout);
            // rustup check exits 100 when updates are available
            if !o.ok() && o.code != 100 && ups.is_empty() {
                return Err(err_text(&o));
            }
            Ok(ups)
        })
    }
    fn upgrade(&self, ctx: &Ctx, _ids: Option<&[String]>, updates: &[Update]) -> Result<Vec<Step>, ApiError> {
        let pkgs = updates.iter().map(|u| u.id.clone()).collect();
        Ok(vec![step("rustup update", mk(ctx, self.side, "rustup", &["update"], false), pkgs)])
    }
}

// ---------------------------------------------------------------------------------------------
// agy (Antigravity CLI) – self updater, no "check" command, reports its version.

pub struct Agy {
    pub side: Side,
    pub id: &'static str,
    pub name: &'static str,
}

impl Manager for Agy {
    fn id(&self) -> &'static str {
        self.id
    }
    fn name(&self) -> &'static str {
        self.name
    }
    fn side(&self) -> Side {
        self.side
    }
    fn features(&self) -> MgrFeatures {
        MgrFeatures::default()
    }
    fn detect<'a>(&'a self, ctx: &'a Ctx) -> BoxFuture<'a, bool> {
        Box::pin(detect_on(ctx, self.side, "agy"))
    }
    fn version<'a>(&'a self, ctx: &'a Ctx) -> BoxFuture<'a, Option<String>> {
        Box::pin(async move {
            let o = run(mk(ctx, self.side, "agy", &["--version"], false), 30).await;
            o.ok().then(|| o.stdout.lines().next().unwrap_or("").trim().to_string()).filter(|s| !s.is_empty())
        })
    }
    fn check<'a>(&'a self, _ctx: &'a Ctx) -> BoxFuture<'a, Result<Vec<Update>, String>> {
        Box::pin(async { Ok(vec![]) })
    }
    fn upgrade(&self, ctx: &Ctx, _ids: Option<&[String]>, _u: &[Update]) -> Result<Vec<Step>, ApiError> {
        Ok(vec![step("agy update", mk(ctx, self.side, "agy", &["update"], false), vec![])])
    }
}

// ---------------------------------------------------------------------------------------------
// Homebrew (macOS)

pub struct Brew;

impl Manager for Brew {
    fn id(&self) -> &'static str {
        "brew"
    }
    fn name(&self) -> &'static str {
        "Homebrew"
    }
    fn side(&self) -> Side {
        Side::Host
    }
    fn features(&self) -> MgrFeatures {
        MgrFeatures { check: true, upgrade_selected: true, search: true, install: true, uninstall: true }
    }
    fn detect<'a>(&'a self, _ctx: &'a Ctx) -> BoxFuture<'a, bool> {
        Box::pin(async { cfg!(target_os = "macos") && cmd::which("brew") })
    }
    fn installed<'a>(&'a self, _ctx: &'a Ctx) -> BoxFuture<'a, Result<Vec<InstalledApp>, ApiError>> {
        Box::pin(async move { list_with(host("brew", &["list", "--versions"]), 120, &[], parse::parse_brew_versions).await })
    }
    fn check<'a>(&'a self, _ctx: &'a Ctx) -> BoxFuture<'a, Result<Vec<Update>, String>> {
        Box::pin(async {
            let _ = run(host("brew", &["update", "--quiet"]), 300).await;
            let o = run(host("brew", &["outdated", "--json=v2"]), 120).await;
            if !o.ok() {
                return Err(err_text(&o));
            }
            Ok(parse::parse_brew_outdated(&o.stdout))
        })
    }
    fn upgrade(&self, _ctx: &Ctx, ids: Option<&[String]>, _u: &[Update]) -> Result<Vec<Step>, ApiError> {
        let mut args = vec!["upgrade".to_string()];
        if let Some(ids) = ids {
            check_ids(ids)?;
            args.extend(ids.iter().cloned());
        }
        let a: Vec<&str> = args.iter().map(String::as_str).collect();
        Ok(vec![step("brew upgrade", host("brew", &a), ids.map(|i| i.to_vec()).unwrap_or_default())])
    }
    fn search<'a>(&'a self, _ctx: &'a Ctx, q: &'a str) -> BoxFuture<'a, Result<Vec<SearchHit>, ApiError>> {
        Box::pin(async move {
            let o = run(host("brew", &["search", q]), 60).await;
            Ok(parse::parse_brew_search(&o.stdout))
        })
    }
    fn install(&self, _ctx: &Ctx, id: &str, _s: Option<&str>) -> Result<Vec<Step>, ApiError> {
        check_ids(&[id.to_string()])?;
        Ok(vec![step(format!("brew install {id}"), host("brew", &["install", id]), vec![id.into()])])
    }
    fn uninstall(&self, _ctx: &Ctx, id: &str) -> Result<Vec<Step>, ApiError> {
        check_ids(&[id.to_string()])?;
        Ok(vec![step(format!("brew uninstall {id}"), host("brew", &["uninstall", id]), vec![id.into()])])
    }
}

// ---------------------------------------------------------------------------------------------
// Windows Update (COM Microsoft.Update.Session; the agent runs elevated)

pub struct WinUpdate;

const WU_SEARCH: &str = r#"
$ErrorActionPreference='Stop'
$s = New-Object -ComObject Microsoft.Update.Session
$r = $s.CreateUpdateSearcher().Search("IsInstalled=0 and IsHidden=0")
$out = @(foreach ($u in $r.Updates) {
  [pscustomobject]@{ id=[string]$u.Identity.UpdateID; title=[string]$u.Title; kb=(@($u.KBArticleIDs) -join ',');
    size=[double]$u.MaxDownloadSize; reboot=[bool]$u.RebootRequired; severity=[string]$u.MsrcSeverity;
    category=[string](@($u.Categories | Select-Object -First 1 -ExpandProperty Name) -join '') }
})
ConvertTo-Json -InputObject $out -Compress -Depth 3
"#;

fn wu_install_script(ids: Option<&[String]>) -> String {
    let filter = match ids {
        Some(ids) => format!("@({})", ids.iter().map(|i| format!("'{i}'")).collect::<Vec<_>>().join(",")),
        None => "$null".into(),
    };
    format!(
        r#"
$ErrorActionPreference='Stop'
$want = {filter}
$s = New-Object -ComObject Microsoft.Update.Session
$r = $s.CreateUpdateSearcher().Search("IsInstalled=0 and IsHidden=0")
$col = New-Object -ComObject Microsoft.Update.UpdateColl
foreach ($u in $r.Updates) {{
  if ($want -and -not ($want -contains [string]$u.Identity.UpdateID)) {{ continue }}
  if (-not $u.EulaAccepted) {{ $u.AcceptEula() }}
  [void]$col.Add($u); Write-Output "Selected: $($u.Title)"
}}
if ($col.Count -eq 0) {{ Write-Output 'Nothing to install.'; exit 0 }}
Write-Output "Downloading $($col.Count) update(s)..."
$d = $s.CreateUpdateDownloader(); $d.Updates = $col; $dr = $d.Download()
Write-Output "Download result: $($dr.ResultCode)"
$i = $s.CreateUpdateInstaller(); $i.Updates = $col
Write-Output 'Installing...'
$ir = $i.Install()
for ($k = 0; $k -lt $col.Count; $k++) {{ Write-Output ("{{0}}: {{1}}" -f $col.Item($k).Title, $ir.GetUpdateResult($k).ResultCode) }}
Write-Output "Result: $($ir.ResultCode)  RebootRequired: $($ir.RebootRequired)"
if ($ir.ResultCode -ne 2 -and $ir.ResultCode -ne 3) {{ exit 1 }}
"#
    )
}

fn ps_cmd(script: &str) -> Command {
    let wrapped = format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'; {script}");
    host("powershell.exe", &["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &wrapped])
}

impl Manager for WinUpdate {
    fn id(&self) -> &'static str {
        "winupdate"
    }
    fn name(&self) -> &'static str {
        "Windows Update"
    }
    fn side(&self) -> Side {
        Side::Host
    }
    fn features(&self) -> MgrFeatures {
        MgrFeatures { check: true, upgrade_selected: true, ..Default::default() }
    }
    fn detect<'a>(&'a self, _ctx: &'a Ctx) -> BoxFuture<'a, bool> {
        Box::pin(async { cfg!(windows) })
    }
    fn check<'a>(&'a self, _ctx: &'a Ctx) -> BoxFuture<'a, Result<Vec<Update>, String>> {
        Box::pin(async {
            let o = cmd::powershell(WU_SEARCH, Duration::from_secs(900)).await;
            if !o.ok() {
                return Err(err_text(&o));
            }
            Ok(parse::parse_winupdate_json(&o.stdout))
        })
    }
    fn upgrade(&self, _ctx: &Ctx, ids: Option<&[String]>, updates: &[Update]) -> Result<Vec<Step>, ApiError> {
        if let Some(ids) = ids {
            for i in ids {
                if !i.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
                    return Err(ApiError::bad(format!("invalid update id {i}")));
                }
            }
        }
        let pkgs = selected(ids, updates);
        Ok(vec![step("Windows Update install", ps_cmd(&wu_install_script(ids)), pkgs)])
    }
}

/// All managers for this OS (availability is detected at runtime).
pub fn all(include_unknown: bool) -> Vec<std::sync::Arc<dyn Manager>> {
    use std::sync::Arc;
    let mut v: Vec<Arc<dyn Manager>> = Vec::new();
    if cfg!(windows) {
        v.push(Arc::new(Winget { include_unknown }));
        v.push(Arc::new(WinUpdate));
        v.push(Arc::new(Apt));
        v.push(Arc::new(Rustup { side: Side::Host, id: "rustup", name: "Rustup" }));
        v.push(Arc::new(Rustup { side: Side::Linux, id: "rustup-wsl", name: "Rustup (WSL)" }));
        v.push(Arc::new(Cargo { side: Side::Host, id: "cargo", name: "Cargo" }));
        v.push(Arc::new(Cargo { side: Side::Linux, id: "cargo-wsl", name: "Cargo (WSL)" }));
        v.push(Arc::new(Node { tool: "npm", side: Side::Host, id: "npm", name: "npm (global)" }));
        v.push(Arc::new(Node { tool: "npm", side: Side::Linux, id: "npm-wsl", name: "npm (WSL)" }));
        v.push(Arc::new(Node { tool: "pnpm", side: Side::Host, id: "pnpm", name: "pnpm (global)" }));
        v.push(Arc::new(Node { tool: "pnpm", side: Side::Linux, id: "pnpm-wsl", name: "pnpm (WSL)" }));
        v.push(Arc::new(Agy { side: Side::Host, id: "agy", name: "Antigravity CLI" }));
        v.push(Arc::new(Agy { side: Side::Linux, id: "agy-wsl", name: "Antigravity CLI (WSL)" }));
    } else {
        let side = if cfg!(target_os = "macos") { Side::Host } else { Side::Linux };
        if cfg!(target_os = "macos") {
            v.push(Arc::new(Brew));
            #[cfg(target_os = "macos")]
            {
                v.push(Arc::new(crate::platform::macos::SoftwareUpdate));
                v.push(Arc::new(crate::platform::macos::Mas));
            }
        } else {
            v.push(Arc::new(Apt));
        }
        v.push(Arc::new(Rustup { side, id: "rustup", name: "Rustup" }));
        v.push(Arc::new(Cargo { side, id: "cargo", name: "Cargo" }));
        v.push(Arc::new(Node { tool: "npm", side, id: "npm", name: "npm (global)" }));
        v.push(Arc::new(Node { tool: "pnpm", side, id: "pnpm", name: "pnpm (global)" }));
        v.push(Arc::new(Agy { side, id: "agy", name: "Antigravity CLI" }));
    }
    v
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ids_and_versions() {
        assert!(valid_id("Microsoft.VCRedist.2015+.x64"));
        assert!(valid_id("@anthropic-ai/claude-code"));
        assert!(!valid_id("foo; rm -rf /"));
        assert!(!valid_id("--force"));
        assert!(newer("1.10.0", "1.9.3"));
        assert!(!newer("1.2.0", "1.2.0"));
        assert_eq!(sh_quote("a b'c"), r"'a b'\''c'");
    }
}
