//! `GET /media/lyrics`: lyrics for the current track from LRCLIB (lrclib.net, free, no key).
//! Synced (LRC) lyrics when LRCLIB has them, plain lyrics otherwise, 404 when neither.
//! Only fetched when someone opens the lyrics (the track's title / artist / album / duration go to
//! lrclib.net); results — including "none" — are cached in memory per track, and the `media`
//! topic carries `has_lyrics` once a track has been looked up.

use ao_core::{ApiError, ApiResult, Ctx};
use axum::extract::State;
use axum::Json;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::VecDeque;
use std::time::Duration;

const API: &str = "https://lrclib.net/api";
const CACHE_MAX: usize = 64;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Line {
    pub t_s: f64,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Lyrics {
    pub synced: bool,
    pub lines: Vec<Line>,
}

/// Track key → lyrics (`None` = LRCLIB has none). Newest last.
static CACHE: Mutex<VecDeque<(String, Option<Lyrics>)>> = Mutex::new(VecDeque::new());

fn key(title: &str, artist: &str) -> String {
    format!("{}\u{1}{}", title.trim().to_lowercase(), artist.trim().to_lowercase())
}

fn cached(k: &str) -> Option<Option<Lyrics>> {
    CACHE.lock().iter().find(|(x, _)| x == k).map(|(_, l)| l.clone())
}

fn remember(k: String, l: Option<Lyrics>) {
    let mut c = CACHE.lock();
    c.retain(|(x, _)| *x != k);
    c.push_back((k, l));
    while c.len() > CACHE_MAX {
        c.pop_front();
    }
}

/// Whether the track is known to have lyrics (`None` = not looked up yet). For `has_lyrics`.
pub fn known(title: &str, artist: &str) -> Option<bool> {
    if title.trim().is_empty() {
        return None;
    }
    cached(&key(title, artist)).map(|l| l.is_some())
}

/// `[mm:ss.xx]` / `[mm:ss]` / `[h:mm:ss.xx]` → seconds.
fn parse_stamp(s: &str) -> Option<f64> {
    let parts: Vec<&str> = s.split(':').collect();
    if parts.len() < 2 || parts.len() > 3 {
        return None;
    }
    let mut t = 0.0;
    for (i, p) in parts.iter().enumerate() {
        let last = i == parts.len() - 1;
        let p = p.trim();
        if p.is_empty() || !p.chars().all(|c| c.is_ascii_digit() || (last && c == '.')) {
            return None;
        }
        t = t * 60.0 + p.parse::<f64>().ok()?;
    }
    Some(t)
}

/// LRC text → time-sorted lines. Metadata tags (`[ar:…]`, `[offset:…]`) are skipped; a line
/// with several stamps (`[00:12.00][01:30.00]chorus`) appears once per stamp. Empty text is kept
/// (instrumental gaps). `None` when nothing parses.
pub fn parse_lrc(lrc: &str) -> Option<Vec<Line>> {
    let mut out = Vec::new();
    for raw in lrc.lines() {
        let mut rest = raw.trim();
        let mut stamps = Vec::new();
        while let Some(r) = rest.strip_prefix('[') {
            let Some(end) = r.find(']') else { break };
            match parse_stamp(&r[..end]) {
                Some(t) => stamps.push(t),
                None => break,
            }
            rest = &r[end + 1..];
        }
        let text = rest.trim();
        for t in stamps {
            out.push(Line { t_s: (t * 100.0).round() / 100.0, text: text.to_string() });
        }
    }
    out.sort_by(|a, b| a.t_s.total_cmp(&b.t_s));
    (!out.is_empty()).then_some(out)
}

/// Plain lyrics → unsynced lines (`t_s` 0), trimming leading / trailing blank lines.
fn parse_plain(s: &str) -> Option<Vec<Line>> {
    let lines: Vec<&str> = s.lines().map(str::trim_end).collect();
    let start = lines.iter().position(|l| !l.trim().is_empty())?;
    let end = lines.iter().rposition(|l| !l.trim().is_empty())?;
    Some(lines[start..=end].iter().map(|l| Line { t_s: 0.0, text: l.trim().to_string() }).collect())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    #[serde(default)]
    duration: Option<f64>,
    #[serde(default)]
    instrumental: bool,
    #[serde(default)]
    plain_lyrics: Option<String>,
    #[serde(default)]
    synced_lyrics: Option<String>,
}

/// One LRCLIB record → lyrics (synced preferred). `None` for instrumental / empty records.
fn from_record(r: &Record) -> Option<Lyrics> {
    if r.instrumental {
        return None;
    }
    if let Some(lines) = r.synced_lyrics.as_deref().and_then(parse_lrc) {
        return Some(Lyrics { synced: true, lines });
    }
    r.plain_lyrics.as_deref().and_then(parse_plain).map(|lines| Lyrics { synced: false, lines })
}

/// Search results → the best record: closest duration (within 5 s when we know it), synced first.
fn pick(results: &[Record], duration: Option<f64>) -> Option<Lyrics> {
    let mut c: Vec<&Record> = results.iter().filter(|r| !r.instrumental).collect();
    if let Some(d) = duration {
        c.retain(|r| r.duration.map(|x| (x - d).abs() <= 5.0).unwrap_or(true));
        c.sort_by(|a, b| {
            let da = a.duration.map(|x| (x - d).abs()).unwrap_or(5.0);
            let db = b.duration.map(|x| (x - d).abs()).unwrap_or(5.0);
            da.total_cmp(&db)
        });
    }
    let synced = c.iter().find(|r| r.synced_lyrics.as_deref().is_some_and(|s| !s.trim().is_empty()));
    synced.or(c.first()).and_then(|r| from_record(r))
}

struct Track {
    title: String,
    artist: String,
    album: String,
    duration: Option<f64>,
}

async fn fetch(ctx: &Ctx, t: &Track) -> ApiResult<Option<Lyrics>> {
    let http = ctx.http();
    let mut q: Vec<(&str, String)> = vec![("track_name", t.title.clone()), ("artist_name", t.artist.clone())];
    if !t.album.is_empty() {
        q.push(("album_name", t.album.clone()));
    }
    if let Some(d) = t.duration {
        q.push(("duration", format!("{}", d.round() as i64)));
    }
    let err = |e: reqwest::Error| ApiError::internal(format!("lrclib.net: {e}"));
    // Exact match first (title + artist + album + duration ±2 s)…
    if t.duration.is_some() {
        let r = http.get(format!("{API}/get")).query(&q).timeout(Duration::from_secs(10)).send().await.map_err(err)?;
        if r.status().is_success() {
            let rec: Record = r.json().await.map_err(err)?;
            if rec.instrumental {
                return Ok(None);
            }
            if let Some(l) = from_record(&rec) {
                return Ok(Some(l));
            }
        } else if r.status() != reqwest::StatusCode::NOT_FOUND {
            return Err(ApiError::internal(format!("lrclib.net answered {}", r.status())));
        }
    }
    // …then a search (album names and durations often differ between releases).
    let sq = [("track_name", t.title.clone()), ("artist_name", t.artist.clone())];
    let r = http.get(format!("{API}/search")).query(&sq).timeout(Duration::from_secs(10)).send().await.map_err(err)?;
    if !r.status().is_success() {
        return Err(ApiError::internal(format!("lrclib.net answered {}", r.status())));
    }
    let list: Vec<Record> = r.json().await.map_err(err)?;
    Ok(pick(&list, t.duration))
}

fn current(ctx: &Ctx) -> Option<Track> {
    let v = ctx.hub().latest("media")?;
    let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or_default().trim().to_string();
    let title = s("title");
    if title.is_empty() || v.get("active").and_then(Value::as_bool) == Some(false) {
        return None;
    }
    let duration = v.get("duration_s").and_then(Value::as_f64).filter(|d| *d > 0.0);
    Some(Track { title, artist: s("artist"), album: s("album"), duration })
}

pub async fn get_lyrics(State(ctx): State<Ctx>) -> ApiResult<Json<Lyrics>> {
    let t = current(&ctx).ok_or_else(|| ApiError::NotFound("Nothing is playing".into()))?;
    let k = key(&t.title, &t.artist);
    let l = match cached(&k) {
        Some(l) => l,
        None => {
            let l = fetch(&ctx, &t).await?;
            remember(k, l.clone());
            crate::media::poke(); // republish with has_lyrics
            l
        }
    };
    l.map(Json).ok_or_else(|| ApiError::NotFound("No lyrics for this song".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lrc_parsing() {
        let l = parse_lrc("[ar:Someone]\n[offset:0]\n[00:14.20] Neon on the overpass\n[00:20.5]Headlights\n[00:27.00]\n[00:12.00][01:30.00]Chorus\nnot a line\n").unwrap();
        let got: Vec<(f64, &str)> = l.iter().map(|x| (x.t_s, x.text.as_str())).collect();
        assert_eq!(got, vec![(12.0, "Chorus"), (14.2, "Neon on the overpass"), (20.5, "Headlights"), (27.0, ""), (90.0, "Chorus")]);
        assert_eq!(parse_lrc("[ar:x]\nplain"), None);
        assert_eq!(parse_stamp("1:02:03.5"), Some(3723.5));
        assert_eq!(parse_stamp("ab:cd"), None);
    }

    #[test]
    fn record_and_pick() {
        let rec = |d: f64, synced: Option<&str>, plain: Option<&str>| Record { duration: Some(d), instrumental: false, plain_lyrics: plain.map(Into::into), synced_lyrics: synced.map(Into::into) };
        let plain = from_record(&rec(200.0, None, Some("\n\nOne\n\nTwo\n\n"))).unwrap();
        assert!(!plain.synced);
        assert_eq!(plain.lines.iter().map(|l| l.text.as_str()).collect::<Vec<_>>(), vec!["One", "", "Two"]);
        assert_eq!(from_record(&Record { duration: None, instrumental: true, plain_lyrics: Some("x".into()), synced_lyrics: None }), None);
        let list = vec![rec(300.0, Some("[00:01.00]far"), None), rec(201.0, None, Some("near plain")), rec(203.0, Some("[00:01.00]near synced"), None)];
        assert_eq!(pick(&list, Some(200.0)).unwrap().lines[0].text, "near synced");
        assert_eq!(pick(&list[..2], Some(200.0)).unwrap().lines[0].text, "near plain");
        assert_eq!(pick(&list[..1], Some(200.0)), None);
        assert_eq!(pick(&list, None).unwrap().lines[0].text, "far");
    }

    #[test]
    fn cache_known() {
        assert_eq!(known("Zz Test Song", "Nobody"), None);
        remember(key("Zz Test Song", "Nobody"), None);
        assert_eq!(known("zz test song ", "nobody"), Some(false));
        assert_eq!(known("", "x"), None);
    }
}
