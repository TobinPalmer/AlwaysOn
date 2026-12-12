//! Read-only Windows process inventory and conservative Locked In selection.
//! The caller must re-open the selected PID and verify `start_ticks` on that
//! same handle immediately before making any change.

use std::collections::{HashMap, HashSet};

use crate::locked_in_classify::{classify, Decision, Policy, ProcessFacts};

#[derive(Clone, Debug, Eq, Hash, PartialEq, serde::Deserialize, serde::Serialize)]
pub struct ProcessIdentity {
    pub pid: u32,
    /// .NET DateTime UTC ticks since 0001-01-01, matching Windows process start time.
    pub start_ticks: i64,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct Candidate {
    pub identity: ProcessIdentity,
    pub executable: String,
    pub name: String,
}

#[derive(Debug)]
pub struct Selection {
    /// All processes for which identity was obtained, for an activation baseline.
    pub identities: HashSet<ProcessIdentity>,
    pub candidates: Vec<Candidate>,
    /// Counts only; never exposes executable paths or command lines remotely.
    pub skipped: HashMap<String, usize>,
}

#[derive(serde::Deserialize)]
struct Row {
    pid: u32,
    parent_pid: Option<u32>,
    name: Option<String>,
    executable: Option<String>,
    start_ticks: Option<i64>,
    age_seconds: Option<u64>,
    same_user: Option<bool>,
    is_service: Option<bool>,
    ready: Option<bool>,
    #[serde(default)]
    has_window: Option<bool>,
    #[serde(default)]
    gpu_active: Option<bool>,
}

#[derive(serde::Deserialize)]
struct Inventory { processes: Vec<Row> }

/// First call with `activation = None` to create the baseline. Further calls
/// pass the returned identities: no later process can become a candidate.
/// Approved paths must be explicit, absolute and already reviewed. An empty
/// allowlist intentionally selects nothing. Failing OS queries exclude the
/// affected processes, and failure to enumerate services rejects the snapshot.
pub async fn capture(approved: HashSet<String>, activation: Option<HashSet<ProcessIdentity>>) -> anyhow::Result<Selection> {
    tokio::task::spawn_blocking(move || {
        let inventory = read_inventory(&approved)?;
        Ok(select(inventory, &approved, activation.as_ref()))
    }).await.map_err(|e| anyhow::anyhow!("process inventory worker failed: {e}"))?
}

/// Capture a snapshot of ready user-interface applications and their descendants.
/// This is read-only; process owners and creation times are checked on a single
/// handle by the Windows inventory helper.
pub struct TreeCapture {
    pub selection: crate::locked_in_tree::TreeSelection,
    pub owner: Option<ProcessIdentity>,
}

pub async fn capture_trees() -> anyhow::Result<TreeCapture> {
    tokio::task::spawn_blocking(|| {
        let inventory = read_tree_inventory()?;
        let windows = std::env::var("WINDIR").map_err(|_| anyhow::anyhow!("Windows directory unavailable"))?;
        let mut baseline = HashSet::new();
        let records: Vec<_> = inventory.processes.into_iter().map(|row| {
            let identity = row.start_ticks.filter(|ticks| *ticks > 0).map(|start_ticks| ProcessIdentity { pid: row.pid, start_ticks });
            if let Some(id) = &identity { baseline.insert(id.clone()); }
            let facts = ProcessFacts {
                pid: row.pid, parent_pid: row.parent_pid, name: row.name, executable: row.executable,
                age_seconds: row.age_seconds, existed_at_activation: identity.is_some(),
                same_interactive_user: row.same_user, is_service: row.is_service, ready: row.ready,
            };
            crate::locked_in_tree::TreeRecord { facts, identity, has_window: row.has_window, gpu_active: row.gpu_active.unwrap_or(false) }
        }).collect();
        let owner = baseline.iter().find(|id| id.pid == std::process::id()).cloned();
        Ok(TreeCapture { selection: crate::locked_in_tree::select_trees(&records, &baseline, &windows), owner })
    }).await.map_err(|e| anyhow::anyhow!("app tree inventory worker failed: {e}"))?
}

#[cfg(not(windows))]
fn read_tree_inventory() -> anyhow::Result<Inventory> {
    anyhow::bail!("Locked In app tree selection is available only on Windows")
}

#[cfg(windows)]
fn read_tree_inventory() -> anyhow::Result<Inventory> {
    use std::os::windows::process::CommandExt;
    let output = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", include_str!("locked_in_inventory.ps1")])
        .creation_flags(0x08000000)
        .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped()).output()?;
    if !output.status.success() { anyhow::bail!("Windows app tree inventory failed") }
    Ok(serde_json::from_slice(&output.stdout)?)
}

fn select(inventory: Inventory, approved: &HashSet<String>, activation: Option<&HashSet<ProcessIdentity>>) -> Selection {
    let mut identities = HashSet::new();
    let mut facts = Vec::with_capacity(inventory.processes.len());
    let mut rows = HashMap::new();
    for row in inventory.processes {
        let identity = row.start_ticks.filter(|ticks| *ticks > 0).map(|start_ticks| ProcessIdentity { pid: row.pid, start_ticks });
        if let Some(id) = &identity { identities.insert(id.clone()); }
        let present = identity.as_ref().is_some_and(|id| activation.is_none_or(|base| base.contains(id)));
        facts.push(ProcessFacts {
            pid: row.pid, parent_pid: row.parent_pid, name: row.name.clone(), executable: row.executable.clone(),
            age_seconds: row.age_seconds, existed_at_activation: present, same_interactive_user: row.same_user,
            is_service: row.is_service, ready: row.ready,
        });
        rows.insert(row.pid, (identity, row.name, row.executable));
    }
    let policy = Policy { approved_executables: approved.clone(), minimum_age_seconds: 60 };
    let mut candidates = Vec::new();
    let mut skipped = HashMap::new();
    for p in &facts {
        if !ancestry_is_consistent(p.pid, &facts, &rows) {
            *skipped.entry("IncompleteAncestry".to_owned()).or_insert(0) += 1;
            continue;
        }
        let decision = classify(p.pid, &facts, &policy);
        if decision == Decision::Eligible {
            if let Some((Some(identity), Some(name), Some(executable))) = rows.get(&p.pid) {
                candidates.push(Candidate { identity: identity.clone(), executable: executable.clone(), name: name.clone() });
                continue;
            }
        }
        *skipped.entry(format!("{decision:?}")).or_insert(0) += 1;
    }
    Selection { identities, candidates, skipped }
}

// A numeric parent PID alone is insufficient: it may have exited and been
// reused. Reject when parent creation time is unavailable or later than the
// child. This cannot prove the chain was never reused, so all other checks
// remain necessary and uncertain chains are excluded.
fn ancestry_is_consistent(
    pid: u32,
    facts: &[ProcessFacts],
    rows: &HashMap<u32, (Option<ProcessIdentity>, Option<String>, Option<String>)>,
) -> bool {
    let mut current = pid;
    let mut seen = HashSet::new();
    loop {
        if !seen.insert(current) { return false; }
        let Some(p) = facts.iter().find(|p| p.pid == current) else { return false };
        let Some((Some(id), _, _)) = rows.get(&current) else { return false };
        if p.name.as_deref().is_some_and(|n| n.eq_ignore_ascii_case("explorer.exe") || n.eq_ignore_ascii_case("system")) {
            return true;
        }
        let Some(parent) = p.parent_pid else { return false };
        if parent == 0 { return true; }
        let Some((Some(parent_id), _, _)) = rows.get(&parent) else { return false };
        if parent_id.start_ticks > id.start_ticks { return false; }
        current = parent;
    }
}

#[cfg(not(windows))]
fn read_inventory(_approved: &HashSet<String>) -> anyhow::Result<Inventory> {
    anyhow::bail!("Locked In process selection is available only on Windows")
}

#[cfg(windows)]
fn read_inventory(approved: &HashSet<String>) -> anyhow::Result<Inventory> {
    use std::io::Write;
    use std::process::{Command, Stdio};

    // The approved list travels through stdin as JSON, never as executable code.
    // Get-CimInstance returns every parent record, not merely selected apps.
    const SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$allowed = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$inputPaths = [Console]::In.ReadToEnd() | ConvertFrom-Json
foreach ($path in $inputPaths) { if ($path) { [void]$allowed.Add(([string]$path).Replace('/', '\').Trim()) } }
$mySid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$serviceIds = [Collections.Generic.HashSet[uint32]]::new()
foreach ($s in @(Get-CimInstance Win32_Service -ErrorAction Stop)) {
    if ($s.ProcessId -ne 0) { [void]$serviceIds.Add([uint32]$s.ProcessId) }
}
$now = [DateTime]::UtcNow
$rows = @(
  foreach ($p in @(Get-CimInstance Win32_Process -ErrorAction Stop)) {
    $start = $null; $age = $null; $same = $null; $service = $null; $ready = $null
    try {
      $process = [Diagnostics.Process]::GetProcessById([int]$p.ProcessId)
      $started = $process.StartTime.ToUniversalTime()
      # CIM timestamps are microsecond precision. Reject a changed PID or an
      # inaccessible creation time instead of joining facts from two processes.
      if ($null -eq $p.CreationDate -or [Math]::Abs(($started - $p.CreationDate.ToUniversalTime()).TotalSeconds) -gt 0.01) { throw 'identity changed' }
      $start = $started.Ticks
      $age = [Math]::Max(0, [Math]::Floor(($now - $started).TotalSeconds))
      if ($p.ExecutablePath -and $allowed.Contains(([string]$p.ExecutablePath).Replace('/', '\').Trim())) {
        $owner = Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid -ErrorAction Stop
        if ($owner.ReturnValue -eq 0 -and $owner.Sid) { $same = ($owner.Sid -eq $mySid) }
        $service = $serviceIds.Contains([uint32]$p.ProcessId)
        # Only visible-window processes get a positive readiness indication.
        # This is a heuristic, not a guarantee that startup has completed.
        $ready = ($process.MainWindowHandle -ne [IntPtr]::Zero -and $process.Responding)
      }
    } catch { $same = $null; $service = $null; $ready = $null }
    [pscustomobject]@{pid=[uint32]$p.ProcessId; parent_pid=[uint32]$p.ParentProcessId;
      name=$p.Name; executable=$p.ExecutablePath; start_ticks=$start; age_seconds=$age;
      same_user=$same; is_service=$service; ready=$ready}
  }
)
@{processes=$rows} | ConvertTo-Json -Depth 5 -Compress
"#;
    let mut child = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", SCRIPT])
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .spawn()?;
    let input = serde_json::to_vec(&approved.iter().collect::<Vec<_>>())?;
    child.stdin.take().ok_or_else(|| anyhow::anyhow!("inventory stdin unavailable"))?.write_all(&input)?;
    let output = child.wait_with_output()?;
    if !output.status.success() { anyhow::bail!("Windows process inventory failed") }
    Ok(serde_json::from_slice(&output.stdout)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(pid: u32, parent_pid: u32, name: &str, path: &str, ticks: i64) -> Row {
        Row { pid, parent_pid: Some(parent_pid), name: Some(name.into()), executable: Some(path.into()),
            start_ticks: Some(ticks), age_seconds: Some(120), same_user: Some(true), is_service: Some(false), ready: Some(true), has_window: Some(true), gpu_active: Some(false) }
    }
    fn inventory() -> Inventory {
        Inventory { processes: vec![row(1, 0, "explorer.exe", "C:\\Windows\\explorer.exe", 1),
            row(2, 1, "editor.exe", "C:\\Apps\\editor.exe", 2),
            row(3, 1, "Pearl Wallet.exe", "C:\\Apps\\Pearl Wallet\\Pearl Wallet.exe", 3),
            row(4, 3, "oyster-windows-x64.exe", "C:\\Apps\\oyster.exe", 4)] }
    }
    fn approved() -> HashSet<String> { ["C:\\Apps\\editor.exe".into(), "C:\\Apps\\oyster.exe".into()].into_iter().collect() }
    #[test] fn selects_only_approved_ready_app_and_preserves_identity() {
        let s = select(inventory(), &approved(), None);
        assert_eq!(s.candidates.len(), 1);
        assert_eq!(s.candidates[0].identity, ProcessIdentity { pid: 2, start_ticks: 2 });
        assert_eq!(s.skipped.get("Protected"), Some(&3));
    }
    #[test] fn excludes_new_and_reused_pids() {
        let baseline = select(inventory(), &approved(), None).identities;
        let mut next = inventory(); next.processes[1].start_ticks = Some(200);
        assert!(select(next, &approved(), Some(&baseline)).candidates.is_empty());
    }
    #[test] fn skips_failed_readiness_and_unapproved_paths() {
        let mut i = inventory(); i.processes[1].ready = None;
        assert!(select(i, &approved(), None).candidates.is_empty());
        assert!(select(inventory(), &HashSet::new(), None).candidates.is_empty());
    }
    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "read-only inspection of the local Windows process inventory"]
    async fn live_tree_inventory_is_read_only() {
        let result = capture_trees().await.expect("Windows inventory should be readable");
        assert!(result.owner.is_some(), "agent process identity should be available");
        let members: usize = result.selection.groups.iter().map(|g| g.members.len()).sum();
        assert!(result.selection.groups.iter().all(|g| g.members.first() == Some(&g.root)));
        eprintln!("Eligible app trees: {}; processes: {}; skipped categories: {:?}", result.selection.groups.len(), members, result.selection.skipped);
    }
    #[test] fn rejects_reused_or_inaccessible_parent_identity() {
        let mut i = inventory(); i.processes[0].start_ticks = Some(999);
        assert!(select(i, &approved(), None).candidates.is_empty());
        let mut i = inventory(); i.processes[0].start_ticks = None;
        assert!(select(i, &approved(), None).candidates.is_empty());
    }
}
