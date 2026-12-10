use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
use windows_sys::Win32::System::SystemInformation::GetTickCount;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};

/// Seconds since the last keyboard/mouse input in the interactive session.
pub fn idle_seconds() -> Option<u64> {
    let mut info = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    // SAFETY: valid, correctly sized out-pointer.
    let ok = unsafe { GetLastInputInfo(&mut info) };
    if ok == 0 {
        return None;
    }
    // SAFETY: no arguments.
    let now = unsafe { GetTickCount() };
    Some(u64::from(now.wrapping_sub(info.dwTime)) / 1000)
}

pub async fn on_ac_power() -> Option<bool> {
    let mut s: SYSTEM_POWER_STATUS = unsafe { std::mem::zeroed() };
    // SAFETY: valid out-pointer.
    if unsafe { GetSystemPowerStatus(&mut s) } == 0 {
        return None;
    }
    match s.ACLineStatus {
        0 => Some(false),
        1 => Some(true),
        _ => None,
    }
}

/// Steam install roots: the default `Program Files (x86)\Steam` (plus `Program Files\Steam`).
/// Libraries on other drives are found through `libraryfolders.vdf`.
pub fn steam_roots() -> Vec<std::path::PathBuf> {
    let mut v = Vec::new();
    for var in ["ProgramFiles(x86)", "ProgramFiles"] {
        if let Some(p) = std::env::var_os(var) {
            v.push(std::path::PathBuf::from(p).join("Steam"));
        }
    }
    v.push(std::path::PathBuf::from(r"C:\Program Files (x86)\Steam"));
    v
}

/// `%ProgramData%\Epic\EpicGamesLauncher\Data\Manifests`.
pub fn epic_manifest_dirs() -> Vec<std::path::PathBuf> {
    let pd = std::env::var_os("ProgramData").map(std::path::PathBuf::from).unwrap_or_else(|| std::path::PathBuf::from(r"C:\ProgramData"));
    vec![pd.join(r"Epic\EpicGamesLauncher\Data\Manifests")]
}

/// `X:\XboxGames` on every drive that has one (the Xbox app's default install folder).
pub fn xbox_game_dirs() -> Vec<std::path::PathBuf> {
    (b'C'..=b'Z').map(|d| std::path::PathBuf::from(format!("{}:\\XboxGames", d as char))).filter(|p| p.is_dir()).collect()
}
