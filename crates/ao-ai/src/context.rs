//! Compact JSON digest of the live hub state + action list for prompts.
use ao_core::Ctx;
use serde_json::{json, Map, Value};

/// Topics included in the digest, in priority order (later ones are dropped first when the
/// digest is too large).
const TOPICS: &[&str] = &[
    "system", "perf", "miner", "packages", "media", "weather", "calendar", "network", "audio", "display", "processes", "windows", "vpn", "camera",
    "mic", "screen", "airpods", "usage.ai",
];

/// Keys never worth sending (bulky / private / useless to a model).
const DROP_KEYS: &[&str] = &["artwork_url", "icon", "mac", "ipv6", "thumbnail", "image", "token", "password", "secret", "cookie", "api_key"];

pub struct DigestOpts {
    pub timeline: usize,
    /// Approx max characters of the serialized digest.
    pub max_chars: usize,
    /// Restrict to these topics (None = all known).
    pub topics: Option<&'static [&'static str]>,
}

impl Default for DigestOpts {
    fn default() -> Self {
        Self { timeline: 20, max_chars: 7000, topics: None }
    }
}

fn round(f: f64) -> Value {
    let r = if f.abs() >= 100.0 { f.round() } else { (f * 10.0).round() / 10.0 };
    if r.fract() == 0.0 && r.abs() < 1e15 {
        json!(r as i64)
    } else {
        json!(r)
    }
}

/// Generic size reduction: round floats, truncate strings/arrays, drop nulls/empties.
pub fn compact(v: &Value, depth: usize, max_arr: usize) -> Value {
    match v {
        Value::Number(n) => match n.as_f64() {
            Some(f) if n.is_f64() => round(f),
            _ => v.clone(),
        },
        Value::String(s) => {
            if s.chars().count() > 200 {
                Value::String(s.chars().take(200).collect::<String>() + "…")
            } else {
                v.clone()
            }
        }
        Value::Array(a) => {
            if depth > 5 {
                return json!(format!("[{} items]", a.len()));
            }
            let mut out: Vec<Value> = a.iter().take(max_arr).map(|x| compact(x, depth + 1, max_arr)).collect();
            if a.len() > max_arr {
                out.push(json!(format!("…+{} more", a.len() - max_arr)));
            }
            Value::Array(out)
        }
        Value::Object(o) => {
            if depth > 5 {
                return json!("{…}");
            }
            let mut m = Map::new();
            for (k, x) in o {
                if DROP_KEYS.iter().any(|d| k.eq_ignore_ascii_case(d)) || k.starts_with("can_") {
                    continue;
                }
                match x {
                    Value::Null => continue,
                    Value::Array(a) if a.is_empty() => continue,
                    Value::Object(oo) if oo.is_empty() => continue,
                    _ => {}
                }
                m.insert(k.clone(), compact(x, depth + 1, max_arr));
            }
            Value::Object(m)
        }
        _ => v.clone(),
    }
}

/// Topic-specific shaping where we know the schema (docs/API.md); falls back to `compact`.
fn shape(topic: &str, v: &Value) -> Value {
    match topic {
        "system" => {
            let mut s = v.clone();
            if let Some(cpu) = s.get_mut("cpu").and_then(Value::as_object_mut) {
                if let Some(pc) = cpu.remove("per_core").and_then(|p| p.as_array().cloned()) {
                    let max = pc.iter().filter_map(Value::as_f64).fold(0.0, f64::max);
                    cpu.insert("max_core".into(), json!(max));
                }
            }
            for key in ["mem"] {
                if let Some(m) = s.get_mut(key).and_then(Value::as_object_mut) {
                    if let (Some(u), Some(t)) = (m.get("used").and_then(Value::as_f64), m.get("total").and_then(Value::as_f64)) {
                        if t > 0.0 {
                            m.insert("used_pct".into(), json!((u / t * 1000.0).round() / 10.0));
                            m.insert("used_gb".into(), json!((u / 1e9 * 10.0).round() / 10.0));
                            m.insert("total_gb".into(), json!((t / 1e9 * 10.0).round() / 10.0));
                            m.remove("used");
                            m.remove("total");
                        }
                    }
                }
            }
            if let Some(disks) = s.get_mut("disks").and_then(Value::as_array_mut) {
                for d in disks.iter_mut() {
                    if let Some(o) = d.as_object_mut() {
                        if let (Some(u), Some(t)) = (o.get("used").and_then(Value::as_f64), o.get("total").and_then(Value::as_f64)) {
                            if t > 0.0 {
                                let pct = (u / t * 1000.0).round() / 10.0;
                                let free = ((t - u) / 1e9).round();
                                o.insert("used_pct".into(), json!(pct));
                                o.insert("free_gb".into(), json!(free));
                                o.remove("used");
                                o.remove("total");
                            }
                        }
                    }
                }
            }
            compact(&s, 0, 6)
        }
        "packages" => {
            let managers = v.get("managers").and_then(Value::as_array).cloned().unwrap_or_default();
            let ms: Vec<Value> = managers
                .iter()
                .filter(|m| m.get("available").and_then(Value::as_bool).unwrap_or(true))
                .map(|m| {
                    let ups = m.get("updates").and_then(Value::as_array).cloned().unwrap_or_default();
                    let names: Vec<Value> = ups
                        .iter()
                        .take(6)
                        .map(|u| {
                            json!(format!(
                                "{} {}→{}",
                                u.get("name").or(u.get("id")).and_then(Value::as_str).unwrap_or("?"),
                                u.get("current").and_then(Value::as_str).unwrap_or("?"),
                                u.get("latest").and_then(Value::as_str).unwrap_or("?")
                            ))
                        })
                        .collect();
                    json!({"id": m.get("id"), "updates": ups.len(), "examples": names, "checking": m.get("checking")})
                })
                .collect();
            compact(&json!({"managers": ms, "last_check_ms": v.get("last_check_ms"), "job": v.get("job")}), 0, 8)
        }
        "windows" => {
            let wins = v.get("windows").and_then(Value::as_array).cloned().unwrap_or_default();
            let focused = wins.iter().find(|w| w.get("focused").and_then(Value::as_bool) == Some(true)).cloned();
            let apps: Vec<Value> = wins.iter().filter_map(|w| w.get("app").cloned()).take(12).collect();
            compact(&json!({"focused": focused.map(|f| json!({"title": f.get("title"), "app": f.get("app")})), "open_apps": apps, "count": wins.len()}), 0, 12)
        }
        "processes" => {
            let mut c = v.clone();
            if let Some(list) = c.get_mut("processes").or(None).and_then(Value::as_array_mut) {
                list.truncate(10);
            }
            compact(&c, 0, 10)
        }
        _ => compact(v, 0, 8),
    }
}

fn rel(ts: i64, now: i64) -> String {
    let s = ((now - ts) / 1000).max(0);
    match s {
        0..=59 => format!("-{s}s"),
        60..=3599 => format!("-{}m", s / 60),
        3600..=86399 => format!("-{}h{}m", s / 3600, (s % 3600) / 60),
        _ => format!("-{}d", s / 86400),
    }
}

/// Recent timeline entries, compact, oldest first.
pub fn timeline(ctx: &Ctx, limit: usize, since_ms: Option<i64>) -> Vec<Value> {
    let now = ao_core::now_ms();
    let mut v: Vec<Value> = ctx
        .timeline()
        .recent(limit)
        .into_iter()
        .filter(|e| since_ms.map(|s| e.ts >= s).unwrap_or(true))
        .map(|e| {
            let mut o = json!({"t": rel(e.ts, now), "src": e.source, "lvl": e.level, "title": e.title});
            if let Some(d) = e.detail {
                o["detail"] = json!(d.chars().take(160).collect::<String>());
            }
            o
        })
        .collect();
    v.reverse();
    v
}

/// Build the digest object.
pub fn digest(ctx: &Ctx, opts: &DigestOpts) -> Value {
    let snap = ctx.hub().snapshot();
    let topics: Vec<&str> = opts.topics.map(|t| t.to_vec()).unwrap_or_else(|| TOPICS.to_vec());
    let mut state = Map::new();
    for t in &topics {
        if let Some(v) = snap.get(*t) {
            let s = shape(t, v);
            if !s.is_null() {
                state.insert((*t).to_string(), s);
            }
        }
    }
    let caps: Vec<String> = ctx.caps().into_iter().filter(|(_, v)| *v).map(|(k, _)| k).collect();
    let now = chrono::Local::now();
    let mut d = json!({
        "now": now.format("%a %Y-%m-%d %H:%M %Z").to_string(),
        "machine": {"name": ctx.config().name.unwrap_or_else(ao_core::os::hostname), "os": ao_core::os::OS},
        "state": state,
        "caps": caps,
    });
    if opts.timeline > 0 {
        d["timeline"] = json!(timeline(ctx, opts.timeline, None));
    }
    // shrink to budget: trim timeline, then drop low-priority topics
    let mut tl = opts.timeline;
    while serde_json::to_string(&d).map(|s| s.len()).unwrap_or(0) > opts.max_chars {
        if tl > 5 {
            tl /= 2;
            d["timeline"] = json!(timeline(ctx, tl, None));
            continue;
        }
        let st = d["state"].as_object_mut().unwrap();
        let Some(last) = topics.iter().rev().find(|t| st.contains_key(**t)) else { break };
        st.remove(*last);
        if st.is_empty() {
            break;
        }
    }
    d
}

/// Action list as compact lines: `id {args} — title [DANGEROUS]`. Excludes `ai.*`.
pub fn actions_text(ctx: &Ctx) -> String {
    let specs = ctx.actions().specs();
    if specs.iter().all(|s| s.id.starts_with("ai.")) {
        return "(no actions registered)".into();
    }
    specs
        .iter()
        .filter(|s| !s.id.starts_with("ai."))
        .map(|s| {
            let args = if s.args.as_object().map(|o| o.is_empty()).unwrap_or(s.args.is_null()) { String::new() } else { format!(" {}", s.args) };
            format!("{}{} — {}{}", s.id, args, s.title, if s.dangerous { " [DANGEROUS]" } else { "" })
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Serialize a value for a prompt, truncated to `max` chars.
pub fn clip(v: &Value, max: usize) -> String {
    let s = serde_json::to_string(&compact(v, 0, 30)).unwrap_or_default();
    if s.len() > max {
        let mut cut = max;
        while !s.is_char_boundary(cut) {
            cut -= 1;
        }
        format!("{}…(truncated)", &s[..cut])
    } else {
        s
    }
}

pub fn clip_str(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut cut = max;
    while !s.is_char_boundary(cut) {
        cut -= 1;
    }
    format!("{}…", &s[..cut])
}
