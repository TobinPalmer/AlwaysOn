//! Optional Windows process pauses for mining. Handles release pauses if the worker exits.
use std::{path::{Path, PathBuf}, sync::{Arc, OnceLock}};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;
use ao_core::{ApiError, ApiResult};
use crate::{locked_in_snapshot, supervisor::Miner};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Status {
    pub active: bool,
    #[serde(default)]
    pub pending: bool,
    pub affected: usize,
    #[serde(default)]
    pub app_groups: usize,
    #[serde(default)]
    pub skipped_trees: usize,
    #[serde(default)]
    pub gpu_maximized: bool,
    pub errors: Vec<String>,
    pub can_enable: bool,
}

#[derive(Default)]
struct Inner {
    status: Status,
    worker: Option<std::process::Child>,
    initialized: bool,
    preparing: bool,
    generation: u64,
}
pub struct Controller { dir: PathBuf, inner: Mutex<Inner> }
static CONTROLLER: OnceLock<Arc<Controller>> = OnceLock::new();

fn mining(m: &Miner) -> bool { m.status().get("state").and_then(|s| s.as_str()) == Some("mining") }

pub fn init(m: Arc<Miner>) {
    let c = Arc::new(Controller { dir: m.dir.join("locked-in"), inner: Mutex::new(Inner::default()) });
    if CONTROLLER.set(c.clone()).is_err() { return; }
    tokio::spawn(async move {
        if let Err(e) = c.initialize().await {
            let mut inner = c.inner.lock().await;
            inner.status.errors = vec![e.to_string()];
            tracing::warn!("Locked In initialization failed: {e}");
            return;
        }
        loop {
            c.tick(&m).await;
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        }
    });
}

pub async fn status(m: &Miner) -> Status {
    match CONTROLLER.get() {
        Some(c) => { let inner = c.inner.lock().await; let mut s = inner.status.clone(); s.can_enable = inner.initialized && mining(m) && !s.active && !inner.preparing && inner.worker.is_none() && !recovery_pending(&c.dir); s }
        None => Status { errors: vec!["Locked In is unavailable".into()], ..Status::default() },
    }
}

pub async fn set(_m: &Miner, enabled: bool) -> ApiResult<Status> {
    let controller = CONTROLLER.get().cloned().ok_or_else(|| ApiError::Conflict("Locked In is unavailable".into()))?;
    let miner = crate::global().ok_or_else(|| ApiError::Conflict("Miner is unavailable".into()))?;
    // Dropping an HTTP request must not cancel a partially-applied operation.
    // Tokio keeps the task running if its JoinHandle is dropped on disconnect.
    tokio::spawn(async move {
        let result = controller.set(&miner, enabled).await;
        if let Err(e) = &result {
            if e.to_string().contains("Locked In request canceled") { return result; }
            let mut inner = controller.inner.lock().await;
            inner.status.errors = vec![e.to_string()];
            let _ = controller.write_status(&inner.status);
        }
        result
    }).await.map_err(ApiError::internal)?
}

impl Controller {
    async fn initialize(&self) -> anyhow::Result<()> {
        secure_directory(&self.dir)?;
        // Never replay an IPC request from a previous agent run.
        remove_if_exists(&self.dir.join("desktop-request.json"))?;
        remove_if_exists(&self.dir.join("desktop-processing.json"))?;
        remove_if_exists(&self.dir.join("desktop-miner-request.json"))?;
        remove_if_exists(&self.dir.join("desktop-miner-processing.json"))?;
        remove_if_exists(&self.dir.join("active"))?;
        std::fs::write(self.dir.join("locked_in_worker.ps1"), include_str!("locked_in_worker.ps1"))?;
        std::fs::write(self.dir.join("locked_in_state_change.cs"), include_str!("locked_in_state_change.cs"))?;
        // A worker killed unexpectedly may have left priority changes behind.
        // Always wait for the previous worker's mutex, even if its journal has
        // not yet appeared. This prevents a fast restart from racing recovery.
        write_json(&self.dir.join("request.json"), &Vec::<locked_in_snapshot::ProcessIdentity>::new())?;
        let mut recovery = spawn_worker(&self.dir, std::process::id(), 0)?;
        let ok = tokio::task::spawn_blocking(move || recovery.wait()).await??.success();
        if !ok || recovery_pending(&self.dir) { anyhow::bail!("Previous priority or GPU restoration did not complete") }
        let mut inner = self.inner.lock().await;
        inner.initialized = true;
        inner.status = Status::default();
        self.write_status(&inner.status)?;
        Ok(())
    }

    async fn set(&self, m: &Miner, enabled: bool) -> ApiResult<Status> {
        let ticket = {
            let mut inner = self.inner.lock().await;
            if !inner.initialized { return Err(ApiError::Conflict("Locked In is not ready".into())); }
            if !enabled {
                inner.generation = inner.generation.wrapping_add(1);
                inner.preparing = false;
                inner.status.pending = false;
                if let Err(e) = self.stop_locked(&mut inner).await {
                    // A worker still releasing handles must remain visibly on;
                    // do not permit another activation until it has exited.
                    inner.status.active = true;
                    inner.status.errors = vec![e.to_string()];
                    let _ = self.write_status(&inner.status);
                    return Err(ApiError::internal(e));
                }
                inner.status.can_enable = mining(m);
                let _ = self.write_status(&inner.status);
                return Ok(inner.status.clone());
            }
            if inner.status.active { return Ok(inner.status.clone()); }
            if inner.preparing { return Err(ApiError::Conflict("Locked In is already preparing".into())); }
            if inner.worker.is_some() || recovery_pending(&self.dir) { return Err(ApiError::Conflict("Locked In is still restoring previous changes".into())); }
            if !mining(m) { return Err(ApiError::Conflict("Start mining before enabling Locked In".into())); }
            inner.generation = inner.generation.wrapping_add(1);
            inner.preparing = true;
            inner.status.pending = true;
            inner.status.can_enable = false;
            inner.status.errors.clear();
            let _ = self.write_status(&inner.status);
            inner.generation
        };

        // No controller mutex is held while inventory runs. Stopping mining or
        // turning the switch off invalidates this generation immediately.
        let captured = tokio::time::timeout(std::time::Duration::from_secs(45), locked_in_snapshot::capture_trees()).await;
        let mut inner = self.inner.lock().await;
        if inner.generation != ticket || !inner.preparing {
            return Err(ApiError::Conflict("Locked In request canceled".into()));
        }
        let captured = match captured {
            Ok(Ok(c)) => c,
            Ok(Err(e)) => { inner.preparing = false; inner.status.pending = false; return Err(ApiError::internal(e)); }
            Err(_) => { inner.preparing = false; inner.status.pending = false; return Err(ApiError::Conflict("Application inventory timed out".into())); }
        };
        if !mining(m) {
            inner.preparing = false; inner.status.pending = false;
            return Err(ApiError::Conflict("Mining stopped while checking applications".into()));
        }
        let owner = match captured.owner {
            Some(id) => id,
            None => { inner.preparing = false; inner.status.pending = false; return Err(ApiError::Conflict("Cannot identify the AlwaysOn agent process".into())); }
        };
        let app_groups = captured.selection.groups.len();
        let no_apps = app_groups == 0;
        let skipped: usize = captured.selection.skipped.values().sum();
        let targets: Vec<WorkerTarget> = captured.selection.groups.into_iter().flat_map(|group| {
            let group_id = group.root.pid;
            group.members.into_iter().map(move |id| WorkerTarget { pid: id.pid, start_ticks: id.start_ticks, group_id })
        }).collect();
        let setup = (|| -> anyhow::Result<std::process::Child> {
            write_json(&self.dir.join("request.json"), &targets)?;
            remove_if_exists(&self.dir.join("status.json"))?;
            std::fs::write(self.dir.join("active"), b"1")?;
            spawn_worker(&self.dir, owner.pid, owner.start_ticks)
        })();
        match setup {
            Ok(child) => inner.worker = Some(child),
            Err(e) => {
                let _ = remove_if_exists(&self.dir.join("active"));
                inner.preparing = false; inner.status.pending = false;
                return Err(ApiError::internal(e));
            }
        }
        drop(inner);

        // Group verification can take time. Keep off/stop and status requests
        // responsive instead of holding the controller mutex while it runs.
        for _ in 0..600 {
            let mut inner = self.inner.lock().await;
            if inner.generation != ticket || !inner.preparing {
                return Err(ApiError::Conflict("Locked In request canceled".into()));
            }
            if !mining(m) {
                inner.preparing = false; inner.status.pending = false;
                self.stop_after_failure(&mut inner).await;
                return Err(ApiError::Conflict("Mining stopped while preparing Locked In".into()));
            }
            if let Some(mut applied) = read_worker_status(&self.dir) {
                if !applied.active || (applied.affected == 0 && !applied.gpu_maximized) {
                    let detail = if applied.errors.is_empty() { "no eligible apps or supported GPU limit".to_string() } else { applied.errors.join("; ") };
                    inner.preparing = false; inner.status.pending = false;
                    self.stop_after_failure(&mut inner).await;
                    return Err(ApiError::Conflict(format!("Locked In could not start: {detail}")));
                }
                applied.can_enable = false; applied.pending = false;
                applied.app_groups = app_groups; applied.skipped_trees = skipped;
                if no_apps { applied.errors.push(format!("No eligible application trees were changed ({skipped} skipped)")); }
                inner.preparing = false; inner.status = applied;
                let _ = self.write_status(&inner.status);
                return Ok(inner.status.clone());
            }
            if inner.worker.as_mut().and_then(|c| c.try_wait().ok()).flatten().is_some() {
                inner.preparing = false; inner.status.pending = false;
                self.stop_after_failure(&mut inner).await;
                return Err(ApiError::Conflict("Locked In worker exited during preparation".into()));
            }
            drop(inner);
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        let mut inner = self.inner.lock().await;
        if inner.generation != ticket || !inner.preparing { return Err(ApiError::Conflict("Locked In request canceled".into())); }
        inner.preparing = false; inner.status.pending = false;
        self.stop_after_failure(&mut inner).await;
        Err(ApiError::Conflict("Locked In worker timed out during preparation".into()))
    }

    async fn stop_after_failure(&self, inner: &mut Inner) {
        if let Err(e) = self.stop_locked(inner).await {
            inner.status.active = true;
            inner.status.errors.push(e.to_string());
        }
    }

    async fn stop_locked(&self, inner: &mut Inner) -> anyhow::Result<()> {
        remove_if_exists(&self.dir.join("active"))?;
        if let Some(mut child) = inner.worker.take() {
            let mut finished = false;
            for _ in 0..100 {
                if child.try_wait()?.is_some() { finished = true; break; }
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            }
            if !finished { inner.worker = Some(child); anyhow::bail!("Waiting for paused apps to resume") }
        }
        if let Some(s) = read_worker_status(&self.dir) { inner.status = s; }
        if recovery_pending(&self.dir) {
            write_json(&self.dir.join("request.json"), &Vec::<locked_in_snapshot::ProcessIdentity>::new())?;
            let mut recovery = spawn_worker(&self.dir, std::process::id(), 0)?;
            let ok = tokio::task::spawn_blocking(move || recovery.wait()).await??.success();
            if !ok || recovery_pending(&self.dir) {
                anyhow::bail!("Some Locked In settings could not be restored; recovery is pending");
            }
            if let Some(s) = read_worker_status(&self.dir) { inner.status = s; }
        }
        inner.status.active = false;
        inner.status.pending = false;
        inner.status.affected = 0;
        inner.status.app_groups = 0;
        inner.status.skipped_trees = 0;
        inner.status.gpu_maximized = false;
        Ok(())
    }

    async fn tick(self: &Arc<Self>, m: &Arc<Miner>) {
        {
            let mut inner = self.inner.lock().await;
            if (inner.status.active || inner.preparing) && !mining(m) {
                inner.generation = inner.generation.wrapping_add(1);
                inner.preparing = false;
                inner.status.pending = false;
                if let Err(e) = self.stop_locked(&mut inner).await {
                    inner.status.active = true;
                    inner.status.errors.push(e.to_string());
                }
            }
            if !inner.preparing {
            if let Some(worker) = inner.worker.as_mut() {
                if worker.try_wait().ok().flatten().is_some() {
                    inner.worker = None;
                    if let Err(e) = self.stop_locked(&mut inner).await {
                        inner.status.active = true;
                        inner.status.errors.push(e.to_string());
                    }
                }
            }
            }
            inner.status.can_enable = mining(m) && !inner.status.active && !inner.preparing && inner.worker.is_none() && !recovery_pending(&self.dir);
            let _ = self.write_status(&inner.status);
        }
        let _ = write_json(&self.dir.join("miner-status.json"), &m.compat_status());
        let miner_req = self.dir.join("desktop-miner-request.json");
        let miner_proc = self.dir.join("desktop-miner-processing.json");
        if std::fs::rename(&miner_req, &miner_proc).is_ok() {
            let action = std::fs::read_to_string(&miner_proc).ok().and_then(|s| parse_miner_request(&s));
            let _ = remove_if_exists(&miner_proc);
            let miner = m.clone();
            tokio::spawn(async move {
                let res = match action.as_deref() {
                    Some("start") => miner.start(None).await.map(|_| ()),
                    Some("stop") => miner.stop(None).await.map(|_| ()),
                    Some("restart") => miner.restart(None).await.map(|_| ()),
                    _ => Err(ApiError::bad("Invalid desktop miner request")),
                };
                if let Err(e) = res {
                    tracing::warn!("Desktop miner action failed: {e}");
                }
            });
        }
        let request = self.dir.join("desktop-request.json");
        let processing = self.dir.join("desktop-processing.json");
        if std::fs::rename(&request, &processing).is_ok() {
            let enabled = std::fs::read_to_string(&processing).ok().and_then(|s| parse_request(&s));
            let _ = remove_if_exists(&processing);
            let controller = self.clone();
            let miner = m.clone();
            tokio::spawn(async move {
                let result = match enabled { Some(b) => controller.set(&miner, b).await.map(|_| ()), None => Err(ApiError::bad("Invalid desktop request")) };
                if let Err(e) = result {
                    if e.to_string().contains("Locked In request canceled") { return; }
                    let mut inner = controller.inner.lock().await;
                    inner.status.errors = vec![e.to_string()];
                    let _ = controller.write_status(&inner.status);
                }
            });
        }
    }

    fn write_status(&self, status: &Status) -> anyhow::Result<()> { write_json(&self.dir.join("controller-status.json"), status) }
}

#[derive(Serialize)]
struct WorkerTarget { pid: u32, start_ticks: i64, group_id: u32 }

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request { enabled: bool }
fn parse_request(text: &str) -> Option<bool> { serde_json::from_str::<Request>(text.trim_start_matches('\u{feff}')).ok().map(|r| r.enabled) }

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MinerRequest { action: String }
fn parse_miner_request(text: &str) -> Option<String> { serde_json::from_str::<MinerRequest>(text.trim_start_matches('\u{feff}')).ok().map(|r| r.action) }

fn write_json(path: &Path, value: &impl Serialize) -> anyhow::Result<()> {
    let temp = path.with_extension("tmp");
    std::fs::write(&temp, serde_json::to_vec(value)?)?;
    // Windows rename does not replace an existing destination.
    if path.exists() { std::fs::remove_file(path)?; }
    std::fs::rename(temp, path)?;
    Ok(())
}
fn remove_if_exists(path: &Path) -> anyhow::Result<()> {
    match std::fs::remove_file(path) { Ok(()) => Ok(()), Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()), Err(e) => Err(e.into()) }
}
fn recovery_pending(dir: &Path) -> bool { dir.join("journal.json").exists() || dir.join("gpu-journal.json").exists() }
fn read_worker_status(dir: &Path) -> Option<Status> {
    let text = std::fs::read_to_string(dir.join("status.json")).ok()?;
    // PowerShell 5.1 writes a UTF-8 BOM. Worker output lacks can_enable.
    #[derive(Deserialize)] struct WorkerStatus { active: bool, affected: usize, #[serde(default)] gpu_maximized: bool, errors: Vec<String> }
    let s: WorkerStatus = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
    Some(Status { active: s.active, pending: false, affected: s.affected, app_groups: 0, skipped_trees: 0, gpu_maximized: s.gpu_maximized, errors: s.errors, can_enable: false })
}

#[cfg(not(windows))]
fn secure_directory(_: &Path) -> anyhow::Result<()> { anyhow::bail!("Locked In is available only on Windows") }
#[cfg(not(windows))]
fn spawn_worker(_: &Path, _: u32, _: i64) -> anyhow::Result<std::process::Child> { anyhow::bail!("Locked In is available only on Windows") }

#[cfg(windows)]
fn secure_directory(dir: &Path) -> anyhow::Result<()> {
    use std::os::windows::process::CommandExt;
    std::fs::create_dir_all(dir)?;
    // Remove inherited ACEs and grant access only to the current user SID.
    // Refuse reparse points and verify the effective explicit DACL after setting.
    const SCRIPT: &str = r#"$ErrorActionPreference='Stop'; $d=$env:AO_LOCKED_IN_DIR; $item=Get-Item -LiteralPath $d -Force; if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'reparse point' }; $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User; $acl=New-Object Security.AccessControl.DirectorySecurity; $acl.SetOwner($sid); $acl.SetAccessRuleProtection($true,$false); $rule=New-Object Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'); $acl.AddAccessRule($rule); Set-Acl -LiteralPath $d -AclObject $acl; $check=Get-Acl -LiteralPath $d; $rules=@($check.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])); if (!$check.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid.Value -or $rules[0].AccessControlType -ne 'Allow' -or ($rules[0].FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -ne [Security.AccessControl.FileSystemRights]::FullControl) { throw 'untrusted directory ACL' }"#;
    let out = std::process::Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command", SCRIPT])
        .env("AO_LOCKED_IN_DIR", dir).creation_flags(0x08000000).output()?;
    if !out.status.success() { anyhow::bail!("Could not secure Locked In IPC directory") }
    Ok(())
}
#[cfg(windows)]
fn spawn_worker(dir: &Path, owner: u32, start: i64) -> anyhow::Result<std::process::Child> {
    use std::os::windows::process::CommandExt;
    Ok(std::process::Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"])
        .arg(dir.join("locked_in_worker.ps1")).arg("-Directory").arg(dir).arg("-OwnerPid").arg(owner.to_string())
        .arg("-OwnerStartTicks").arg(start.to_string()).creation_flags(0x08000000)
        .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn disabling_cancels_preparation_without_waiting_for_inventory() {
        let dir = std::env::temp_dir().join(format!("alwayson-cancel-{}-{}", std::process::id(), ao_core::now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        let ctx = ao_core::Ctx::new(ao_core::paths::Paths { data: dir.clone() });
        let miner = Miner::new(ctx);
        let controller = Controller { dir: dir.join("locked"), inner: Mutex::new(Inner::default()) };
        std::fs::create_dir_all(&controller.dir).unwrap();
        std::fs::write(controller.dir.join("active"), b"1").unwrap();
        {
            let mut state = controller.inner.lock().await;
            state.initialized = true;
            state.preparing = true;
            state.generation = 41;
            state.status.pending = true;
        }
        let status = tokio::time::timeout(std::time::Duration::from_secs(2), controller.set(&miner, false)).await.unwrap().unwrap();
        let state = controller.inner.lock().await;
        assert_eq!(state.generation, 42);
        assert!(!state.preparing && !status.pending && !status.active);
        assert!(!controller.dir.join("active").exists());
    }

    #[test]
    fn desktop_request_accepts_bom_but_rejects_unknown_fields() {
        assert_eq!(parse_request("\u{feff}{\"enabled\":true}"), Some(true));
        assert_eq!(parse_request("{\"enabled\":false}"), Some(false));
        assert_eq!(parse_request("{\"enabled\":true,\"extra\":1}"), None);
    }
    #[test]
    fn worker_status_parses_powershell_bom() {
        let dir = std::env::temp_dir().join(format!("alwayson-lock-test-{}-{}", std::process::id(), ao_core::now_ms()));
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("status.json"), "\u{feff}{\"active\":true,\"affected\":2,\"errors\":[]}").unwrap();
        let s = read_worker_status(&dir).unwrap();
        assert!(s.active); assert_eq!(s.affected, 2); assert!(s.errors.is_empty());
        assert!(!recovery_pending(&dir));
        std::fs::write(dir.join("gpu-journal.json"), b"{}").unwrap();
        assert!(recovery_pending(&dir));
        std::fs::remove_file(dir.join("gpu-journal.json")).unwrap();
        std::fs::remove_file(dir.join("status.json")).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
