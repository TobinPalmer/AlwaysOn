/// Not available without a desktop-session API; the idle rule is ignored on Linux.
pub fn idle_seconds() -> Option<u64> {
    None
}

pub async fn on_ac_power() -> Option<bool> {
    let dir = std::fs::read_dir("/sys/class/power_supply").ok()?;
    let mut saw_mains = None;
    for e in dir.flatten() {
        let p = e.path();
        let kind = std::fs::read_to_string(p.join("type")).unwrap_or_default();
        if kind.trim() == "Mains" || kind.trim() == "USB" {
            if let Ok(v) = std::fs::read_to_string(p.join("online")) {
                if v.trim() == "1" {
                    return Some(true);
                }
                saw_mains = Some(false);
            }
        }
    }
    saw_mains
}

fn home() -> Option<std::path::PathBuf> {
    std::env::var_os("HOME").map(std::path::PathBuf::from)
}

/// Steam install roots (native, `~/.steam` symlink, Flatpak). May contain duplicates/missing dirs.
pub fn steam_roots() -> Vec<std::path::PathBuf> {
    let Some(h) = home() else { return Vec::new() };
    vec![h.join(".steam/steam"), h.join(".local/share/Steam"), h.join(".var/app/com.valvesoftware.Steam/.local/share/Steam")]
}

/// Epic Games Launcher manifest folders (Windows only).
pub fn epic_manifest_dirs() -> Vec<std::path::PathBuf> {
    Vec::new()
}

/// Xbox app game folders (Windows only).
pub fn xbox_game_dirs() -> Vec<std::path::PathBuf> {
    Vec::new()
}
