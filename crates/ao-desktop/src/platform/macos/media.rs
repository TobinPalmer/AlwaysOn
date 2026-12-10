//! Now playing + transport.
//!
//! macOS has no public "now playing" API, and the private MediaRemote getters are entitlement
//! gated since macOS 15.4, so state comes from the two scriptable players – Spotify and
//! Apple Music – via AppleScript (only queried while the app is already running, so polling
//! never launches anything). Transport commands go to the same player; with no known player
//! they fall back to MediaRemote's command sender (play / pause / next / previous for whatever
//! app owns the system Now Playing session).
//!
//! First use triggers the Automation permission prompt ("AlwaysOn wants to control Spotify").

use super::{process_names, run_timeout};
use crate::platform::{MediaCmd, MediaState, RepeatMode};
use ao_core::{ApiError, ApiResult};
use parking_lot::Mutex;
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Player {
    Spotify,
    Music,
}

impl Player {
    fn process(self) -> &'static str {
        match self {
            Player::Spotify => "Spotify",
            Player::Music => "Music",
        }
    }
    fn bundle(self) -> &'static str {
        match self {
            Player::Spotify => "com.spotify.client",
            Player::Music => "com.apple.Music",
        }
    }
    fn script(self) -> String {
        let fields = match self {
            Player::Spotify => "(name of t) & US & (artist of t) & US & (album of t) & US & (duration of t) & US & (player position) & US & (artwork url of t)",
            Player::Music => "(name of t) & US & (artist of t) & US & (album of t) & US & ((duration of t) * 1000) & US & (player position) & US & (count of artworks of t)",
        };
        format!(
            "set US to character id 31\n\
             tell application id \"{}\"\n\
               set s to player state as string\n\
               if s is \"stopped\" then return s\n\
               try\n\
                 set t to current track\n\
                 return s & US & {fields}\n\
               on error\n\
                 return s\n\
               end try\n\
             end tell",
            self.bundle()
        )
    }
}

/// Last player we reported / controlled; commands go there.
static LAST: Mutex<Option<Player>> = Mutex::new(None);
/// Spotify artwork URL of the last reported track.
static SPOTIFY_ART: Mutex<String> = Mutex::new(String::new());

#[derive(Debug, Default, PartialEq)]
struct Parsed {
    state: String,
    title: String,
    artist: String,
    album: String,
    duration_s: Option<f64>,
    position_s: Option<f64>,
    /// Spotify: artwork URL; Music: artwork count.
    art: String,
}

fn num(s: &str) -> Option<f64> {
    let s = s.trim().replace(',', ".");
    s.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0)
}

fn parse(out: &str) -> Option<Parsed> {
    let out = out.trim_end_matches(['\n', '\r']);
    if out.is_empty() {
        return None;
    }
    let f: Vec<&str> = out.split('\u{1f}').collect();
    let mut p = Parsed { state: f[0].trim().to_string(), ..Default::default() };
    if f.len() >= 7 {
        p.title = f[1].to_string();
        p.artist = f[2].to_string();
        p.album = f[3].to_string();
        p.duration_s = num(f[4]).map(|ms| ms / 1000.0).filter(|d| *d > 0.0);
        p.position_s = num(f[5]);
        p.art = f[6].trim().to_string();
    }
    Some(p)
}

fn osascript(script: &str, timeout: Duration) -> ApiResult<String> {
    let (ok, out, err) = run_timeout("osascript", &["-e", script], timeout).ok_or_else(|| ApiError::internal("osascript failed to start"))?;
    if !ok {
        return Err(ApiError::internal(format!("osascript: {}", err.trim())));
    }
    Ok(String::from_utf8_lossy(&out).into_owned())
}

fn running_players() -> Vec<Player> {
    let names = process_names();
    [Player::Spotify, Player::Music].into_iter().filter(|p| names.iter().any(|n| n == p.process())).collect()
}

fn to_state(player: Player, p: &Parsed) -> MediaState {
    let playing = p.state == "playing";
    MediaState {
        title: p.title.clone(),
        artist: p.artist.clone(),
        album: p.album.clone(),
        app: player.process().to_string(),
        app_id: player.bundle().to_string(),
        playing,
        status: match p.state.as_str() {
            "playing" => "playing",
            "paused" => "paused",
            _ => "stopped",
        }
        .to_string(),
        position_s: p.position_s,
        duration_s: p.duration_s,
        can_play: true,
        can_pause: true,
        can_next: true,
        can_previous: true,
        can_seek: p.duration_s.is_some(),
        has_artwork: match player {
            Player::Spotify => p.art.starts_with("http"),
            Player::Music => num(&p.art).unwrap_or(0.0) >= 1.0,
        },
        // Not read back (would need extra AppleScript per poll); the commands below still work.
        shuffle: None,
        repeat: None,
    }
}

pub fn media_state() -> ApiResult<Option<MediaState>> {
    let mut found: Vec<(Player, Parsed)> = Vec::new();
    for player in running_players() {
        match osascript(&player.script(), Duration::from_secs(4)) {
            Ok(out) => {
                if let Some(p) = parse(&out).filter(|p| !p.title.is_empty()) {
                    found.push((player, p));
                }
            }
            Err(e) => tracing::debug!("media: {} query failed: {e}", player.process()),
        }
    }
    // Prefer whatever is playing, then the player we talked to last.
    let last = *LAST.lock();
    found.sort_by_key(|(pl, p)| (p.state != "playing", Some(*pl) != last));
    let Some((player, p)) = found.into_iter().next() else {
        return Ok(None);
    };
    *LAST.lock() = Some(player);
    if player == Player::Spotify {
        *SPOTIFY_ART.lock() = p.art.clone();
    }
    Ok(Some(to_state(player, &p)))
}

fn sniff(b: &[u8]) -> &'static str {
    if b.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if b.starts_with(b"RIFF") && b.len() > 12 && &b[8..12] == b"WEBP" {
        "image/webp"
    } else {
        "image/jpeg"
    }
}

pub fn media_artwork() -> ApiResult<Option<(Vec<u8>, String)>> {
    let Some(player) = *LAST.lock() else { return Ok(None) };
    let bytes = match player {
        Player::Spotify => {
            let url = SPOTIFY_ART.lock().clone();
            if !url.starts_with("https://") {
                return Ok(None);
            }
            let (ok, body, _) = run_timeout("curl", &["-sfL", "--max-time", "8", &url], Duration::from_secs(10)).ok_or_else(|| ApiError::internal("curl failed to start"))?;
            if !ok {
                return Ok(None);
            }
            body
        }
        Player::Music => {
            let path = std::env::temp_dir().join(format!("alwayson-artwork-{}", std::process::id()));
            let p = path.to_string_lossy().replace('"', "");
            let script = format!(
                "tell application id \"com.apple.Music\" to set d to raw data of artwork 1 of current track\n\
                 set f to open for access (POSIX file \"{p}\") with write permission\n\
                 try\n\
                   set eof f to 0\n\
                   write d to f\n\
                 end try\n\
                 close access f"
            );
            let r = osascript(&script, Duration::from_secs(6));
            let b = std::fs::read(&path).unwrap_or_default();
            let _ = std::fs::remove_file(&path);
            r?;
            b
        }
    };
    if bytes.len() < 16 {
        return Ok(None);
    }
    let ct = sniff(&bytes).to_string();
    Ok(Some((bytes, ct)))
}

/// MediaRemote fallback: `MRMediaRemoteSendCommand(command, options)`.
fn media_remote(cmd: u32) -> ApiResult<()> {
    type SendCommand = unsafe extern "C" fn(u32, *const std::ffi::c_void) -> u8;
    static FN: Mutex<Option<usize>> = Mutex::new(None);
    let mut g = FN.lock();
    if g.is_none() {
        unsafe {
            let h = libc::dlopen(c"/System/Library/PrivateFrameworks/MediaRemote.framework/MediaRemote".as_ptr(), libc::RTLD_LAZY);
            if !h.is_null() {
                let f = libc::dlsym(h, c"MRMediaRemoteSendCommand".as_ptr());
                if !f.is_null() {
                    *g = Some(f as usize);
                }
            }
        }
    }
    let f = g.ok_or_else(|| ApiError::unsupported("no scriptable media player running"))?;
    let f: SendCommand = unsafe { std::mem::transmute::<usize, SendCommand>(f) };
    unsafe { f(cmd, std::ptr::null()) };
    Ok(())
}

pub fn media_command(c: MediaCmd) -> ApiResult<()> {
    let running = running_players();
    let last = *LAST.lock();
    let player = last.filter(|p| running.contains(p)).or_else(|| running.first().copied());
    let Some(player) = player else {
        return match c {
            MediaCmd::Play => media_remote(0),
            MediaCmd::Pause => media_remote(1),
            MediaCmd::Toggle => media_remote(2),
            MediaCmd::Next => media_remote(4),
            MediaCmd::Previous => media_remote(5),
            MediaCmd::Seek(_) => Err(ApiError::unsupported("seeking needs Spotify or Music")),
            MediaCmd::Shuffle(_) | MediaCmd::Repeat(_) => Err(ApiError::unsupported("shuffle / repeat need Spotify or Music")),
        };
    };
    let verb = match c {
        MediaCmd::Play => "play".to_string(),
        MediaCmd::Pause => "pause".to_string(),
        MediaCmd::Toggle => "playpause".to_string(),
        MediaCmd::Next => "next track".to_string(),
        MediaCmd::Previous => "previous track".to_string(),
        MediaCmd::Seek(s) => format!("set player position to {:.2}", s.max(0.0)),
        MediaCmd::Shuffle(on) => match player {
            Player::Spotify => format!("set shuffling to {on}"),
            Player::Music => format!("set shuffle enabled to {on}"),
        },
        MediaCmd::Repeat(m) => match (player, m) {
            // Spotify's dictionary only has a boolean `repeating`.
            (Player::Spotify, m) => format!("set repeating to {}", m != RepeatMode::Off),
            (Player::Music, RepeatMode::Off) => "set song repeat to off".to_string(),
            (Player::Music, RepeatMode::One) => "set song repeat to one".to_string(),
            (Player::Music, RepeatMode::All) => "set song repeat to all".to_string(),
        },
    };
    osascript(&format!("tell application id \"{}\" to {verb}", player.bundle()), Duration::from_secs(4))?;
    *LAST.lock() = Some(player);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_spotify() {
        let out = "playing\u{1f}Song, Pt. 2\u{1f}Artist\u{1f}Album\u{1f}215000\u{1f}12,5\u{1f}https://i.scdn.co/image/x\n";
        let p = parse(out).unwrap();
        assert_eq!(p.title, "Song, Pt. 2");
        assert_eq!(p.duration_s, Some(215.0));
        assert_eq!(p.position_s, Some(12.5));
        let s = to_state(Player::Spotify, &p);
        assert!(s.playing && s.has_artwork && s.can_seek);
        assert_eq!(s.app_id, "com.spotify.client");
    }

    #[test]
    fn parses_music_and_stopped() {
        let p = parse("paused\u{1f}T\u{1f}A\u{1f}B\u{1f}183450.0\u{1f}0\u{1f}1").unwrap();
        let s = to_state(Player::Music, &p);
        assert_eq!(s.status, "paused");
        assert!(!s.playing && s.has_artwork);
        assert_eq!(s.duration_s, Some(183.45));
        let p = parse("stopped\n").unwrap();
        assert!(p.title.is_empty());
        assert!(parse("").is_none());
    }

    #[test]
    fn sniffs() {
        assert_eq!(sniff(&[0x89, b'P', b'N', b'G', 0, 0]), "image/png");
        assert_eq!(sniff(&[0xff, 0xd8, 0xff]), "image/jpeg");
    }

    #[test]
    #[ignore = "live: queries running players"]
    fn live_media() {
        println!("{:?}", media_state());
    }
}
