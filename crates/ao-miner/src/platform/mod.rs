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
