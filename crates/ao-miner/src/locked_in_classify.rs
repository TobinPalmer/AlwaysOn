//! Conservative, side-effect-free eligibility checks for Locked In mode.
//!
//! This classifies only; it never suspends or changes a process. A successful
//! result is not a guarantee that an application is safe to pause. Callers
//! must also retain the process handle, check its identity immediately before
//! acting, and provide a recovery mechanism.

use std::collections::{HashMap, HashSet};

/// Facts gathered from one consistent process snapshot. Unknown facts must be
/// represented by `None`, not inferred from an unavailable OS query.
#[derive(Clone, Debug)]
pub struct ProcessFacts {
    pub pid: u32,
    pub parent_pid: Option<u32>,
    pub name: Option<String>,
    pub executable: Option<String>,
    pub age_seconds: Option<u64>,
    pub existed_at_activation: bool,
    pub same_interactive_user: Option<bool>,
    pub is_service: Option<bool>,
    /// A positive readiness check, supplied by the platform integration. This
    /// is only a heuristic and must not be inferred from age alone.
    pub ready: Option<bool>,
}

/// Only explicitly approved executable paths may be selected. The integrator
/// owns this list and should leave it empty until applications are reviewed.
pub struct Policy {
    pub approved_executables: HashSet<String>,
    pub minimum_age_seconds: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision {
    Eligible,
    Protected,
    StartedAfterActivation,
    TooYoungOrUnknownAge,
    UnknownOrUnapprovedExecutable,
    WrongOrUnknownUser,
    ServiceOrUnknown,
    NotReadyOrUnknown,
    IncompleteAncestry,
}

/// Normalize an absolute Windows executable path for exact, case-insensitive
/// comparison. Resolve aliases/canonical paths in the caller before approval;
/// this function intentionally does not perform filesystem I/O.
pub fn normalize_path(path: &str) -> String {
    path.trim().replace('/', "\\").to_lowercase()
}

fn name(p: &ProcessFacts) -> String {
    p.name.as_deref().unwrap_or("").trim().to_lowercase()
}

// Names here protect the entire descendant tree. WSL and WezTerm are kept
// intact because BzMiner may be hosted inside WSL and attached to a terminal.
fn protects_tree(p: &ProcessFacts) -> bool {
    let n = name(p);
    let path = p.executable.as_deref().map(normalize_path).unwrap_or_default();
    matches!(n.as_str(),
        "pearl wallet.exe" | "oyster-windows-x64.exe" | "bzminer.exe" | "bzminer" |
        "wsl.exe" | "wslhost.exe" | "wslservice.exe" | "vmmemwsl" | "msrdc.exe" |
        "wezterm-gui.exe" | "wezterm.exe" | "alwayson.exe" | "zebar.exe" |
        "airpodsstatus.exe" | "ghelper.exe" | "ashotplugctrl.exe" | "asmonitorcontrol.exe" |
        "nvcontainer.exe" | "radeonsoftware.exe" | "cncmd.exe" |
        "glazewm.exe" | "glazewm-watcher.exe" | "kanata.exe" | "kanata-cli-cmd.exe" | "windhawk.exe" |
        "powertoys.exe" | "powertoys.alwaysontop.exe" | "powertoys.awake.exe" | "powertoys.keyboardmanagerengine.exe" |
        "openconsole.exe" | "conhost.exe" |
        "rustdesk.exe" | "openvpn.exe" | "openvpnserv.exe" |
        "wireguard.exe" | "tailscale.exe" | "tailscaled.exe" | "tailscale-ipn.exe" | "cyberghost.exe" | "wghelper.exe" | "vpnagent.exe" | "services.exe" |
        "t3 code (beta).exe" | "t3 code.exe" | "t3-resource-monitor.exe" | "agy.exe" | "cloudflared.exe" | "codex.exe" | "codex"
    ) || n.contains("vpn") || n.contains("tailscale") || path.contains("\\pearl wallet\\")
        || path.contains("\\tailscale\\") || path.contains("\\cyberghost") || path.contains("\\rustdesk\\")
}

// Protect these individual processes without protecting all of their
// descendants: Explorer is often the parent of ordinary user applications.
fn protects_self(p: &ProcessFacts) -> bool {
    matches!(name(p).as_str(),
        "explorer.exe" | "dwm.exe" | "csrss.exe" | "wininit.exe" | "winlogon.exe" |
        "services.exe" | "svchost.exe" | "lsass.exe" | "system" | "system idle process" |
        "sihost.exe" | "shellexperiencehost.exe" | "startmenuexperiencehost.exe" |
        "textinputhost.exe" | "msedgewebview2.exe"
    )
}

/// Classify one process against a complete process snapshot. PID entries must
/// be unique and freshly collected. Parent chains which cannot be established
/// are rejected, including cycles. A path on the allowlist is insufficient to
/// override any protected-process or unknown-fact check.
pub fn classify(pid: u32, snapshot: &[ProcessFacts], policy: &Policy) -> Decision {
    let mut by_pid = HashMap::new();
    for p in snapshot {
        if by_pid.insert(p.pid, p).is_some() {
            return Decision::IncompleteAncestry;
        }
    }
    let Some(p) = by_pid.get(&pid).copied() else { return Decision::IncompleteAncestry };
    if protects_self(p) { return Decision::Protected; }

    // A protected component can itself be a child of a desktop application.
    // Do not pause its live ancestors: they may own handles or IPC the wallet,
    // miner or recovery path needs. Explorer/services are ancestry boundaries,
    // otherwise every GUI app would be covered by the shared shell.
    for protected in snapshot.iter().filter(|q| protects_tree(q)) {
        let mut ancestor = protected;
        let mut seen = HashSet::new();
        loop {
            if !seen.insert(ancestor.pid) { break; }
            if ancestor.pid == p.pid { return Decision::Protected; }
            if matches!(name(ancestor).as_str(), "explorer.exe" | "services.exe" | "system") { break; }
            match ancestor.parent_pid.and_then(|id| by_pid.get(&id).copied()) {
                Some(parent) => ancestor = parent,
                None => break,
            }
        }
    }

    let mut seen = HashSet::new();
    let mut current = p;
    loop {
        if !seen.insert(current.pid) { return Decision::IncompleteAncestry; }
        if protects_tree(current) { return Decision::Protected; }
        if current.name.as_deref().is_none_or(|s| s.trim().is_empty()) {
            return Decision::IncompleteAncestry;
        }
        // The shell is a known ancestry boundary, not a protected tree.
        if matches!(name(current).as_str(), "explorer.exe" | "system") {
            break;
        }
        if current.pid != pid && current.executable.as_deref().is_none_or(|s| s.trim().is_empty()) {
            return Decision::IncompleteAncestry;
        }
        match current.parent_pid {
            Some(0) => break,
            Some(parent) => match by_pid.get(&parent) {
                Some(next) => current = next,
                None => return Decision::IncompleteAncestry,
            },
            None => return Decision::IncompleteAncestry,
        }
    }
    if !p.existed_at_activation { return Decision::StartedAfterActivation; }
    if !p.age_seconds.is_some_and(|age| age >= policy.minimum_age_seconds.max(60)) {
        return Decision::TooYoungOrUnknownAge;
    }
    let Some(path) = p.executable.as_deref().filter(|s| !s.trim().is_empty()) else {
        return Decision::UnknownOrUnapprovedExecutable;
    };
    let path = normalize_path(path);
    if p.name.as_deref().is_none_or(|s| s.trim().is_empty())
        || !policy.approved_executables.iter().any(|x| normalize_path(x) == path)
    {
        return Decision::UnknownOrUnapprovedExecutable;
    }
    if p.same_interactive_user != Some(true) { return Decision::WrongOrUnknownUser; }
    if p.is_service != Some(false) { return Decision::ServiceOrUnknown; }
    if p.ready != Some(true) { return Decision::NotReadyOrUnknown; }
    Decision::Eligible
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts(pid: u32, parent: u32, name: &str, path: &str) -> ProcessFacts {
        ProcessFacts { pid, parent_pid: Some(parent), name: Some(name.into()), executable: Some(path.into()),
            age_seconds: Some(120), existed_at_activation: true, same_interactive_user: Some(true),
            is_service: Some(false), ready: Some(true) }
    }
    fn setup() -> (Vec<ProcessFacts>, Policy) {
        let processes = vec![facts(1, 0, "explorer.exe", "C:\\Windows\\explorer.exe"),
            facts(2, 1, "editor.exe", "C:\\Apps\\editor.exe")];
        let policy = Policy { approved_executables: ["c:/apps/editor.exe".into()].into_iter().collect(), minimum_age_seconds: 60 };
        (processes, policy)
    }
    #[test] fn accepts_only_explicitly_approved_mature_ready_app() {
        let (s, p) = setup(); assert_eq!(classify(2, &s, &p), Decision::Eligible);
    }
    #[test] fn protects_wallet_descendants_even_when_approved() {
        let (mut s, mut p) = setup();
        s.push(facts(3, 1, "Pearl Wallet.exe", "C:\\Apps\\Pearl Wallet\\Pearl Wallet.exe"));
        s.push(facts(4, 3, "oyster-windows-x64.exe", "C:\\Apps\\oyster.exe"));
        p.approved_executables.insert("C:\\Apps\\oyster.exe".into());
        assert_eq!(classify(4, &s, &p), Decision::Protected);
    }
    #[test] fn protects_ancestors_of_wallet_and_recovery_components() {
        let (mut s, p) = setup();
        s.push(facts(3, 2, "Pearl Wallet.exe", "C:\\Apps\\Pearl Wallet\\Pearl Wallet.exe"));
        assert_eq!(classify(2, &s, &p), Decision::Protected);
        s.pop();
        s.push(facts(4, 2, "T3 Code (Beta).exe", "C:\\Apps\\T3 Code.exe"));
        assert_eq!(classify(2, &s, &p), Decision::Protected);
    }
    #[test] fn protects_control_and_mining_trees() {
        for n in ["wsl.exe", "wezterm-gui.exe", "alwayson.exe", "zebar.exe", "GHelper.exe", "rustdesk.exe", "openvpn.exe", "bzminer.exe", "tailscale.exe", "tailscaled.exe", "tailscale-ipn.exe"] {
            let (mut s, p) = setup(); s[1].name = Some(n.into()); assert_eq!(classify(2, &s, &p), Decision::Protected, "{n}");
        }
        let (mut s, p) = setup();
        s[1].name = Some("helper.exe".into());
        s[1].executable = Some(r"C:\Program Files\Tailscale\helper.exe".into());
        assert_eq!(classify(2, &s, &p), Decision::Protected);
    }
    #[test] fn rejects_new_young_unknown_service_and_unready() {
        let (s, p) = setup();
        let mut x = s.clone(); x[1].existed_at_activation = false; assert_eq!(classify(2, &x, &p), Decision::StartedAfterActivation);
        let mut x = s.clone(); x[1].age_seconds = None; assert_eq!(classify(2, &x, &p), Decision::TooYoungOrUnknownAge);
        let mut x = s.clone(); x[1].age_seconds = Some(59); assert_eq!(classify(2, &x, &p), Decision::TooYoungOrUnknownAge);
        let mut x = s.clone(); x[1].executable = None; assert_eq!(classify(2, &x, &p), Decision::UnknownOrUnapprovedExecutable);
        let mut x = s.clone(); x[1].same_interactive_user = None; assert_eq!(classify(2, &x, &p), Decision::WrongOrUnknownUser);
        let mut x = s.clone(); x[1].is_service = None; assert_eq!(classify(2, &x, &p), Decision::ServiceOrUnknown);
        let mut x = s.clone(); x[1].is_service = Some(true); assert_eq!(classify(2, &x, &p), Decision::ServiceOrUnknown);
        let mut x = s.clone(); x[1].ready = None; assert_eq!(classify(2, &x, &p), Decision::NotReadyOrUnknown);
        let mut x = s.clone(); x[1].ready = Some(false); assert_eq!(classify(2, &x, &p), Decision::NotReadyOrUnknown);
    }
    #[test] fn rejects_incomplete_or_cyclic_ancestry_and_duplicate_ids() {
        let (s, p) = setup();
        let mut x = s.clone(); x[1].parent_pid = Some(999); assert_eq!(classify(2, &x, &p), Decision::IncompleteAncestry);
        let mut x = s.clone(); x[1].parent_pid = Some(2); assert_eq!(classify(2, &x, &p), Decision::IncompleteAncestry);
        let mut x = s.clone(); x.push(x[1].clone()); assert_eq!(classify(2, &x, &p), Decision::IncompleteAncestry);
    }
}
