//! Host signals used by the mining rules. Every function returns `None` when unknown.
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "linux")]
pub use linux::*;
#[cfg(target_os = "macos")]
pub use macos::*;
#[cfg(windows)]
pub use windows::*;

/// Whether the host can run the miner at all (BzMiner runs in Linux / WSL).
pub const SUPPORTED: bool = cfg!(any(windows, target_os = "linux"));

/// Whether GPU tuning (power limit / clock lock through the host's `nvidia-smi`) can work at all.
/// macOS has no NVIDIA driver.
pub const GPU_TUNING: bool = cfg!(any(windows, target_os = "linux"));

/// Whether `/apps/installed` can find games: Steam/Epic/Xbox on Windows, Steam on Linux.
/// macOS only checks the default Steam folder (unverified), so it reports false.
pub const INSTALLED_GAMES: bool = cfg!(any(windows, target_os = "linux"));
