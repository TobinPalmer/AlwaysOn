//! Timeline extensions on top of `ctx.timeline()` (ao-core owns the ring + JSONL file):
//!
//! * per-device acknowledgement ("reviewed") state → `acked` on entries, `unread` on `GET /timeline`,
//!   `POST /timeline/ack`;
//! * mute rules (`[timeline] mutes` in config.toml) → `muted` on entries; push skips muted entries;
//! * `GET /timeline/{id}` and `GET /timeline/days` (calendar dots, read from the JSONL file).
//!
//! Ack state lives in `<data>/timeline_acks.json`: per device a watermark (`before_ms`: every
//! warning/error older than it counts as reviewed), explicit ids, and explicit un-acks that
//! override the watermark.

use ao_core::timeline::{Level, TimelineEntry, TimelineQuery};
use ao_core::{ApiError, ApiResult, Ctx};
use axum::extract::{Path, Query, State};
use axum::routing::{delete, get, post};
use axum::{Extension, Json, Router};
use chrono::TimeZone;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::OnceLock;

use crate::auth::AuthedDevice;

// ------------------------------------------------------------------ pure helpers

/// Same as the PWA's `kindKey`: digit runs (incl. `1.5`, `12:30`, `1,234`) fold to `#`, trimmed.
pub fn kind_key(title: &str) -> String {
    let mut out = String::with_capacity(title.len());
    let chars: Vec<char> = title.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i].is_ascii_digit() {
            while i < chars.len() && chars[i].is_ascii_digit() {
                i += 1;
            }
            // ([.,:]\d+)*
            while i + 1 < chars.len() && matches!(chars[i], '.' | ',' | ':') && chars[i + 1].is_ascii_digit() {
                i += 1;
                while i < chars.len() && chars[i].is_ascii_digit() {
                    i += 1;
                }
            }
            out.push('#');
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    out.trim().to_string()
}

pub fn is_attention(l: Level) -> bool {
    matches!(l, Level::Warning | Level::Error)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct AckState {
    #[serde(default)]
    pub before_ms: i64,
    #[serde(default)]
    pub ids: BTreeSet<String>,
    #[serde(default)]
    pub unacked: BTreeSet<String>,
}

impl AckState {
    pub fn acked(&self, e: &TimelineEntry) -> bool {
        if self.unacked.contains(&e.id) {
            return false;
        }
        self.ids.contains(&e.id) || (is_attention(e.level) && e.ts < self.before_ms)
    }

    fn covered_by_watermark(&self, e: &TimelineEntry) -> bool {
        is_attention(e.level) && e.ts < self.before_ms
    }

    /// Apply an ack/un-ack. `entries` = known entries (the ring); `ids` may name entries that are no
    /// longer in it. Returns how many entries changed state.
    pub fn apply(&mut self, entries: &[TimelineEntry], ids: Option<&[String]>, before: Option<i64>, value: bool) -> usize {
        let idset: BTreeSet<&str> = ids.unwrap_or_default().iter().map(String::as_str).collect();
        let mut count = 0;
        let mut seen: BTreeSet<&str> = BTreeSet::new();
        for e in entries {
            let by_id = idset.contains(e.id.as_str());
            let by_before = before.is_some_and(|b| e.ts < b && is_attention(e.level));
            if !(by_id || by_before) {
                continue;
            }
            seen.insert(e.id.as_str());
            let was = self.acked(e);
            if value {
                // `by_before` entries are covered once the watermark moves (below)
                self.unacked.remove(&e.id);
                if by_id {
                    self.ids.insert(e.id.clone());
                }
            } else {
                self.ids.remove(&e.id);
                if self.covered_by_watermark(e) {
                    self.unacked.insert(e.id.clone());
                }
            }
            if was != value {
                count += 1;
            }
        }
        if value {
            if let Some(b) = before {
                self.before_ms = self.before_ms.max(b);
            }
        }
        // ids that aren't in the ring (older entries still in the file)
        for id in idset.iter().filter(|id| !seen.contains(*id)) {
            let was = self.ids.contains(*id) && !self.unacked.contains(*id);
            if value {
                self.unacked.remove(*id);
                self.ids.insert(id.to_string());
            } else {
                self.ids.remove(*id);
                self.unacked.insert(id.to_string());
            }
            if was != value {
                count += 1;
            }
        }
        count
    }

    /// Drop ids that are gone from the ring once the sets grow large.
    fn prune(&mut self, live: &BTreeSet<&str>) {
        if self.ids.len() + self.unacked.len() > 2000 {
            self.ids.retain(|i| live.contains(i.as_str()));
            self.unacked.retain(|i| live.contains(i.as_str()));
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MuteRule {
    pub id: String,
    pub source: String,
    /// Title with digits folded to `#` (see [`kind_key`]).
    #[serde(rename = "match")]
    pub matcher: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub created_ms: i64,
}

impl MuteRule {
    pub fn matches(&self, source: &str, title: &str) -> bool {
        self.source == source && self.matcher == kind_key(title)
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct TimelineConfig {
    pub mutes: Vec<MuteRule>,
}

pub fn mutes(ctx: &Ctx) -> Vec<MuteRule> {
    ctx.module_config::<TimelineConfig>("timeline").mutes
}

pub fn is_muted(rules: &[MuteRule], source: &str, title: &str) -> bool {
    rules.iter().any(|r| r.matches(source, title))
}

/// Count entries per local day. `since`/`until` exclusive (ms). Days ascending.
pub fn day_counts<Tz: TimeZone>(
    entries: impl Iterator<Item = TimelineEntry>,
    since: i64,
    until: i64,
    tz: &Tz,
    acks: &AckState,
    rules: &[MuteRule],
) -> Vec<Value>
where
    Tz::Offset: std::fmt::Display,
{
    let mut map: BTreeMap<String, (u64, u64)> = BTreeMap::new();
    for e in entries {
        if e.ts <= since || e.ts >= until {
            continue;
        }
        let Some(dt) = tz.timestamp_millis_opt(e.ts).single() else { continue };
        let key = dt.format("%Y-%m-%d").to_string();
        let v = map.entry(key).or_default();
        v.0 += 1;
        if is_attention(e.level) && !acks.acked(&e) && !is_muted(rules, &e.source, &e.title) {
            v.1 += 1;
        }
    }
    map.into_iter().map(|(date, (count, attention))| json!({ "date": date, "count": count, "attention": attention })).collect()
}

/// Lines of the JSONL file → entries (bad lines skipped).
pub fn parse_jsonl(text: &str) -> impl Iterator<Item = TimelineEntry> + '_ {
    text.lines().filter_map(|l| serde_json::from_str::<TimelineEntry>(l).ok())
}

// ------------------------------------------------------------------ ack store

#[derive(Default, Serialize, Deserialize)]
struct AckStore {
    #[serde(default)]
    devices: HashMap<String, AckState>,
}

static ACKS: OnceLock<Mutex<AckStore>> = OnceLock::new();

fn acks_file(ctx: &Ctx) -> std::path::PathBuf {
    ctx.paths().data.join("timeline_acks.json")
}

fn store(ctx: &Ctx) -> &'static Mutex<AckStore> {
    ACKS.get_or_init(|| {
        let s = std::fs::read_to_string(acks_file(ctx)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        Mutex::new(s)
    })
}

fn save_store(ctx: &Ctx, s: &AckStore) {
    let path = acks_file(ctx);
    let tmp = path.with_extension("json.tmp");
    if let Ok(text) = serde_json::to_string(s) {
        if std::fs::write(&tmp, text).is_ok() {
            let _ = std::fs::rename(&tmp, &path);
        }
    }
}

pub fn ack_state(ctx: &Ctx, device: &str) -> AckState {
    store(ctx).lock().devices.get(device).cloned().unwrap_or_default()
}

/// Forget a device's ack state (on unpair).
pub fn forget_device(ctx: &Ctx, device: &str) {
    let mut s = store(ctx).lock();
    if s.devices.remove(device).is_some() {
        save_store(ctx, &s);
    }
}

fn ring(ctx: &Ctx) -> Vec<TimelineEntry> {
    ctx.timeline().recent(100_000)
}

fn decorate(e: &TimelineEntry, acks: &AckState, rules: &[MuteRule]) -> Value {
    let mut v = serde_json::to_value(e).unwrap_or_default();
    if let Some(o) = v.as_object_mut() {
        o.insert("acked".into(), json!(acks.acked(e)));
        o.insert("muted".into(), json!(is_muted(rules, &e.source, &e.title)));
    }
    v
}

/// Unacked, unmuted warning/error entries for a device (bounded by the in-memory ring).
pub fn unread(entries: &[TimelineEntry], acks: &AckState, rules: &[MuteRule]) -> usize {
    entries.iter().filter(|e| is_attention(e.level) && !acks.acked(e) && !is_muted(rules, &e.source, &e.title)).count()
}

// ------------------------------------------------------------------ handlers

#[derive(Deserialize)]
struct ListParams {
    #[serde(default = "default_limit")]
    limit: usize,
    since: Option<i64>,
    before: Option<i64>,
    source: Option<String>,
    level: Option<String>,
    q: Option<String>,
    /// `false` = only entries this device hasn't reviewed; `true` = only reviewed ones.
    acked: Option<bool>,
    /// `false` hides muted entries.
    muted: Option<bool>,
}
fn default_limit() -> usize {
    100
}

fn csv(s: Option<&str>) -> impl Iterator<Item = &str> {
    s.unwrap_or("").split(',').map(str::trim).filter(|x| !x.is_empty())
}

async fn list(State(ctx): State<Ctx>, Extension(me): Extension<AuthedDevice>, Query(p): Query<ListParams>) -> Json<Value> {
    let limit = p.limit.clamp(1, 500);
    let q = TimelineQuery {
        since: p.since,
        before: p.before,
        sources: csv(p.source.as_deref()).map(String::from).collect(),
        levels: csv(p.level.as_deref()).filter_map(Level::parse).collect(),
        q: p.q,
        limit: usize::MAX,
    };
    let acks = ack_state(&ctx, &me.id);
    let rules = mutes(&ctx);
    let all = ring(&ctx);
    let entries: Vec<Value> = all
        .iter()
        .filter(|e| q.matches(e))
        .filter(|e| p.acked.is_none_or(|a| acks.acked(e) == a))
        .filter(|e| p.muted.is_none_or(|m| is_muted(&rules, &e.source, &e.title) == m))
        .take(limit)
        .map(|e| decorate(e, &acks, &rules))
        .collect();
    Json(json!({ "entries": entries, "unread": unread(&all, &acks, &rules) }))
}

fn find_entry(ctx: &Ctx, id: &str) -> Option<TimelineEntry> {
    if let Some(e) = ring(ctx).into_iter().find(|e| e.id == id) {
        return Some(e);
    }
    let text = std::fs::read_to_string(ctx.paths().data.join("timeline.jsonl")).ok()?;
    let found = parse_jsonl(&text).find(|e| e.id == id);
    found
}

async fn get_one(State(ctx): State<Ctx>, Extension(me): Extension<AuthedDevice>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let e = find_entry(&ctx, &id).ok_or_else(|| ApiError::NotFound("That event is no longer in the timeline".into()))?;
    Ok(Json(decorate(&e, &ack_state(&ctx, &me.id), &mutes(&ctx))))
}

#[derive(Deserialize)]
struct AckBody {
    ids: Option<Vec<String>>,
    #[serde(alias = "before_ts")]
    all_before_ms: Option<i64>,
    acked: Option<bool>,
}

async fn ack(State(ctx): State<Ctx>, Extension(me): Extension<AuthedDevice>, Json(b): Json<AckBody>) -> ApiResult<Json<Value>> {
    let ids = b.ids.filter(|v| !v.is_empty());
    let before = b.all_before_ms.filter(|t| *t > 0);
    if ids.is_none() && before.is_none() {
        return Err(ApiError::bad("ids or all_before_ms required"));
    }
    if ids.as_ref().is_some_and(|v| v.len() > 1000) {
        return Err(ApiError::bad("At most 1000 ids at a time"));
    }
    let entries = ring(&ctx);
    let (count, st) = {
        let mut s = store(&ctx).lock();
        let st = s.devices.entry(me.id.clone()).or_default();
        let count = st.apply(&entries, ids.as_deref(), before, b.acked.unwrap_or(true));
        let live: BTreeSet<&str> = entries.iter().map(|e| e.id.as_str()).collect();
        st.prune(&live);
        let st = st.clone();
        save_store(&ctx, &s);
        (count, st)
    };
    let unread = unread(&entries, &st, &mutes(&ctx));
    ctx.hub().emit("timeline.ack", json!({ "device": me.id, "count": count, "unread": unread }));
    Ok(Json(json!({ "ok": true, "count": count, "unread": unread })))
}

#[derive(Deserialize)]
struct DaysParams {
    since: Option<i64>,
    until: Option<i64>,
}

async fn days(State(ctx): State<Ctx>, Extension(me): Extension<AuthedDevice>, Query(p): Query<DaysParams>) -> Json<Value> {
    let since = p.since.unwrap_or_else(|| ao_core::now_ms() - 62 * 86_400_000);
    let until = p.until.unwrap_or(i64::MAX);
    let acks = ack_state(&ctx, &me.id);
    let rules = mutes(&ctx);
    let path = ctx.paths().data.join("timeline.jsonl");
    let text = tokio::task::spawn_blocking(move || std::fs::read_to_string(path).unwrap_or_default()).await.unwrap_or_default();
    // The file holds everything in the ring (plus older history); dedupe by id just in case.
    let mut seen = BTreeSet::new();
    let entries = parse_jsonl(&text).filter(|e| seen.insert(e.id.clone())).collect::<Vec<_>>();
    Json(json!({ "days": day_counts(entries.into_iter(), since, until, &chrono::Local, &acks, &rules) }))
}

async fn list_mutes(State(ctx): State<Ctx>) -> Json<Value> {
    Json(json!({ "rules": mutes(&ctx) }))
}

#[derive(Deserialize)]
struct MuteBody {
    source: String,
    #[serde(rename = "match")]
    matcher: String,
    label: Option<String>,
}

async fn add_mute(State(ctx): State<Ctx>, Json(b): Json<MuteBody>) -> ApiResult<Json<MuteRule>> {
    let source = b.source.trim().to_string();
    let matcher = b.matcher.trim().to_string();
    if source.is_empty() || matcher.is_empty() {
        return Err(ApiError::bad("source and match are required"));
    }
    if source.len() > 64 || matcher.len() > 300 {
        return Err(ApiError::bad("source or match is too long"));
    }
    let mut cfg: TimelineConfig = ctx.module_config("timeline");
    if let Some(r) = cfg.mutes.iter().find(|r| r.source == source && r.matcher == matcher) {
        return Ok(Json(r.clone()));
    }
    if cfg.mutes.len() >= 200 {
        return Err(ApiError::Conflict("Too many mute rules; remove some first".into()));
    }
    let label = b.label.map(|l| l.trim().chars().take(200).collect::<String>()).filter(|l| !l.is_empty()).unwrap_or_else(|| matcher.clone());
    let rule = MuteRule { id: format!("mu{}", &uuid::Uuid::new_v4().simple().to_string()[..12]), source, matcher, label, created_ms: ao_core::now_ms() };
    cfg.mutes.push(rule.clone());
    ctx.save_module_config("timeline", &cfg)?;
    Ok(Json(rule))
}

async fn delete_mute(State(ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let mut cfg: TimelineConfig = ctx.module_config("timeline");
    let before = cfg.mutes.len();
    cfg.mutes.retain(|r| r.id != id);
    if cfg.mutes.len() == before {
        return Err(ApiError::NotFound("No such rule".into()));
    }
    ctx.save_module_config("timeline", &cfg)?;
    Ok(Json(json!({ "ok": true })))
}

pub fn routes() -> Router<Ctx> {
    Router::new()
        .route("/timeline", get(list))
        .route("/timeline/ack", post(ack))
        .route("/timeline/days", get(days))
        .route("/timeline/mutes", get(list_mutes).post(add_mute))
        .route("/timeline/mutes/{id}", delete(delete_mute))
        .route("/timeline/{id}", get(get_one))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(id: &str, ts: i64, level: Level, title: &str) -> TimelineEntry {
        TimelineEntry { id: id.into(), ts, source: "miner".into(), level, title: title.into(), detail: None }
    }

    #[test]
    fn kind_key_folds_numbers() {
        assert_eq!(kind_key("GPU reached 83°C"), "GPU reached #°C");
        assert_eq!(kind_key(" 11 updates available "), "# updates available");
        assert_eq!(kind_key("Slept 7:12, 1.5 GB, 1,234 items"), "Slept #, # GB, # items");
        assert_eq!(kind_key("v0.9.2."), "v#.");
        assert_eq!(kind_key("no digits"), "no digits");
    }

    #[test]
    fn ack_ids_and_watermark() {
        let ring = vec![e("a", 100, Level::Warning, "x"), e("b", 200, Level::Info, "y"), e("c", 300, Level::Error, "z")];
        let mut st = AckState::default();
        assert_eq!(st.apply(&ring, Some(&["b".into()]), None, true), 1);
        assert!(st.acked(&ring[1]));
        // watermark acks attention entries only
        assert_eq!(st.apply(&ring, None, Some(250), true), 1);
        assert!(st.acked(&ring[0]));
        assert!(!st.acked(&ring[2]));
        assert_eq!(st.before_ms, 250);
        // un-ack an entry covered by the watermark
        assert_eq!(st.apply(&ring, Some(&["a".into()]), None, false), 1);
        assert!(!st.acked(&ring[0]));
        assert_eq!(unread(&ring, &st, &[]), 2);
        // re-ack
        assert_eq!(st.apply(&ring, Some(&["a".into()]), None, true), 1);
        assert!(st.acked(&ring[0]));
        // repeated ack counts nothing
        assert_eq!(st.apply(&ring, Some(&["a".into()]), None, true), 0);
        // un-ack everything before 400 (only `a` was acked; `c` is past the watermark)
        assert_eq!(st.apply(&ring, None, Some(400), false), 1);
        assert!(!st.acked(&ring[0]) && !st.acked(&ring[2]));
        // unknown id outside the ring
        assert_eq!(st.apply(&ring, Some(&["old".into()]), None, true), 1);
        assert!(st.ids.contains("old"));
    }

    #[test]
    fn mutes_match_kind() {
        let rules = vec![MuteRule { id: "m".into(), source: "miner".into(), matcher: "GPU reached #°C".into(), label: "".into(), created_ms: 0 }];
        assert!(is_muted(&rules, "miner", "GPU reached 91°C"));
        assert!(!is_muted(&rules, "perf", "GPU reached 91°C"));
        assert!(!is_muted(&rules, "miner", "GPU cooled"));
        let ring = vec![e("a", 1, Level::Warning, "GPU reached 90°C"), e("b", 2, Level::Error, "Crash")];
        assert_eq!(unread(&ring, &AckState::default(), &rules), 1);
    }

    #[test]
    fn days_group_local() {
        let tz = chrono::FixedOffset::east_opt(0).unwrap();
        let day = 86_400_000;
        let ring = vec![e("a", 10, Level::Warning, "w"), e("b", 20, Level::Info, "i"), e("c", day + 5, Level::Error, "x")];
        let mut st = AckState::default();
        st.ids.insert("c".into());
        let d = day_counts(ring.into_iter(), 0, i64::MAX, &tz, &st, &[]);
        assert_eq!(d, vec![json!({"date":"1970-01-01","count":2,"attention":1}), json!({"date":"1970-01-02","count":1,"attention":0})]);
    }

    #[test]
    fn parse_jsonl_skips_bad_lines() {
        let text = "{\"id\":\"a\",\"ts\":1,\"source\":\"s\",\"level\":\"warn\",\"title\":\"t\"}\nnot json\n";
        let v: Vec<_> = parse_jsonl(text).collect();
        assert_eq!(v.len(), 1);
        assert_eq!(v[0].level, Level::Warning);
    }
}
