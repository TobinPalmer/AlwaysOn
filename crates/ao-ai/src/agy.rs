//! Thin wrapper around the Antigravity CLI (`agy`): locating it, building sandboxed command lines,
//! listing models and reading quota.
//!
//! On a Windows host agy lives in WSL and is reached through `ao_core::cmd::linux_command`
//! (`wsl.exe -d Ubuntu --exec …`). On Linux/macOS it runs natively. Every invocation goes through
//! `sh -c 'mkdir -p "$0" && cd "$0" && exec "$@"' <workdir> agy …` so it starts in an empty scratch
//! directory (no repo → no GEMINI.md/AGENTS.md rules, nothing to edit) on every platform.
use ao_core::{cmd, Ctx};
use parking_lot::RwLock;
use serde::Serialize;
use serde_json::{json, Value};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use crate::config::AiConfig;

/// Shell wrapper: `$0` = workdir, `$@` = program + args.
const CD_EXEC: &str = "mkdir -p \"$0\" && cd \"$0\" && exec \"$@\"";

#[derive(Debug, Clone, Serialize)]
pub struct ModelInfo {
    pub id: String,
    pub name: String,
    /// `gemini` | `claude` | `other`
    pub family: String,
    /// `low|medium|high|xhigh|max` suffix if any.
    pub effort: Option<String>,
    /// Remaining quota fraction 0–1 (from `agy usage`), if known.
    pub quota_remaining: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct QuotaEntry {
    pub group: String,
    pub model: String,
    pub remaining_pct: Option<f64>,
    pub reset: Option<String>,
    /// `reset` converted to epoch ms when parseable ("in 3h 12m", RFC 3339, epoch).
    pub reset_ms: Option<i64>,
}

struct Cached<T> {
    at: Instant,
    value: T,
}

/// Locates agy and caches slow metadata calls.
pub struct Agy {
    ctx: Ctx,
    path: RwLock<Option<String>>,
    models: RwLock<Option<Cached<Vec<ModelInfo>>>>,
    quota: RwLock<Option<Cached<Vec<QuotaEntry>>>>,
    models_lock: tokio::sync::Mutex<()>,
    quota_lock: tokio::sync::Mutex<()>,
}

pub type AgyRef = Arc<Agy>;

impl Agy {
    pub fn new(ctx: Ctx) -> AgyRef {
        Arc::new(Self {
            ctx,
            path: RwLock::new(None),
            models: RwLock::new(None),
            quota: RwLock::new(None),
            models_lock: Default::default(),
            quota_lock: Default::default(),
        })
    }

    pub fn path(&self) -> Option<String> {
        self.path.read().clone()
    }

    /// Find agy (inside WSL on Windows). Returns the absolute Linux path.
    pub async fn detect(&self, cfg: &AiConfig) -> Option<String> {
        let script = match &cfg.agy_path {
            Some(p) if !p.is_empty() => format!("test -x '{}' && echo '{}'", p.replace('\'', ""), p.replace('\'', "")),
            _ => "command -v agy || { test -x \"$HOME/.local/bin/agy\" && echo \"$HOME/.local/bin/agy\"; }".to_string(),
        };
        let out = cmd::run_cmd(cmd::linux_command(&self.ctx, "sh", &["-lc", &script], false), Duration::from_secs(25)).await;
        let found = out.stdout.lines().map(str::trim).find(|l| l.starts_with('/')).map(str::to_string);
        if found.is_none() {
            tracing::info!("ai: agy not found (code {}, {})", out.code, out.stderr.trim());
        }
        *self.path.write() = found.clone();
        found
    }

    /// Build a sandboxed agy command (`args` are agy arguments).
    pub fn command(&self, cfg: &AiConfig, args: &[String]) -> Option<Command> {
        let agy = self.path()?;
        let mut all: Vec<&str> = vec!["-c", CD_EXEC, &cfg.workdir, &agy];
        all.extend(args.iter().map(String::as_str));
        let mut c = cmd::linux_command(&self.ctx, "sh", &all, false);
        c.env("NO_COLOR", "1");
        Some(c)
    }

    /// Run a short agy subcommand to completion.
    async fn run_sub(&self, cfg: &AiConfig, args: &[&str], timeout: Duration) -> Result<String, String> {
        let args: Vec<String> = args.iter().map(|s| s.to_string()).collect();
        let c = self.command(cfg, &args).ok_or("agy not found")?;
        let out = cmd::run_cmd(c, timeout).await;
        if out.ok() {
            Ok(out.stdout)
        } else {
            Err(format!("agy {} failed ({}): {}", args.join(" "), out.code, out.stderr.trim()))
        }
    }

    /// `agy models` (cached 1 h). Slow: 5–20 s uncached.
    pub async fn models(&self, cfg: &AiConfig, force: bool) -> Result<Vec<ModelInfo>, String> {
        if !force {
            if let Some(c) = self.models.read().as_ref() {
                if c.at.elapsed() < Duration::from_secs(3600) {
                    return Ok(self.with_quota(c.value.clone()));
                }
            }
        }
        let _g = self.models_lock.lock().await;
        if !force {
            if let Some(c) = self.models.read().as_ref() {
                if c.at.elapsed() < Duration::from_secs(3600) {
                    return Ok(self.with_quota(c.value.clone()));
                }
            }
        }
        let text = self.run_sub(cfg, &["models"], Duration::from_secs(60)).await?;
        let list = parse_models(&text);
        if list.is_empty() {
            return Err(format!("agy models returned nothing: {}", text.trim()));
        }
        *self.models.write() = Some(Cached { at: Instant::now(), value: list.clone() });
        Ok(self.with_quota(list))
    }

    pub fn cached_models(&self) -> Option<Vec<ModelInfo>> {
        self.models.read().as_ref().map(|c| self.with_quota(c.value.clone()))
    }

    fn with_quota(&self, mut list: Vec<ModelInfo>) -> Vec<ModelInfo> {
        if let Some(q) = self.quota.read().as_ref() {
            for m in &mut list {
                let norm = normalize_name(&m.name);
                m.quota_remaining =
                    q.value.iter().find(|e| normalize_name(&e.model) == norm).and_then(|e| e.remaining_pct).map(|p| p / 100.0);
            }
        }
        list
    }

    /// `agy usage --json` (cached 5 min).
    pub async fn quota(&self, cfg: &AiConfig, force: bool) -> Result<Vec<QuotaEntry>, String> {
        let fresh = |c: &Option<Cached<Vec<QuotaEntry>>>| c.as_ref().filter(|c| c.at.elapsed() < Duration::from_secs(300)).map(|c| c.value.clone());
        if !force {
            if let Some(v) = fresh(&self.quota.read()) {
                return Ok(v);
            }
        }
        let _g = self.quota_lock.lock().await;
        if !force {
            if let Some(v) = fresh(&self.quota.read()) {
                return Ok(v);
            }
        }
        let text = self.run_sub(cfg, &["usage", "--json"], Duration::from_secs(45)).await?;
        let body = serde_json::from_str::<Value>(text.trim())
            .ok()
            .and_then(|v| v.get("response").and_then(Value::as_str).map(str::to_string))
            .unwrap_or(text);
        let list = parse_usage(&body);
        *self.quota.write() = Some(Cached { at: Instant::now(), value: list.clone() });
        Ok(list)
    }

    pub fn cached_quota(&self) -> Option<Vec<QuotaEntry>> {
        self.quota.read().as_ref().map(|c| c.value.clone())
    }

    /// Write bytes to `<workdir>/att/<name>` inside Linux (WSL on Windows) and return the Linux
    /// path, so the sandboxed agent can open it with its file viewer.
    pub async fn write_attachment(&self, cfg: &AiConfig, name: &str, bytes: &[u8]) -> Result<String, String> {
        let safe: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || "-._".contains(*c)).collect();
        let path = format!("{}/att/{}", cfg.workdir.trim_end_matches('/'), safe);
        let mut c = cmd::linux_command(&self.ctx, "sh", &["-c", "mkdir -p \"$(dirname \"$0\")\" && cat > \"$0\"", &path], false);
        c.stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped());
        let mut child = c.spawn().map_err(|e| format!("spawn: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(bytes).await.map_err(|e| format!("write: {e}"))?;
            stdin.shutdown().await.ok();
        }
        let out = tokio::time::timeout(Duration::from_secs(30), child.wait_with_output())
            .await
            .map_err(|_| "attachment write timed out".to_string())?
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(format!("attachment write failed: {}", String::from_utf8_lossy(&out.stderr)));
        }
        Ok(path)
    }

    /// Delete attachment files older than `max_age_min` minutes.
    pub async fn cleanup_attachments(&self, cfg: &AiConfig, max_age_min: u32) {
        let dir = format!("{}/att", cfg.workdir.trim_end_matches('/'));
        let script = format!("[ -d '{dir}' ] && find '{dir}' -type f -mmin +{max_age_min} -delete; true");
        let _ = cmd::run_cmd(cmd::linux_command(&self.ctx, "sh", &["-c", &script], false), Duration::from_secs(20)).await;
    }

    /// Permission settings passed with `--settings`: deny shell, writes, URL fetches, MCP and reads
    /// of user/system directories. agy auto-denies anything needing an interactive prompt in
    /// headless mode, and the runner additionally kills a session that starts any tool outside
    /// a small read-only allow list.
    pub fn sandbox_settings() -> String {
        let mut deny: Vec<String> = ["command(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "mcp(*)"].iter().map(|s| s.to_string()).collect();
        for d in [
            "/home", "/root", "/etc", "/mnt", "/Users", "/Volumes", "/var", "/usr", "/opt", "/srv", "/proc", "/sys", "/dev", "/boot", "/run",
            "/snap", "/media", "/Library", "/System",
        ] {
            deny.push(format!("read_file({d})"));
        }
        json!({ "permissions": { "deny": deny } }).to_string()
    }
}

fn normalize_name(s: &str) -> String {
    s.to_lowercase().replace("extra high", "xhigh").chars().filter(|c| c.is_ascii_alphanumeric()).collect()
}

/// `id<TAB>Display name` per line; skips headers like "Fetching available models...".
pub fn parse_models(text: &str) -> Vec<ModelInfo> {
    text.lines()
        .filter_map(|l| {
            let (id, name) = l.trim().split_once('\t')?;
            let id = id.trim();
            if id.is_empty() || id.contains(' ') {
                return None;
            }
            let family = if id.starts_with("gemini") {
                "gemini"
            } else if id.starts_with("claude") {
                "claude"
            } else {
                "other"
            };
            let effort = ["xhigh", "high", "medium", "low", "max"]
                .iter()
                .find(|e| id.ends_with(&format!("-{e}")))
                .map(|e| e.to_string());
            Some(ModelInfo { id: id.into(), name: name.trim().into(), family: family.into(), effort, quota_remaining: None })
        })
        .collect()
}

/// `group<TAB>model<TAB>NN%<TAB>reset?` per line.
pub fn parse_usage(text: &str) -> Vec<QuotaEntry> {
    text.lines()
        .filter_map(|l| {
            let parts: Vec<&str> = l.split('\t').map(str::trim).collect();
            if parts.len() < 3 {
                return None;
            }
            let pct = parts[2].trim_end_matches('%').parse::<f64>().ok();
            Some(QuotaEntry {
                group: parts[0].into(),
                model: parts[1].into(),
                remaining_pct: pct,
                reset: parts.get(3).filter(|s| !s.is_empty()).map(|s| s.to_string()),
                reset_ms: parts.get(3).and_then(|s| ao_core::reltime::parse_reset_ms(s, ao_core::now_ms())),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn models_and_usage() {
        let m = parse_models("Fetching available models...\ngemini-4-neon-xhigh\tGemini 4 Neon (Extra High)\r\ngemini-pro-orchestrator\tOrchestrator\n\n");
        assert_eq!(m.len(), 2);
        assert_eq!(m[0].effort.as_deref(), Some("xhigh"));
        let u = parse_usage("All Models\tGemini 4 Neon (XHigh)\t93%\t\n");
        assert_eq!(u[0].remaining_pct, Some(93.0));
        assert_eq!(normalize_name(&m[0].name), normalize_name(&u[0].model));
    }
}
