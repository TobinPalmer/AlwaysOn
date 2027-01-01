use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::path::Path;

/// `config.toml` in the data dir. Core fields are typed; each module owns a `[section]` it
/// deserializes itself via [`crate::Ctx::module_config`] so modules can evolve independently.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    /// Address to bind. `0.0.0.0` so phones on LAN / Tailscale can reach it.
    pub bind: String,
    pub port: u16,
    /// Friendly machine name shown in the app (defaults to hostname).
    pub name: Option<String>,
    pub wsl: WslConfig,
    /// Everything else: `[miner]`, `[ai]`, `[packages]`, `[weather]`…
    #[serde(flatten)]
    pub modules: toml::Table,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct WslConfig {
    /// Bridge into WSL from a Windows host (apt upgrades, Linux miner, agy CLI…).
    pub enabled: bool,
    pub distro: String,
    /// Linux user to run commands as (root is used for apt).
    pub user: Option<String>,
}

impl Default for WslConfig {
    fn default() -> Self {
        Self { enabled: cfg!(target_os = "windows"), distro: "Ubuntu".into(), user: None }
    }
}

impl Default for Config {
    fn default() -> Self {
        Self { bind: "0.0.0.0".into(), port: 7777, name: None, wsl: WslConfig::default(), modules: toml::Table::new() }
    }
}

impl Config {
    pub fn load(path: &Path) -> Self {
        match std::fs::read_to_string(path) {
            Ok(text) => toml::from_str(&text).unwrap_or_else(|e| {
                tracing::error!("config.toml is invalid ({e}); using defaults");
                Self::default()
            }),
            Err(_) => {
                let c = Self::default();
                let _ = c.save(path);
                c
            }
        }
    }

    pub fn save(&self, path: &Path) -> anyhow::Result<()> {
        let text = toml::to_string_pretty(self)?;
        let tmp = path.with_extension("toml.tmp");
        // Module settings can contain mailbox passwords and session tokens.
        let mut options = std::fs::OpenOptions::new();
        options.create(true).truncate(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&tmp)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
        }
        std::io::Write::write_all(&mut file, text.as_bytes())?;
        drop(file);
        std::fs::rename(tmp, path)?;
        Ok(())
    }

    /// Typed view of a module section, falling back to `T::default()` for missing fields.
    pub fn section<T: DeserializeOwned + Default>(&self, name: &str) -> T {
        match self.modules.get(name) {
            Some(v) => v.clone().try_into().unwrap_or_else(|e| {
                tracing::warn!("config [{name}] invalid ({e}); using defaults");
                T::default()
            }),
            None => T::default(),
        }
    }

    pub fn set_section<T: Serialize>(&mut self, name: &str, value: &T) -> anyhow::Result<()> {
        let v = toml::Value::try_from(value)?;
        self.modules.insert(name.into(), v);
        Ok(())
    }
}
