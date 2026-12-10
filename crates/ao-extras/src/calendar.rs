//! Calendar: events from the Zebar `calendar-events.json` (Notion Calendar export) + ICS URLs.
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Path, Query, State};
use axum::routing::{get, patch, post};
use axum::Json;
use chrono::{DateTime, Datelike, Duration as CDuration, FixedOffset, Local, NaiveDate, NaiveDateTime, TimeZone, Utc, Weekday};
use chrono_tz::Tz;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct IcsSource {
    pub url: String,
    pub name: String,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct CalendarConfig {
    pub enabled: bool,
    /// Path to Zebar's `calendar-events.json`. Default: `~/.glzr/zebar/sketchybar-windows/calendar-events.json`.
    pub zebar_events_file: Option<String>,
    pub ics: Vec<IcsSource>,
    /// Days ahead included in the `calendar` topic.
    pub days_ahead: i64,
    pub interval_min: u64,
}

impl Default for CalendarConfig {
    fn default() -> Self {
        Self { enabled: true, zebar_events_file: None, ics: vec![], days_ahead: 14, interval_min: 10 }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Event {
    pub id: String,
    pub title: String,
    /// RFC 3339 with offset, or `YYYY-MM-DD` for all-day events.
    pub start: String,
    /// Exclusive end (same format as `start`).
    pub end: String,
    pub all_day: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    pub calendar: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// Start as unix ms (local midnight for all-day events) – handy for sorting/filtering.
    pub start_ms: i64,
    pub end_ms: i64,
    /// Whether the event can be edited through the API. Always false: every source is a
    /// read-only subscription (ICS feed / Zebar export).
    #[serde(default)]
    pub editable: bool,
}

#[derive(Debug, Clone, Serialize, Default)]
struct SourceStatus {
    /// Stable id (`zebar`, slug of a config.toml feed's name, or the id of a phone-added feed).
    id: String,
    name: String,
    kind: String,
    ok: bool,
    count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    color: Option<String>,
    /// `google` | `outlook` | `icloud` | `ics` (ICS feeds only).
    #[serde(skip_serializing_if = "Option::is_none")]
    provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    host: Option<String>,
    /// Calendar names whose events come from this source.
    calendars: Vec<String>,
    updated_ms: i64,
    /// Added from the phone (`POST /calendar/sources`): can be renamed and removed via the API.
    /// Config.toml / Zebar sources can only be recoloured.
    removable: bool,
}

// ---------------------------------------------------------------------------------------------
// phone-added feeds + per-calendar colour overrides + settings (`<data>/calendar/sources.json`)

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
struct PhoneSource {
    id: String,
    name: String,
    url: String,
    color: String,
    provider: String,
    added_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
struct Store {
    sources: Vec<PhoneSource>,
    /// calendar name → `#rrggbb` (recolouring config / Zebar calendars)
    colors: HashMap<String, String>,
    /// "Standup in 2 min — Join on PC?" push before video meetings.
    join_push: bool,
}

static STORE: OnceLock<Mutex<Store>> = OnceLock::new();

fn store_file(ctx: &Ctx) -> PathBuf {
    ctx.paths().sub("calendar").join("sources.json")
}

fn store(ctx: &Ctx) -> &'static Mutex<Store> {
    STORE.get_or_init(|| Mutex::new(std::fs::read_to_string(store_file(ctx)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()))
}

fn save_store(ctx: &Ctx) -> ApiResult<()> {
    let text = serde_json::to_string_pretty(&*store(ctx).lock()).map_err(ApiError::internal)?;
    std::fs::write(store_file(ctx), text).map_err(|e| ApiError::internal(format!("saving calendar sources: {e}")))
}

/// Lowercase slug (`US Holidays` → `us-holidays`).
pub fn slug(name: &str) -> String {
    let mut out = String::new();
    for ch in name.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let s = out.trim_matches('-').to_string();
    if s.is_empty() {
        "calendar".into()
    } else {
        s
    }
}

/// `webcal(s)://` → `https://`, then require an http(s) URL with a host.
pub fn normalize_feed_url(raw: &str) -> Option<reqwest::Url> {
    let raw = raw.trim();
    let lower = raw.to_ascii_lowercase();
    let fixed = ["webcals://", "webcal://"].iter().find(|p| lower.starts_with(*p)).map(|p| format!("https://{}", &raw[p.len()..])).unwrap_or_else(|| raw.to_string());
    let u = reqwest::Url::parse(&fixed).ok()?;
    (matches!(u.scheme(), "http" | "https") && u.host_str().is_some_and(|h| !h.is_empty())).then_some(u)
}

/// Provider from the feed host (Google / Outlook / iCloud publish ICS links on known hosts).
pub fn provider_for_host(host: &str) -> &'static str {
    let h = host.to_ascii_lowercase();
    if h.ends_with("google.com") {
        "google"
    } else if h.ends_with("outlook.office365.com") || h.ends_with("outlook.live.com") || h.ends_with("outlook.com") || h.ends_with("office.com") {
        "outlook"
    } else if h.ends_with("icloud.com") {
        "icloud"
    } else {
        "ics"
    }
}

fn valid_hex(c: &str) -> bool {
    c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|ch| ch.is_ascii_hexdigit())
}

/// Download a feed; errors are phrased for the phone.
async fn fetch_ics(ctx: &Ctx, url: &str) -> Result<String, String> {
    let r = ctx.http().get(url).timeout(Duration::from_secs(20)).send().await.map_err(|e| {
        if e.is_timeout() {
            "Couldn’t download that calendar (timed out).".to_string()
        } else {
            format!("Couldn’t download that calendar ({e}).")
        }
    })?;
    let st = r.status();
    if !st.is_success() {
        return Err(format!("Couldn’t download that calendar ({st}). Check that you copied the whole address."));
    }
    let t = r.text().await.map_err(|e| format!("Couldn’t download that calendar ({e})."))?;
    check_ics_body(&t)?;
    Ok(t)
}

/// An iCalendar body starts with `BEGIN:VCALENDAR` (after an optional BOM / whitespace).
pub fn check_ics_body(t: &str) -> Result<(), String> {
    let head = t.trim_start_matches('\u{feff}').trim_start();
    if head.get(..15).is_some_and(|h| h.eq_ignore_ascii_case("BEGIN:VCALENDAR")) {
        Ok(())
    } else if head.starts_with('<') {
        Err("That address isn’t a calendar feed — it returned a web page, not iCal data.".into())
    } else {
        Err("That address isn’t a calendar feed — it didn’t return iCal data.".into())
    }
}

static ALL: OnceLock<Mutex<Vec<Event>>> = OnceLock::new();
fn all() -> &'static Mutex<Vec<Event>> {
    ALL.get_or_init(|| Mutex::new(vec![]))
}

fn zebar_file(c: &CalendarConfig) -> Option<PathBuf> {
    if let Some(p) = &c.zebar_events_file {
        return Some(PathBuf::from(p));
    }
    let rel = [".glzr", "zebar", "sketchybar-windows", "calendar-events.json"];
    let mut cands = vec![];
    if let Some(h) = dirs::home_dir() {
        cands.push(rel.iter().fold(h, |p, s| p.join(s)));
    }
    if ao_core::os::is_wsl() {
        // dev convenience: Windows profile from WSL
        if let Ok(rd) = std::fs::read_dir("/mnt/c/Users") {
            for e in rd.flatten() {
                cands.push(rel.iter().fold(e.path(), |p, s| p.join(s)));
            }
        }
    }
    cands.into_iter().find(|p| p.is_file())
}

fn parse_any_dt(s: &str) -> Option<(i64, bool, String)> {
    if let Ok(d) = DateTime::parse_from_rfc3339(s) {
        return Some((d.timestamp_millis(), false, d.to_rfc3339()));
    }
    if let Ok(d) = NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        let ms = Local.from_local_datetime(&d.and_hms_opt(0, 0, 0)?).earliest()?.timestamp_millis();
        return Some((ms, true, s.to_string()));
    }
    if let Ok(n) = NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%.f") {
        let d = Local.from_local_datetime(&n).earliest()?;
        return Some((d.timestamp_millis(), false, d.to_rfc3339()));
    }
    None
}

/// Parse Zebar's JSON (`{events:[{id,title,start,end,location,url,calendar,color}]}`).
pub fn parse_zebar(text: &str) -> Vec<Event> {
    let v: Value = serde_json::from_str(text).unwrap_or_default();
    let arr = v["events"].as_array().cloned().or_else(|| v.as_array().cloned()).unwrap_or_default();
    let s = |o: &Value, k: &str| o[k].as_str().map(String::from).filter(|s| !s.is_empty());
    arr.iter()
        .filter_map(|o| {
            let (start_ms, all_day, start) = parse_any_dt(o["start"].as_str()?)?;
            let (end_ms, _, end) = o["end"].as_str().and_then(parse_any_dt).unwrap_or((start_ms, all_day, start.clone()));
            Some(Event {
                id: s(o, "id").unwrap_or_else(|| format!("{start_ms}")),
                title: s(o, "title").unwrap_or_else(|| "(untitled)".into()),
                start,
                end,
                all_day: o["allDay"].as_bool().or(o["all_day"].as_bool()).unwrap_or(all_day),
                location: s(o, "location"),
                url: s(o, "url"),
                calendar: s(o, "calendar").unwrap_or_else(|| "Calendar".into()),
                color: s(o, "color"),
                start_ms,
                end_ms,
                editable: false,
            })
        })
        .collect()
}

// ---------------------------------------------------------------------------------------------
// ICS

#[derive(Debug, Clone, Copy)]
enum Zone {
    Utc,
    Tz(Tz),
    Floating,
}

#[derive(Debug, Clone)]
struct IcsTime {
    naive: NaiveDateTime,
    zone: Zone,
    date_only: bool,
}

impl IcsTime {
    fn at(&self, naive: NaiveDateTime) -> Option<DateTime<FixedOffset>> {
        match self.zone {
            Zone::Utc => Some(Utc.from_utc_datetime(&naive).fixed_offset()),
            Zone::Tz(tz) => tz.from_local_datetime(&naive).earliest().map(|d| d.fixed_offset()),
            Zone::Floating => Local.from_local_datetime(&naive).earliest().map(|d| d.fixed_offset()),
        }
    }
}

struct Prop {
    name: String,
    params: Vec<(String, String)>,
    value: String,
}

fn parse_prop(line: &str) -> Option<Prop> {
    // split at first ':' outside quotes
    let mut in_q = false;
    let mut idx = None;
    for (i, ch) in line.char_indices() {
        match ch {
            '"' => in_q = !in_q,
            ':' if !in_q => {
                idx = Some(i);
                break;
            }
            _ => {}
        }
    }
    let idx = idx?;
    let (head, value) = (&line[..idx], &line[idx + 1..]);
    let mut parts = head.split(';');
    let name = parts.next()?.to_ascii_uppercase();
    let params = parts.filter_map(|p| p.split_once('=')).map(|(k, v)| (k.to_ascii_uppercase(), v.trim_matches('"').to_string())).collect();
    Some(Prop { name, params, value: value.to_string() })
}

fn unescape(s: &str) -> String {
    s.replace("\\n", "\n").replace("\\N", "\n").replace("\\,", ",").replace("\\;", ";").replace("\\\\", "\\")
}

fn parse_ics_time(p: &Prop) -> Option<IcsTime> {
    let v = p.value.trim();
    let tzid = p.params.iter().find(|(k, _)| k == "TZID").map(|(_, v)| v.as_str());
    if v.len() == 8 {
        let d = NaiveDate::parse_from_str(v, "%Y%m%d").ok()?;
        return Some(IcsTime { naive: d.and_hms_opt(0, 0, 0)?, zone: Zone::Floating, date_only: true });
    }
    let (body, utc) = match v.strip_suffix('Z') {
        Some(b) => (b, true),
        None => (v, false),
    };
    let naive = NaiveDateTime::parse_from_str(body, "%Y%m%dT%H%M%S").ok()?;
    let zone = if utc {
        Zone::Utc
    } else if let Some(t) = tzid {
        t.parse::<Tz>().map(Zone::Tz).unwrap_or_else(|_| windows_tz(t).map(Zone::Tz).unwrap_or(Zone::Floating))
    } else {
        Zone::Floating
    };
    Some(IcsTime { naive, zone, date_only: false })
}

/// A few common Outlook/Exchange Windows zone names.
fn windows_tz(name: &str) -> Option<Tz> {
    let iana = match name {
        "Eastern Standard Time" | "US Eastern Standard Time" => "America/New_York",
        "Central Standard Time" => "America/Chicago",
        "Mountain Standard Time" => "America/Denver",
        "US Mountain Standard Time" => "America/Phoenix",
        "Pacific Standard Time" => "America/Los_Angeles",
        "Alaskan Standard Time" => "America/Anchorage",
        "Hawaiian Standard Time" => "Pacific/Honolulu",
        "GMT Standard Time" => "Europe/London",
        "W. Europe Standard Time" => "Europe/Berlin",
        "Romance Standard Time" => "Europe/Paris",
        "Central Europe Standard Time" => "Europe/Budapest",
        "UTC" | "Coordinated Universal Time" => "UTC",
        "India Standard Time" => "Asia/Kolkata",
        "China Standard Time" => "Asia/Shanghai",
        "Tokyo Standard Time" => "Asia/Tokyo",
        "AUS Eastern Standard Time" => "Australia/Sydney",
        _ => return None,
    };
    iana.parse().ok()
}

fn parse_duration(s: &str) -> Option<CDuration> {
    // P[n]W | P[n]DT[n]H[n]M[n]S
    let r = regex::Regex::new(r"^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$").ok()?;
    let c = r.captures(s.trim())?;
    let n = |i: usize| c.get(i).and_then(|m| m.as_str().parse::<i64>().ok()).unwrap_or(0);
    let d = CDuration::weeks(n(2)) + CDuration::days(n(3)) + CDuration::hours(n(4)) + CDuration::minutes(n(5)) + CDuration::seconds(n(6));
    Some(if c.get(1).map(|m| m.as_str()) == Some("-") { -d } else { d })
}

#[derive(Default)]
struct VEvent {
    uid: String,
    summary: String,
    location: Option<String>,
    url: Option<String>,
    start: Option<IcsTime>,
    end: Option<IcsTime>,
    duration: Option<CDuration>,
    rrule: Option<String>,
    exdates: Vec<i64>,
    recurrence_id: Option<i64>,
    cancelled: bool,
}

fn weekday(s: &str) -> Option<Weekday> {
    Some(match s {
        "MO" => Weekday::Mon,
        "TU" => Weekday::Tue,
        "WE" => Weekday::Wed,
        "TH" => Weekday::Thu,
        "FR" => Weekday::Fri,
        "SA" => Weekday::Sat,
        "SU" => Weekday::Sun,
        _ => return None,
    })
}

fn nth_weekday(year: i32, month: u32, wd: Weekday, n: i32) -> Option<NaiveDate> {
    if n > 0 {
        let first = NaiveDate::from_ymd_opt(year, month, 1)?;
        let off = (7 + wd.num_days_from_monday() as i32 - first.weekday().num_days_from_monday() as i32) % 7;
        let d = first + CDuration::days((off + (n - 1) * 7) as i64);
        (d.month() == month).then_some(d)
    } else {
        let (ny, nm) = if month == 12 { (year + 1, 1) } else { (year, month + 1) };
        let last = NaiveDate::from_ymd_opt(ny, nm, 1)? - CDuration::days(1);
        let off = (7 + last.weekday().num_days_from_monday() as i32 - wd.num_days_from_monday() as i32) % 7;
        let d = last - CDuration::days((off + (-n - 1) * 7) as i64);
        (d.month() == month).then_some(d)
    }
}

fn add_months(d: NaiveDate, m: i32) -> (i32, u32) {
    let total = d.year() * 12 + d.month0() as i32 + m;
    (total.div_euclid(12), (total.rem_euclid(12) + 1) as u32)
}

/// Expand an RRULE into occurrence start naive datetimes within `[.., until_naive]`.
fn expand(rrule: &str, start: NaiveDateTime, window_end: NaiveDateTime) -> Vec<NaiveDateTime> {
    let mut freq = "";
    let mut interval = 1i64;
    let mut count: Option<usize> = None;
    let mut until: Option<NaiveDateTime> = None;
    let mut byday: Vec<(i32, Weekday)> = vec![];
    let mut bymonthday: Vec<i32> = vec![];
    for part in rrule.split(';') {
        let Some((k, v)) = part.split_once('=') else { continue };
        match k.to_ascii_uppercase().as_str() {
            "FREQ" => freq = if v.eq_ignore_ascii_case("DAILY") { "D" } else if v.eq_ignore_ascii_case("WEEKLY") { "W" } else if v.eq_ignore_ascii_case("MONTHLY") { "M" } else if v.eq_ignore_ascii_case("YEARLY") { "Y" } else { "" },
            "INTERVAL" => interval = v.parse().unwrap_or(1).max(1),
            "COUNT" => count = v.parse().ok(),
            "UNTIL" => {
                let b = v.trim_end_matches('Z');
                until = NaiveDateTime::parse_from_str(b, "%Y%m%dT%H%M%S").ok().or_else(|| NaiveDate::parse_from_str(b, "%Y%m%d").ok().and_then(|d| d.and_hms_opt(23, 59, 59)));
            }
            "BYDAY" => {
                for d in v.split(',') {
                    let d = d.trim();
                    let (num, wd) = d.split_at(d.len().saturating_sub(2));
                    if let Some(w) = weekday(wd) {
                        byday.push((num.parse().unwrap_or(0), w));
                    }
                }
            }
            "BYMONTHDAY" => bymonthday = v.split(',').filter_map(|x| x.parse().ok()).collect(),
            _ => {}
        }
    }
    let end = until.map(|u| u.min(window_end)).unwrap_or(window_end);
    let time = start.time();
    let mut out = Vec::new();
    let max = count.unwrap_or(usize::MAX);
    let mut emitted = 0usize;
    let mut push = |dt: NaiveDateTime, out: &mut Vec<NaiveDateTime>| -> bool {
        if dt < start {
            return true;
        }
        if dt > end || emitted >= max {
            return false;
        }
        emitted += 1;
        out.push(dt);
        true
    };
    let sd = start.date();
    for i in 0..5000i64 {
        let cont = match freq {
            "D" => push((sd + CDuration::days(i * interval)).and_time(time), &mut out),
            "W" => {
                let week0 = sd - CDuration::days(sd.weekday().num_days_from_monday() as i64);
                let wk = week0 + CDuration::weeks(i * interval);
                let mut days: Vec<Weekday> = if byday.is_empty() { vec![sd.weekday()] } else { byday.iter().map(|b| b.1).collect() };
                days.sort_by_key(|d| d.num_days_from_monday());
                let mut c = true;
                for d in days {
                    if !push((wk + CDuration::days(d.num_days_from_monday() as i64)).and_time(time), &mut out) {
                        c = false;
                        break;
                    }
                }
                c
            }
            "M" => {
                let (y, m) = add_months(sd, (i * interval) as i32);
                let mut dates: Vec<NaiveDate> = vec![];
                if !byday.is_empty() {
                    for (n, wd) in &byday {
                        if *n != 0 {
                            dates.extend(nth_weekday(y, m, *wd, *n));
                        } else {
                            dates.extend((1..=5).filter_map(|k| nth_weekday(y, m, *wd, k)));
                        }
                    }
                } else if !bymonthday.is_empty() {
                    for md in &bymonthday {
                        if *md > 0 {
                            dates.extend(NaiveDate::from_ymd_opt(y, m, *md as u32));
                        } else if let Some(first) = NaiveDate::from_ymd_opt(y, m, 1) {
                            let (ny, nm) = add_months(first, 1);
                            dates.extend(NaiveDate::from_ymd_opt(ny, nm, 1).map(|d| d + CDuration::days(*md as i64)));
                        }
                    }
                } else {
                    dates.extend(NaiveDate::from_ymd_opt(y, m, sd.day()));
                }
                dates.sort();
                let first_of = NaiveDate::from_ymd_opt(y, m, 1).map(|d| d.and_time(time));
                if first_of.map(|f| f > end).unwrap_or(true) {
                    false
                } else {
                    dates.into_iter().all(|d| push(d.and_time(time), &mut out))
                }
            }
            "Y" => match NaiveDate::from_ymd_opt(sd.year() + (i * interval) as i32, sd.month(), sd.day()) {
                Some(d) => push(d.and_time(time), &mut out),
                None => true,
            },
            _ => {
                push(start, &mut out);
                false
            }
        };
        if !cont {
            break;
        }
    }
    out
}

fn fmt_time(t: &IcsTime, naive: NaiveDateTime) -> Option<(String, i64)> {
    if t.date_only {
        let ms = Local.from_local_datetime(&naive).earliest()?.timestamp_millis();
        Some((naive.date().format("%Y-%m-%d").to_string(), ms))
    } else {
        let d = t.at(naive)?;
        Some((d.to_rfc3339(), d.timestamp_millis()))
    }
}

/// Parse an ICS feed and expand recurrences into `[from_ms, to_ms]`.
pub fn parse_ics(text: &str, calendar: &str, color: Option<&str>, from_ms: i64, to_ms: i64) -> Vec<Event> {
    // unfold
    let mut lines: Vec<String> = Vec::new();
    for raw in text.split('\n') {
        let l = raw.trim_end_matches('\r');
        if (l.starts_with(' ') || l.starts_with('\t')) && !lines.is_empty() {
            lines.last_mut().unwrap().push_str(&l[1..]);
        } else {
            lines.push(l.to_string());
        }
    }
    let mut events: Vec<VEvent> = vec![];
    let mut cur: Option<VEvent> = None;
    let mut depth_other = 0;
    for l in &lines {
        if l.eq_ignore_ascii_case("BEGIN:VEVENT") {
            cur = Some(VEvent::default());
            continue;
        }
        if l.eq_ignore_ascii_case("END:VEVENT") {
            if let Some(e) = cur.take() {
                events.push(e);
            }
            continue;
        }
        let Some(e) = cur.as_mut() else { continue };
        if l.to_ascii_uppercase().starts_with("BEGIN:") {
            depth_other += 1; // VALARM etc.
            continue;
        }
        if l.to_ascii_uppercase().starts_with("END:") {
            depth_other -= 1;
            continue;
        }
        if depth_other > 0 {
            continue;
        }
        let Some(p) = parse_prop(l) else { continue };
        match p.name.as_str() {
            "UID" => e.uid = p.value.clone(),
            "SUMMARY" => e.summary = unescape(&p.value),
            "LOCATION" => e.location = Some(unescape(&p.value)).filter(|s| !s.is_empty()),
            "URL" => e.url = Some(p.value.clone()),
            "DTSTART" => e.start = parse_ics_time(&p),
            "DTEND" => e.end = parse_ics_time(&p),
            "DURATION" => e.duration = parse_duration(&p.value),
            "RRULE" => e.rrule = Some(p.value.clone()),
            "STATUS" => e.cancelled = p.value.eq_ignore_ascii_case("CANCELLED"),
            "EXDATE" => {
                for v in p.value.split(',') {
                    let pp = Prop { name: p.name.clone(), params: p.params.clone(), value: v.to_string() };
                    if let Some(t) = parse_ics_time(&pp) {
                        if let Some((_, ms)) = fmt_time(&t, t.naive) {
                            e.exdates.push(ms);
                        }
                    }
                }
            }
            "RECURRENCE-ID" => {
                if let Some(t) = parse_ics_time(&p) {
                    e.recurrence_id = fmt_time(&t, t.naive).map(|x| x.1);
                }
            }
            _ => {}
        }
    }
    let overrides: std::collections::HashSet<(String, i64)> = events.iter().filter_map(|e| e.recurrence_id.map(|r| (e.uid.clone(), r))).collect();
    let window_end = DateTime::from_timestamp_millis(to_ms).map(|d| d.naive_utc() + CDuration::days(2)).unwrap_or_default();
    let mut out = Vec::new();
    for e in events {
        if e.cancelled {
            continue;
        }
        let Some(st) = e.start.clone() else { continue };
        let span = match (&e.end, e.duration) {
            (Some(en), _) => en.naive - st.naive,
            (None, Some(d)) => d,
            (None, None) => {
                if st.date_only {
                    CDuration::days(1)
                } else {
                    CDuration::zero()
                }
            }
        };
        let starts = match (&e.rrule, e.recurrence_id) {
            (Some(r), None) => expand(r, st.naive, window_end),
            _ => vec![st.naive],
        };
        for s in starts {
            let Some((start, start_ms)) = fmt_time(&st, s) else { continue };
            if e.recurrence_id.is_none() && e.rrule.is_some() && (e.exdates.contains(&start_ms) || overrides.contains(&(e.uid.clone(), start_ms))) {
                continue;
            }
            let Some((end, end_ms)) = fmt_time(&st, s + span) else { continue };
            if end_ms < from_ms || start_ms > to_ms {
                continue;
            }
            out.push(Event {
                id: format!("{}@{}", e.uid, start_ms),
                title: if e.summary.is_empty() { "(untitled)".into() } else { e.summary.clone() },
                start,
                end,
                all_day: st.date_only,
                location: e.location.clone(),
                url: e.url.clone(),
                calendar: calendar.into(),
                color: color.map(String::from),
                start_ms,
                end_ms,
                editable: false,
            });
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------

struct Feed {
    id: String,
    name: String,
    url: String,
    color: Option<String>,
    provider: Option<String>,
    removable: bool,
}

/// config.toml feeds followed by phone-added feeds.
fn feeds(ctx: &Ctx, c: &CalendarConfig) -> Vec<Feed> {
    let mut out: Vec<Feed> = c
        .ics
        .iter()
        .map(|s| {
            let name = if s.name.is_empty() { "Calendar".to_string() } else { s.name.clone() };
            Feed { id: slug(&name), name, url: s.url.clone(), color: s.color.clone(), provider: None, removable: false }
        })
        .collect();
    for p in &store(ctx).lock().sources {
        out.push(Feed { id: p.id.clone(), name: p.name.clone(), url: p.url.clone(), color: Some(p.color.clone()), provider: Some(p.provider.clone()), removable: true });
    }
    out
}

async fn load(ctx: &Ctx) -> (Vec<Event>, Vec<SourceStatus>) {
    let c: CalendarConfig = ctx.module_config("calendar");
    let now = now_ms();
    let (from, to) = (now - 30 * 86_400_000, now + 120 * 86_400_000);
    let mut events = vec![];
    let mut sources = vec![];
    match zebar_file(&c) {
        Some(p) => match tokio::fs::read_to_string(&p).await {
            Ok(t) => {
                let ev = parse_zebar(&t);
                let mut cals: Vec<String> = ev.iter().map(|e| e.calendar.clone()).collect::<HashSet<_>>().into_iter().collect();
                cals.sort();
                sources.push(SourceStatus { id: "zebar".into(), name: "Zebar (Notion Calendar)".into(), kind: "zebar".into(), ok: true, count: ev.len(), calendars: cals, updated_ms: now, ..Default::default() });
                events.extend(ev);
            }
            Err(e) => sources.push(SourceStatus { id: "zebar".into(), name: p.display().to_string(), kind: "zebar".into(), error: Some(e.to_string()), updated_ms: now, ..Default::default() }),
        },
        None if c.zebar_events_file.is_some() => sources.push(SourceStatus { id: "zebar".into(), name: "Zebar".into(), kind: "zebar".into(), error: Some("file not found".into()), updated_ms: now, ..Default::default() }),
        None => {}
    }
    let colors = store(ctx).lock().colors.clone();
    for f in feeds(ctx, &c) {
        let Some(u) = normalize_feed_url(&f.url) else {
            sources.push(SourceStatus { id: f.id, name: f.name, kind: "ics".into(), error: Some("invalid feed URL".into()), removable: f.removable, updated_ms: now, ..Default::default() });
            continue;
        };
        let host = u.host_str().unwrap_or_default().to_string();
        let color = colors.get(&f.name).cloned().or(f.color.clone());
        let mut st = SourceStatus {
            id: f.id,
            name: f.name.clone(),
            kind: "ics".into(),
            color: color.clone(),
            provider: Some(f.provider.unwrap_or_else(|| provider_for_host(&host).into())),
            host: Some(host),
            calendars: vec![f.name.clone()],
            updated_ms: now,
            removable: f.removable,
            ..Default::default()
        };
        match fetch_ics(ctx, u.as_str()).await {
            Ok(t) => {
                let ev = parse_ics(&t, &f.name, color.as_deref(), from, to);
                st.ok = true;
                st.count = ev.len();
                events.extend(ev);
            }
            Err(e) => st.error = Some(e),
        }
        sources.push(st);
    }
    // phone recolours apply to every event of that calendar (Zebar's included)
    for e in &mut events {
        if let Some(c) = colors.get(&e.calendar) {
            e.color = Some(c.clone());
        }
    }
    events.sort_by_key(|e| (e.start_ms, e.end_ms));
    // de-duplicate (Notion exports the same event once per calendar it's shared to)
    let mut seen = HashSet::new();
    events.retain(|e| seen.insert((e.title.clone(), e.start_ms, e.end_ms)));
    (events, sources)
}

fn window(events: &[Event], from_ms: i64, to_ms: i64) -> Vec<Event> {
    events.iter().filter(|e| e.end_ms >= from_ms && e.start_ms <= to_ms).cloned().collect()
}

fn today_start_ms() -> i64 {
    Local::now().date_naive().and_hms_opt(0, 0, 0).and_then(|n| Local.from_local_datetime(&n).earliest()).map(|d| d.timestamp_millis()).unwrap_or_else(now_ms)
}

async fn refresh(ctx: &Ctx) -> Value {
    let c: CalendarConfig = ctx.module_config("calendar");
    let (events, sources) = load(ctx).await;
    let now = now_ms();
    let from = today_start_ms();
    let to = from + c.days_ahead.max(1) * 86_400_000;
    let win = window(&events, from, to);
    let upcoming: Vec<&Event> = win.iter().filter(|e| e.end_ms > now && !e.all_day).take(5).collect();
    let v = json!({ "events": win, "next": upcoming.first(), "upcoming": upcoming, "sources": sources, "range": {"from_ms": from, "to_ms": to}, "updated_ms": now });
    *all().lock() = events;
    ctx.hub().publish("calendar", &v);
    v
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/calendar", get(h_get))
        .route("/calendar/refresh", post(h_refresh))
        .route("/calendar/sources", post(h_source_add))
        .route("/calendar/sources/{id}", patch(h_source_patch).delete(h_source_delete))
        .route("/calendar/sources/{id}/refresh", post(h_source_refresh))
        .route("/calendar/settings", get(h_settings_get).put(h_settings_put))
        .route("/calendar/events", post(h_read_only))
        .route("/calendar/events/{id}", patch(h_read_only).delete(h_read_only))
        .route("/calendar/events/{id}/restore", post(h_read_only))
        .route("/calendar/events/{id}/rsvp", post(h_read_only))
        .route("/calendar/draft", post(h_draft))
        .route("/relay/wol", post(h_wol))
}

async fn h_read_only() -> ApiResult<Json<Value>> {
    Err(ApiError::unsupported("calendar sources are read-only subscriptions (ICS feeds / Zebar export): add, edit or answer events in your calendar app"))
}

async fn h_draft() -> ApiResult<Json<Value>> {
    Err(ApiError::unsupported("AI event drafting isn't available"))
}

async fn h_wol() -> ApiResult<Json<Value>> {
    Err(ApiError::unsupported("no Wake-on-LAN relay: waking the PC needs a separate always-on device on its network"))
}

fn source_view(v: &Value, id: &str) -> ApiResult<Value> {
    v["sources"].as_array().and_then(|a| a.iter().find(|s| s["id"] == id).cloned()).ok_or_else(|| ApiError::NotFound("Calendar not found".into()))
}

/// Current source list (from the last refresh) for id / name lookups.
fn find_source(ctx: &Ctx, id: &str) -> ApiResult<Value> {
    let cur = ctx.hub().latest("calendar").map(|v| (*v).clone()).unwrap_or_default();
    cur["sources"]
        .as_array()
        .and_then(|a| a.iter().find(|s| s["id"] == id || s["name"].as_str().is_some_and(|n| n.eq_ignore_ascii_case(id))).cloned())
        .ok_or_else(|| ApiError::NotFound("Calendar not found".into()))
}

fn source_names(ctx: &Ctx) -> Vec<String> {
    let c: CalendarConfig = ctx.module_config("calendar");
    feeds(ctx, &c).into_iter().map(|f| f.name).collect()
}

/// `POST /calendar/sources {name, url, color, provider?}` → `{source}` (test-fetches the feed first).
async fn h_source_add(State(ctx): State<Ctx>, Json(b): Json<Value>) -> ApiResult<Json<Value>> {
    let name = b["name"].as_str().unwrap_or("").trim().to_string();
    let color = b["color"].as_str().unwrap_or("").to_string();
    if name.is_empty() {
        return Err(ApiError::bad("Give the calendar a name"));
    }
    if source_names(&ctx).iter().any(|n| n.eq_ignore_ascii_case(&name)) {
        return Err(ApiError::Conflict(format!("You already have a calendar named “{name}”")));
    }
    if !valid_hex(&color) {
        return Err(ApiError::bad("color must be #rrggbb"));
    }
    let u = normalize_feed_url(b["url"].as_str().unwrap_or("")).ok_or_else(|| ApiError::bad("That isn’t a valid address"))?;
    fetch_ics(&ctx, u.as_str()).await.map_err(ApiError::bad)?;
    let provider = match b["provider"].as_str() {
        Some(p @ ("google" | "outlook" | "icloud")) => p.to_string(),
        _ => provider_for_host(u.host_str().unwrap_or_default()).to_string(),
    };
    let id = {
        let mut st = store(&ctx).lock();
        if st.sources.iter().any(|s| s.name.eq_ignore_ascii_case(&name)) {
            return Err(ApiError::Conflict(format!("You already have a calendar named “{name}”")));
        }
        let base = slug(&name);
        let taken = |id: &str| id == "zebar" || st.sources.iter().any(|s| s.id == id);
        let id = (1..).map(|i| if i == 1 { base.clone() } else { format!("{base}-{i}") }).find(|id| !taken(id)).unwrap_or(base);
        st.sources.push(PhoneSource { id: id.clone(), name, url: u.to_string(), color, provider, added_ms: now_ms() });
        id
    };
    save_store(&ctx)?;
    ctx.set_cap("calendar", true);
    let v = refresh(&ctx).await;
    Ok(Json(json!({"source": source_view(&v, &id)?})))
}

/// `PATCH /calendar/sources/{id} {color?, name?}` → `{source}`.
async fn h_source_patch(State(ctx): State<Ctx>, Path(id): Path<String>, Json(b): Json<Value>) -> ApiResult<Json<Value>> {
    let src = find_source(&ctx, &id)?;
    let sid = src["id"].as_str().unwrap_or_default().to_string();
    let old = src["name"].as_str().unwrap_or_default().to_string();
    let color = match b.get("color") {
        Some(c) => Some(c.as_str().filter(|c| valid_hex(c)).ok_or_else(|| ApiError::bad("color must be #rrggbb"))?.to_string()),
        None => None,
    };
    let new_name = b["name"].as_str().map(|n| n.trim().to_string()).filter(|n| *n != old);
    {
        let mut st = store(&ctx).lock();
        let phone = st.sources.iter().position(|s| s.id == sid);
        if let Some(n) = &new_name {
            if n.is_empty() {
                return Err(ApiError::bad("Give the calendar a name"));
            }
            let Some(i) = phone else {
                return Err(ApiError::Conflict(format!("“{old}” comes from config.toml; rename it there")));
            };
            if st.sources.iter().any(|s| s.id != sid && s.name.eq_ignore_ascii_case(n)) {
                return Err(ApiError::Conflict(format!("You already have a calendar named “{n}”")));
            }
            st.sources[i].name = n.clone();
        }
        if let Some(c) = color {
            match phone {
                Some(i) => st.sources[i].color = c,
                None => {
                    // a Zebar source recolours each of its calendars
                    let cals: Vec<String> = src["calendars"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
                    for cal in if cals.is_empty() { vec![old.clone()] } else { cals } {
                        st.colors.insert(cal, c.clone());
                    }
                }
            }
        }
    }
    if new_name.is_some() && source_names(&ctx).iter().filter(|n| new_name.as_ref().is_some_and(|x| n.eq_ignore_ascii_case(x))).count() > 1 {
        // clashes with a config.toml feed: undo
        let mut st = store(&ctx).lock();
        if let Some(s) = st.sources.iter_mut().find(|s| s.id == sid) {
            s.name = old.clone();
        }
        drop(st);
        return Err(ApiError::Conflict(format!("You already have a calendar named “{}”", new_name.unwrap_or_default())));
    }
    save_store(&ctx)?;
    let v = refresh(&ctx).await;
    Ok(Json(json!({"source": source_view(&v, &sid)?})))
}

/// `DELETE /calendar/sources/{id}` → `{ok}` (phone-added feeds only).
async fn h_source_delete(State(ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let src = find_source(&ctx, &id)?;
    let sid = src["id"].as_str().unwrap_or_default().to_string();
    {
        let mut st = store(&ctx).lock();
        let Some(i) = st.sources.iter().position(|s| s.id == sid) else {
            let what = if sid == "zebar" { "the Zebar export (set zebar_events_file in config.toml)" } else { "config.toml" };
            return Err(ApiError::Conflict(format!("“{}” comes from {what}; remove it there", src["name"].as_str().unwrap_or(&sid))));
        };
        let gone = st.sources.remove(i);
        st.colors.remove(&gone.name);
    }
    save_store(&ctx)?;
    refresh(&ctx).await;
    Ok(Json(json!({"ok": true})))
}

/// `POST /calendar/sources/{id}/refresh` → `{source}`.
async fn h_source_refresh(State(ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let sid = find_source(&ctx, &id)?["id"].as_str().unwrap_or_default().to_string();
    let v = refresh(&ctx).await;
    Ok(Json(json!({"source": source_view(&v, &sid)?})))
}

async fn h_settings_get(State(ctx): State<Ctx>) -> Json<Value> {
    Json(json!({"join_push": store(&ctx).lock().join_push}))
}

/// `PUT /calendar/settings {join_push}`.
async fn h_settings_put(State(ctx): State<Ctx>, Json(b): Json<Value>) -> ApiResult<Json<Value>> {
    let on = b["join_push"].as_bool().ok_or_else(|| ApiError::bad("join_push must be a boolean"))?;
    store(&ctx).lock().join_push = on;
    save_store(&ctx)?;
    Ok(Json(json!({"join_push": on})))
}

/// Events whose start is within `(now, now + lead_ms]` and that have a video link (for the
/// "Join on PC?" push): `(id, title, minutes until start)`.
pub fn join_due(events: &[Event], now: i64, lead_ms: i64) -> Vec<(String, String, i64)> {
    events
        .iter()
        .filter(|e| !e.all_day && e.start_ms > now && e.start_ms - now <= lead_ms)
        .filter(|e| crate::automations::is_video(e.url.as_deref(), e.location.as_deref()))
        .map(|e| (e.id.clone(), e.title.clone(), (e.start_ms - now + 59_999) / 60_000))
        .collect()
}

fn join_push_tick(ctx: &Ctx, sent: &mut HashMap<String, i64>) {
    if !store(ctx).lock().join_push {
        return;
    }
    let now = now_ms();
    sent.retain(|_, t| now - *t < 86_400_000);
    let due = join_due(&all().lock(), now, 150_000);
    for (id, title, min) in due {
        if sent.insert(id, now).is_none() {
            let m = if min <= 1 { "1 min".to_string() } else { format!("{min} min") };
            ctx.hub().emit("alert", json!({"level": "info", "title": format!("{title} in {m}"), "body": "Join on PC?", "source": "calendar"}));
        }
    }
}

#[derive(Deserialize)]
struct RangeQ {
    /// `YYYY-MM-DD` (local) or unix ms
    from: Option<String>,
    to: Option<String>,
}

fn parse_bound(s: &str) -> Option<i64> {
    s.parse::<i64>().ok().or_else(|| parse_any_dt(s).map(|x| x.0))
}

async fn h_get(State(ctx): State<Ctx>, Query(q): Query<RangeQ>) -> ApiResult<Json<Value>> {
    if all().lock().is_empty() {
        refresh(&ctx).await;
    }
    if q.from.is_none() && q.to.is_none() {
        return Ok(Json(ctx.hub().latest("calendar").map(|v| (*v).clone()).unwrap_or_default()));
    }
    let from = q.from.as_deref().and_then(parse_bound).unwrap_or_else(today_start_ms);
    let to = q.to.as_deref().and_then(parse_bound).map(|t| t + 86_399_999).unwrap_or(from + 14 * 86_400_000);
    Ok(Json(json!({"events": window(&all().lock(), from, to), "range": {"from_ms": from, "to_ms": to}})))
}

async fn h_refresh(State(ctx): State<Ctx>) -> Json<Value> {
    Json(refresh(&ctx).await)
}

pub fn start(ctx: &Ctx) {
    let c: CalendarConfig = ctx.module_config("calendar");
    if !c.enabled {
        ctx.set_cap("calendar", false);
        return;
    }
    let has_source = zebar_file(&c).is_some() || !c.ics.is_empty() || !store(ctx).lock().sources.is_empty();
    ctx.set_cap("calendar", has_source);
    ctx.set_cap("calendar_sources", true);
    ctx.set_cap("calendar_push", true);
    ctx.set_cap("calendar_write", false);
    ctx.set_cap("calendar_draft", false);
    ctx.set_cap("wol_relay", false);
    ctx.actions().register(ao_core::actions::spec("calendar.refresh", "Refresh calendar events"), |ctx, _| async move {
        let v = refresh(&ctx).await;
        Ok(json!({"next": v["next"], "upcoming": v["upcoming"], "sources": v["sources"]}))
    });
    let ctx = ctx.clone();
    tokio::spawn(async move {
        let mut last_mtime = None;
        let mut last_full = std::time::Instant::now() - Duration::from_secs(86_400);
        let mut join_sent = HashMap::new();
        loop {
            let c: CalendarConfig = ctx.module_config("calendar");
            let mtime = zebar_file(&c).and_then(|p| std::fs::metadata(p).ok()).and_then(|m| m.modified().ok());
            // re-read when Zebar's export changes, or on the interval (ICS feeds), or at midnight rollover
            if mtime != last_mtime || last_full.elapsed() >= Duration::from_secs(c.interval_min.max(2) * 60) {
                last_mtime = mtime;
                last_full = std::time::Instant::now();
                refresh(&ctx).await;
                if zebar_file(&c).is_some() || !c.ics.is_empty() || !store(&ctx).lock().sources.is_empty() {
                    ctx.set_cap("calendar", true);
                }
            }
            join_push_tick(&ctx, &mut join_sent);
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zebar_json() {
        let t = r##"{"events":[{"id":"a","title":"Game","start":"2026-11-29T12:00:00.000-05:00","end":"2026-11-29T14:30:00.000-05:00","location":"","calendar":"Personal","color":"#cba6f7"},{"id":"b","title":"Holiday","start":"2026-12-25","end":"2026-12-26","calendar":"US"}]}"##;
        let e = parse_zebar(t);
        assert_eq!(e.len(), 2);
        assert_eq!(e[0].location, None);
        assert_eq!(e[0].end_ms - e[0].start_ms, 150 * 60 * 1000);
        assert!(e[1].all_day);
    }

    #[test]
    fn ics_basic_and_rrule() {
        let ics = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:1\r\nSUMMARY:Standup\\, daily\r\nDTSTART;TZID=America/New_York:20250106T093000\r\nDTEND;TZID=America/New_York:20250106T094500\r\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=6\r\nEXDATE;TZID=America/New_York:20250108T093000\r\nBEGIN:VALARM\r\nTRIGGER:-PT5M\r\nEND:VALARM\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:2\r\nSUMMARY:All day\r\nDTSTART;VALUE=DATE:20250110\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:3\r\nSUMMARY:Long \r\n line\r\nDTSTART:20250107T150000Z\r\nDURATION:PT1H30M\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        let from = DateTime::parse_from_rfc3339("2025-01-01T00:00:00Z").unwrap().timestamp_millis();
        let to = DateTime::parse_from_rfc3339("2025-02-01T00:00:00Z").unwrap().timestamp_millis();
        let ev = parse_ics(ics, "Work", None, from, to);
        let standups: Vec<_> = ev.iter().filter(|e| e.title == "Standup, daily").collect();
        assert_eq!(standups.len(), 5, "{standups:#?}"); // 6 minus EXDATE
        assert_eq!(standups[0].start, "2025-01-06T09:30:00-05:00");
        let all_day = ev.iter().find(|e| e.title == "All day").unwrap();
        assert!(all_day.all_day);
        assert_eq!(all_day.end, "2025-01-11");
        let long = ev.iter().find(|e| e.title == "Long line").unwrap();
        assert_eq!(long.end_ms - long.start_ms, 90 * 60 * 1000);
    }

    #[test]
    fn monthly_nth() {
        let s = NaiveDate::from_ymd_opt(2025, 1, 14).unwrap().and_hms_opt(10, 0, 0).unwrap();
        let end = NaiveDate::from_ymd_opt(2025, 4, 30).unwrap().and_hms_opt(0, 0, 0).unwrap();
        let v = expand("FREQ=MONTHLY;BYDAY=2TU", s, end);
        let days: Vec<u32> = v.iter().map(|d| d.day()).collect();
        assert_eq!(days, vec![14, 11, 11, 8]);
        let v = expand("FREQ=MONTHLY;BYDAY=-1FR;UNTIL=20250301T000000Z", s, end);
        assert_eq!(v.iter().map(|d| d.day()).collect::<Vec<_>>(), vec![31, 28]);
    }

    #[test]
    fn feed_helpers() {
        assert_eq!(slug("US Holidays"), "us-holidays");
        assert_eq!(slug("  ** "), "calendar");
        assert_eq!(normalize_feed_url("webcal://p42-caldav.icloud.com/published/2/abc").unwrap().as_str(), "https://p42-caldav.icloud.com/published/2/abc");
        assert_eq!(normalize_feed_url("WEBCALS://x.com/a.ics").unwrap().scheme(), "https");
        assert!(normalize_feed_url("not a url").is_none());
        assert!(normalize_feed_url("ftp://x.com/a.ics").is_none());
        assert!(normalize_feed_url("file:///C:/a.ics").is_none());
        assert_eq!(provider_for_host("calendar.google.com"), "google");
        assert_eq!(provider_for_host("outlook.office365.com"), "outlook");
        assert_eq!(provider_for_host("p42-caldav.icloud.com"), "icloud");
        assert_eq!(provider_for_host("example.org"), "ics");
        assert!(valid_hex("#A1b2C3") && !valid_hex("A1B2C3") && !valid_hex("#12345g"));
        assert!(check_ics_body("\u{feff}\r\nBEGIN:VCALENDAR\r\nVERSION:2.0").is_ok());
        assert!(check_ics_body("begin:vcalendar").is_ok());
        assert!(check_ics_body("<!doctype html><html>").unwrap_err().contains("web page"));
        assert!(check_ics_body("{}").is_err());
    }

    #[test]
    fn join_push_window() {
        let mk = |id: &str, start: i64, url: Option<&str>, all_day: bool| Event {
            id: id.into(),
            title: id.into(),
            start: String::new(),
            end: String::new(),
            all_day,
            location: None,
            url: url.map(String::from),
            calendar: "Work".into(),
            color: None,
            start_ms: start,
            end_ms: start + 1_800_000,
            editable: false,
        };
        let now = 1_000_000;
        let ev = vec![
            mk("soon", now + 120_000, Some("https://meet.google.com/x"), false),
            mk("late", now + 400_000, Some("https://zoom.us/j/1"), false),
            mk("phone", now + 60_000, Some("tel:+1555"), false),
            mk("allday", now + 60_000, Some("https://zoom.us/j/1"), true),
            mk("started", now - 1, Some("https://zoom.us/j/1"), false),
        ];
        assert_eq!(join_due(&ev, now, 150_000), vec![("soon".to_string(), "soon".to_string(), 2)]);
    }
}
