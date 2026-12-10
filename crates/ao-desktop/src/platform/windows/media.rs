//! Now playing via GlobalSystemMediaTransportControlsSessionManager (GSMTC).

use super::WinRes;
use crate::platform::{MediaCmd, MediaState, RepeatMode};
use ao_core::{ApiError, ApiResult};
use parking_lot::Mutex;
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session, GlobalSystemMediaTransportControlsSessionManager as Manager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
};
use windows::Media::MediaPlaybackAutoRepeatMode as AutoRepeat;
use windows::Storage::Streams::DataReader;

static MGR: Mutex<Option<Manager>> = Mutex::new(None);

fn manager() -> ApiResult<Manager> {
    let mut g = MGR.lock();
    if let Some(m) = g.as_ref() {
        return Ok(m.clone());
    }
    let m = Manager::RequestAsync().ae()?.join().ae()?;
    *g = Some(m.clone());
    Ok(m)
}

fn session() -> ApiResult<Option<Session>> {
    let m = manager()?;
    match m.GetCurrentSession() {
        Ok(s) => Ok(Some(s)),
        Err(_) => Ok(None),
    }
}

/// Windows FILETIME ticks (100ns since 1601) → unix ms.
fn filetime_to_unix_ms(t: i64) -> i64 {
    (t - 116_444_736_000_000_000) / 10_000
}

pub fn friendly_app(id: &str) -> String {
    let l = id.to_lowercase();
    let known = [
        ("spotify", "Spotify"),
        ("msedge", "Edge"),
        ("chrome", "Chrome"),
        ("firefox", "Firefox"),
        ("308046b0af4a39cb", "Firefox"),
        ("brave", "Brave"),
        ("opera", "Opera"),
        ("zunemusic", "Media Player"),
        ("zunevideo", "Movies & TV"),
        ("vlc", "VLC"),
        ("foobar", "foobar2000"),
        ("musicbee", "MusicBee"),
        ("itunes", "iTunes"),
        ("applemusic", "Apple Music"),
        ("tidal", "TIDAL"),
        ("deezer", "Deezer"),
        ("discord", "Discord"),
        ("plex", "Plex"),
        ("mpv", "mpv"),
        ("potplayer", "PotPlayer"),
    ];
    for (k, v) in known {
        if l.contains(k) {
            return v.to_string();
        }
    }
    let base = id.rsplit('!').next().unwrap_or(id);
    let base = base.rsplit(['\\', '/']).next().unwrap_or(base);
    let base = base.strip_suffix(".exe").or_else(|| base.strip_suffix(".EXE")).unwrap_or(base);
    let base = base.split('_').next().unwrap_or(base);
    let base = base.rsplit('.').next().unwrap_or(base);
    let mut c = base.chars();
    match c.next() {
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
        None => String::new(),
    }
}

pub fn media_state() -> ApiResult<Option<MediaState>> {
    super::com();
    let Some(s) = session()? else { return Ok(None) };
    let mut st = MediaState { app_id: s.SourceAppUserModelId().map(|h| h.to_string()).unwrap_or_default(), ..Default::default() };
    st.app = friendly_app(&st.app_id);
    if let Ok(op) = s.TryGetMediaPropertiesAsync() {
        if let Ok(p) = op.join() {
            st.title = p.Title().map(|h| h.to_string()).unwrap_or_default();
            st.artist = p.Artist().map(|h| h.to_string()).unwrap_or_default();
            st.album = p.AlbumTitle().map(|h| h.to_string()).unwrap_or_default();
            if st.artist.is_empty() {
                st.artist = p.AlbumArtist().map(|h| h.to_string()).unwrap_or_default();
            }
            st.has_artwork = p.Thumbnail().is_ok();
        }
    }
    if let Ok(info) = s.GetPlaybackInfo() {
        let status = info.PlaybackStatus().unwrap_or(Status::Closed);
        st.playing = status == Status::Playing;
        st.status = match status {
            Status::Playing => "playing",
            Status::Paused => "paused",
            Status::Stopped => "stopped",
            Status::Changing => "changing",
            Status::Opened => "opened",
            _ => "closed",
        }
        .into();
        if let Ok(c) = info.Controls() {
            st.can_play = c.IsPlayEnabled().unwrap_or(false);
            st.can_pause = c.IsPauseEnabled().unwrap_or(false);
            st.can_next = c.IsNextEnabled().unwrap_or(false);
            st.can_previous = c.IsPreviousEnabled().unwrap_or(false);
            st.can_seek = c.IsPlaybackPositionEnabled().unwrap_or(false);
            // Only report shuffle / repeat when the player accepts changes to them.
            if c.IsShuffleEnabled().unwrap_or(false) {
                st.shuffle = Some(info.IsShuffleActive().and_then(|r| r.Value()).unwrap_or(false));
            }
            if c.IsRepeatEnabled().unwrap_or(false) {
                let mode = info.AutoRepeatMode().and_then(|r| r.Value()).unwrap_or(AutoRepeat::None);
                st.repeat = Some(match mode {
                    AutoRepeat::Track => RepeatMode::One,
                    AutoRepeat::List => RepeatMode::All,
                    _ => RepeatMode::Off,
                });
            }
        }
    }
    if let Ok(tl) = s.GetTimelineProperties() {
        let start = tl.StartTime().map(|t| t.Duration).unwrap_or(0);
        let end = tl.EndTime().map(|t| t.Duration).unwrap_or(0);
        let pos = tl.Position().map(|t| t.Duration).unwrap_or(0);
        let dur = (end - start) as f64 / 1e7;
        if dur > 0.0 {
            st.duration_s = Some(dur);
            let mut p = (pos - start) as f64 / 1e7;
            // Apps only update the timeline sporadically: extrapolate while playing.
            if st.playing {
                if let Ok(lu) = tl.LastUpdatedTime() {
                    let last = filetime_to_unix_ms(lu.UniversalTime);
                    let gap = (ao_core::now_ms() - last) as f64 / 1000.0;
                    if last > 0 && gap > 0.0 && gap < dur {
                        p += gap;
                    }
                }
            }
            st.position_s = Some(p.clamp(0.0, dur));
        }
    }
    Ok(Some(st))
}

pub fn media_artwork() -> ApiResult<Option<(Vec<u8>, String)>> {
    super::com();
    let Some(s) = session()? else { return Ok(None) };
    let p = s.TryGetMediaPropertiesAsync().ae()?.join().ae()?;
    let Ok(thumb) = p.Thumbnail() else { return Ok(None) };
    let stream = thumb.OpenReadAsync().ae()?.join().ae()?;
    let ct = stream.ContentType().map(|h| h.to_string()).unwrap_or_else(|_| "image/png".into());
    let size = stream.Size().ae()?;
    if size == 0 || size > 16 * 1024 * 1024 {
        return Ok(None);
    }
    let input = stream.GetInputStreamAt(0).ae()?;
    let reader = DataReader::CreateDataReader(&input).ae()?;
    let n = reader.LoadAsync(size as u32).ae()?.join().ae()?;
    let mut buf = vec![0u8; n as usize];
    reader.ReadBytes(&mut buf).ae()?;
    let ct = if ct.is_empty() || !ct.starts_with("image/") { sniff(&buf) } else { ct };
    Ok(Some((buf, ct)))
}

fn sniff(b: &[u8]) -> String {
    if b.starts_with(&[0xFF, 0xD8]) {
        "image/jpeg".into()
    } else if b.starts_with(b"\x89PNG") {
        "image/png".into()
    } else {
        "application/octet-stream".into()
    }
}

pub fn media_command(c: MediaCmd) -> ApiResult<()> {
    super::com();
    let s = session()?.ok_or_else(|| ApiError::Conflict("nothing is playing".into()))?;
    let ok = match c {
        MediaCmd::Play => s.TryPlayAsync().ae()?.join().ae()?,
        MediaCmd::Pause => s.TryPauseAsync().ae()?.join().ae()?,
        MediaCmd::Toggle => s.TryTogglePlayPauseAsync().ae()?.join().ae()?,
        MediaCmd::Next => s.TrySkipNextAsync().ae()?.join().ae()?,
        MediaCmd::Previous => s.TrySkipPreviousAsync().ae()?.join().ae()?,
        MediaCmd::Seek(sec) => {
            let start = s.GetTimelineProperties().and_then(|t| t.StartTime()).map(|t| t.Duration).unwrap_or(0);
            s.TryChangePlaybackPositionAsync(start + (sec.max(0.0) * 1e7) as i64).ae()?.join().ae()?
        }
        MediaCmd::Shuffle(on) => s.TryChangeShuffleActiveAsync(on).ae()?.join().ae()?,
        MediaCmd::Repeat(m) => {
            let mode = match m {
                RepeatMode::Off => AutoRepeat::None,
                RepeatMode::One => AutoRepeat::Track,
                RepeatMode::All => AutoRepeat::List,
            };
            s.TryChangeAutoRepeatModeAsync(mode).ae()?.join().ae()?
        }
    };
    if ok {
        Ok(())
    } else {
        Err(ApiError::Conflict("the media app refused the command".into()))
    }
}
