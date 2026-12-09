use std::path::PathBuf;

/// Filesystem locations. Everything lives under one data dir so the agent is easy to wipe.
///
/// * Windows: `%LOCALAPPDATA%\AlwaysOn`
/// * macOS:   `~/Library/Application Support/AlwaysOn`
/// * Linux:   `~/.local/share/alwayson`
///
/// Override with `ALWAYSON_HOME`.
#[derive(Debug, Clone)]
pub struct Paths {
    pub data: PathBuf,
}

impl Paths {
    pub fn discover() -> Self {
        let data = std::env::var_os("ALWAYSON_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                let base = dirs::data_local_dir().unwrap_or_else(|| PathBuf::from("."));
                if cfg!(target_os = "linux") {
                    base.join("alwayson")
                } else {
                    base.join("AlwaysOn")
                }
            });
        let _ = std::fs::create_dir_all(&data);
        Self { data }
    }

    pub fn config_file(&self) -> PathBuf {
        self.data.join("config.toml")
    }
    pub fn devices_file(&self) -> PathBuf {
        self.data.join("devices.json")
    }
    pub fn log_dir(&self) -> PathBuf {
        self.sub("logs")
    }
    /// A module-owned state directory, created on demand (e.g. `paths.sub("miner")`).
    pub fn sub(&self, name: &str) -> PathBuf {
        let p = self.data.join(name);
        let _ = std::fs::create_dir_all(&p);
        p
    }
}
