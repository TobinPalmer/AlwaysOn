//! Pure helpers for the richer assistant turn: the trailing ```meta block (memory / follow-ups),
//! context sources + steps, inline widgets, route reasons, AI titles and action deltas/jobs.
//! Everything here is deterministic and unit-tested; `features`/`sse` wire it up.
use serde_json::{json, Value};

use crate::protocol::fences;

// ---------------------------------------------------------------- ```meta block

/// What the model reported in its trailing ```meta block.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct MetaBlock {
    /// Memory ids it relied on.
    pub used: Vec<String>,
    /// Durable facts to remember.
    pub remember: Vec<String>,
    pub followups: Vec<String>,
}

fn strip_bullet(s: &str) -> &str {
    s.trim().trim_start_matches(['-', '*', '•']).trim()
}

fn unquote(s: &str) -> String {
    s.trim().trim_matches(['"', '“', '”', '\'', '`']).trim().to_string()
}

/// Remove every ```meta block from `text` and parse its `used: …`, `remember: …`,
/// `followup: …` lines (keys case-insensitive, bullets/quotes stripped; ≤ 2 memories, ≤ 3
/// follow-ups). Placeholders like "none" / "-" are ignored.
pub fn split_meta(text: &str) -> (String, MetaBlock) {
    let mut clean = String::new();
    let mut last = 0;
    let mut meta = MetaBlock::default();
    for (lang, body, start, end) in fences(text) {
        if lang != "meta" {
            continue;
        }
        clean.push_str(&text[last..start]);
        last = end;
        for line in body.lines() {
            let line = strip_bullet(line);
            let Some((k, v)) = line.split_once(':') else { continue };
            let v = unquote(v);
            if v.is_empty() || matches!(v.to_lowercase().as_str(), "none" | "-" | "n/a" | "nothing" | "null") {
                continue;
            }
            match k.trim().to_lowercase().trim_end_matches('s') {
                "used" | "memory_used" | "memories_used" | "memorie" | "memories_use" => {
                    for id in v.split(|c: char| c == ',' || c.is_whitespace()) {
                        let id = unquote(id);
                        if !id.is_empty() && id.len() <= 64 && !meta.used.contains(&id) {
                            meta.used.push(id);
                        }
                    }
                }
                "remember" if meta.remember.len() < 2 => meta.remember.push(v.chars().take(240).collect()),
                "followup" | "follow-up" | "follow_up" if meta.followups.len() < 3 => meta.followups.push(v.chars().take(120).collect()),
                _ => {}
            }
        }
    }
    clean.push_str(&text[last..]);
    (clean.trim().to_string(), meta)
}

/// Chat prompt instructions for the ```meta block.
pub const META_RULES: &str = "After your answer (and after any actions block) end with a fenced block with language `meta` that the app hides:\n```meta\nused: <ids of remembered facts you relied on, comma-separated; omit the line if none>\nremember: <only when the user just stated a lasting fact or preference about themselves or this PC worth remembering in future chats; omit otherwise>\nfollowup: <a short question the user might ask next>\nfollowup: <another one>\n```\nAt most 3 followup lines, each under 60 characters, written as the user would ask them.";

// ---------------------------------------------------------------- sources, steps, widgets

/// A context source the assistant reads for a question.
pub struct Source {
    /// Id shown in the app's sources footer.
    pub id: &'static str,
    /// Step label while it's being read.
    pub label: &'static str,
    /// Hub topics it reads (present if any has data).
    pub topics: &'static [&'static str],
    keywords: &'static [&'static str],
}

pub const SOURCES: &[Source] = &[
    Source { id: "sensors", label: "Reading sensors", topics: &["system", "perf.sensors"], keywords: &["temp", "hot", "heat", "fan", "loud", "noise", "noisy", "thermal", "cool", "warm", "overheat", "throttl", "sensor", "gpu", "cpu", "rtx", "watt", "clock"] },
    Source { id: "processes", label: "Listing busy apps", topics: &["processes"], keywords: &["slow", "lag", "busy", "process", "apps", "hog", "freez", "using", "ram", "memory", "sluggish", "kill"] },
    Source { id: "miner", label: "Checking miner", topics: &["miner"], keywords: &["mine", "miner", "mining", "hash", "hashrate", "pool", "earn", "profit", "coin", "payout", "pearl", "prl", "bzminer", "share", "unpaid", "rtx", "5080", "locked"] },
    Source { id: "vpn", label: "Checking VPN", topics: &["vpn"], keywords: &["vpn", "cyberghost", "ipvanish", "tailscale", "tunnel", "leak", "exit"] },
    Source { id: "updates", label: "Checking updates", topics: &["packages"], keywords: &["update", "upgrade", "package", "install", "winget", "patch"] },
    Source { id: "weather", label: "Checking the forecast", topics: &["weather"], keywords: &["weather", "rain", "umbrella", "forecast", "sunny", "snow", "jacket", "wind"] },
    Source { id: "calendar", label: "Checking calendar", topics: &["calendar"], keywords: &["meeting", "calendar", "event", "schedule", "appointment", "agenda"] },
    Source { id: "network", label: "Checking network", topics: &["network", "network.speedtest"], keywords: &["network", "wifi", "internet", "ping", "latency", "connection", "download", "upload", "bandwidth", "online", "speed"] },
    Source { id: "media", label: "Checking what’s playing", topics: &["media"], keywords: &["music", "song", "playing", "spotify", "media", "track", "video", "podcast"] },
    Source { id: "audio", label: "Checking audio", topics: &["audio"], keywords: &["volume", "sound", "audio", "speaker", "headphone", "mute", "mic", "airpods"] },
    Source { id: "battery", label: "Reading battery", topics: &["system", "perf.charge_once"], keywords: &["battery", "charge", "charging", "plugged", "unplug"] },
    Source { id: "perf", label: "Checking performance mode", topics: &["perf", "perf.profiles"], keywords: &["silent", "turbo", "performance", "balanced", "mode", "curve", "profile"] },
    Source { id: "power", label: "Checking power schedule", topics: &["power"], keywords: &["sleep", "shutdown", "restart", "wake", "awake", "timer", "power"] },
    Source { id: "windows", label: "Checking open windows", topics: &["windows", "display"], keywords: &["window", "screen", "display", "monitor", "brightness", "hdr", "open"] },
];

fn words(q: &str) -> Vec<String> {
    q.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_string).collect()
}

fn has(words: &[String], kws: &[&str]) -> bool {
    words.iter().any(|w| kws.iter().any(|k| w.starts_with(k)))
}

/// Sources relevant to a question (table order, at most 4).
pub fn sources_for(question: &str) -> Vec<&'static Source> {
    let w = words(question);
    SOURCES.iter().filter(|s| has(&w, s.keywords)).take(4).collect()
}

/// Inline widgets for a reply (at most 2).
pub fn widgets_for(question: &str) -> Vec<Value> {
    let w = words(question);
    let mut out = Vec::new();
    let heat = has(&w, &["temp", "hot", "heat", "thermal", "overheat", "fan", "loud", "noise", "noisy", "throttl"]);
    if heat && has(&w, &["cpu", "processor"]) && !has(&w, &["gpu"]) {
        out.push(json!({"kind": "sparkline", "metric": "cpu_temp", "window_ms": 7_200_000, "label": "CPU temp"}));
    } else if heat {
        out.push(json!({"kind": "sparkline", "metric": "gpu_temp", "window_ms": 7_200_000, "label": "GPU temp"}));
    }
    if has(&w, &["ram"]) || w.iter().any(|x| x == "memory") {
        out.push(json!({"kind": "processes", "sort": "mem", "limit": 5, "label": "Most memory"}));
    } else if has(&w, &["slow", "lag", "busy", "hog", "freez", "sluggish"]) || (has(&w, &["cpu"]) && !heat) {
        out.push(json!({"kind": "processes", "sort": "cpu", "limit": 5, "label": "Busiest apps"}));
    }
    if out.is_empty() && has(&w, &["battery"]) {
        out.push(json!({"kind": "sparkline", "metric": "battery", "window_ms": 6 * 3_600_000, "label": "Battery"}));
    }
    out.truncate(2);
    out
}

/// Fallback follow-ups (when the model gave none) from the question's sources (≤ 3).
pub fn followups_for(question: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for s in sources_for(question) {
        let f: &[&str] = match s.id {
            "sensors" => &["What’s making it hot?", "Would Silent mode help?"],
            "processes" => &["Is it safe to close the top app?"],
            "miner" => &["How much am I earning per day?"],
            "updates" => &["Which updates matter most?"],
            "weather" => &["What about tomorrow?"],
            "calendar" => &["What’s after that?"],
            "network" => &["Is my connection stable?"],
            "battery" => &["How long will the battery last?"],
            _ => &[],
        };
        for x in f {
            if out.len() < 3 && !out.iter().any(|y| y == x) {
                out.push(x.to_string());
            }
        }
    }
    out
}

/// Why this model answered (only when the request didn't pick one explicitly).
pub fn route_reason(explicit: bool, thread_model: bool, has_images: bool) -> Option<String> {
    if explicit {
        return None;
    }
    Some(
        if thread_model {
            "Uses the model picked for this chat"
        } else if has_images {
            "Sent to the vision model because the message had a picture"
        } else {
            "Answered by your default chat model"
        }
        .into(),
    )
}

// ---------------------------------------------------------------- titles

/// Clean a model-written title: first non-empty line, no "Title:" prefix / Markdown / quotes /
/// trailing punctuation, ≤ 60 chars (cut at a word).
pub fn clean_title(raw: &str) -> Option<String> {
    let line = raw.lines().map(str::trim).find(|l| !l.is_empty() && !l.starts_with("```"))?;
    let mut s = line.trim_start_matches('#').trim().to_string();
    if s.to_lowercase().starts_with("title:") {
        s = s[6..].to_string();
    }
    let s: String = s.chars().filter(|c| !matches!(c, '*' | '_' | '`' | '"' | '“' | '”')).collect();
    let s = s.trim().trim_matches('\'').trim().trim_end_matches(['.', '!', ':', ';', ',']).trim();
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.is_empty() {
        return None;
    }
    if s.chars().count() <= 60 {
        return Some(s);
    }
    let cut: String = s.chars().take(60).collect();
    Some(cut.rsplit_once(' ').map(|(a, _)| a.to_string()).filter(|a| a.len() >= 20).unwrap_or(cut).trim_end_matches([',', ' ']).to_string())
}

// ---------------------------------------------------------------- action deltas / jobs

/// State captured right before running a proposal.
#[derive(Debug, Default, Clone)]
pub struct Before {
    pub perf_mode: Option<String>,
    pub volume: Option<f64>,
    pub brightness: Option<f64>,
    pub mining: Option<bool>,
    /// `packages` topic `jobs` (for job ETAs).
    pub package_jobs: Vec<Value>,
    /// Enforced power limit per GPU (`system.gpu[i].power_limit_w`).
    pub gpu_power_limits: Vec<Option<f64>>,
}

impl Before {
    /// From hub topics (`perf.mode`, `audio.volume`, `display.brightness`, `miner.state`, `packages.jobs`).
    pub fn from_topics(latest: impl Fn(&str) -> Option<Value>) -> Self {
        let perf = latest("perf");
        let audio = latest("audio");
        let display = latest("display");
        let miner = latest("miner");
        let pk = latest("packages");
        let sys = latest("system");
        Before {
            gpu_power_limits: sys
                .as_ref()
                .and_then(|s| s.get("gpu"))
                .and_then(Value::as_array)
                .map(|g| g.iter().map(|x| x.get("power_limit_w").and_then(Value::as_f64)).collect())
                .unwrap_or_default(),
            perf_mode: perf.as_ref().and_then(|p| p.get("mode")).and_then(Value::as_str).map(str::to_string),
            volume: audio.as_ref().and_then(|a| a.get("volume")).and_then(Value::as_f64),
            brightness: display.as_ref().and_then(|d| d.get("brightness")).and_then(Value::as_f64),
            mining: miner.as_ref().and_then(|m| m.get("state")).and_then(Value::as_str).map(|s| s == "mining" || s == "starting"),
            package_jobs: pk.as_ref().and_then(|p| p.get("jobs")).and_then(Value::as_array).cloned().unwrap_or_default(),
        }
    }
}

fn cap(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
}

/// 0..1 or 0..100 → whole percent.
fn pct(v: f64) -> Option<i64> {
    v.is_finite().then(|| (if v <= 1.0 { v * 100.0 } else { v }).round() as i64)
}

/// What a proposal changed, from the state before + its args (only for actions whose new value
/// is fully determined by the args).
pub fn derive_delta(action: &str, args: &Value, b: &Before) -> Option<Value> {
    match action {
        "perf.set_mode" => {
            let to = args.get("mode")?.as_str()?;
            let from = b.perf_mode.as_deref()?;
            (from != to).then(|| json!({"label": "Mode", "from": cap(from), "to": cap(to)}))
        }
        "audio.set_volume" | "display.set_brightness" => {
            let (label, before) = if action == "audio.set_volume" { ("Volume", b.volume) } else { ("Brightness", b.brightness) };
            let from = pct(before?)?;
            let to = pct(args.get("value")?.as_f64()?)?;
            (from != to).then(|| json!({"label": label, "from": from, "to": to, "unit": "%"}))
        }
        // GPU power cap (e.g. `gpu.set_power_limit {watts, gpu?}`): any `*.set_power_limit` action
        a if a.ends_with("set_power_limit") => {
            let to = args.get("watts").or(args.get("value")).or(args.get("w"))?.as_f64()?.round() as i64;
            let idx = args.get("gpu").or(args.get("index")).and_then(Value::as_u64).unwrap_or(0) as usize;
            let from = (*b.gpu_power_limits.get(idx)?)?.round() as i64;
            (from != to).then(|| json!({"label": "GPU power limit", "from": from, "to": to, "unit": "W"}))
        }
        "miner.stop" | "miner.pause" if b.mining == Some(true) => Some(json!({"label": "Miner", "from": "Mining", "to": if action == "miner.stop" { "Stopped" } else { "Paused" }})),
        "miner.start" | "miner.resume" if b.mining == Some(false) => Some(json!({"label": "Miner", "from": if action == "miner.start" { "Stopped" } else { "Paused" }, "to": "Mining"})),
        _ => None,
    }
}

/// Median duration of finished package jobs of the same manager + kind.
fn job_eta(jobs: &[Value], manager: Option<&str>, kind: Option<&str>) -> Option<i64> {
    let (manager, kind) = (manager?, kind?);
    let mut d: Vec<i64> = jobs
        .iter()
        .filter(|j| j.get("manager").and_then(Value::as_str) == Some(manager) && j.get("kind").and_then(Value::as_str) == Some(kind))
        .filter(|j| matches!(j.get("status").and_then(Value::as_str), Some("success" | "partial")))
        .filter_map(|j| Some(j.get("finished_ms")?.as_i64()? - j.get("started_ms")?.as_i64()?))
        .filter(|ms| *ms > 0)
        .collect();
    if d.is_empty() {
        return None;
    }
    d.sort_unstable();
    Some(d[d.len() / 2])
}

/// A long-running job a proposal started: package jobs report their id in the result
/// (`{job: {id, manager, kind, …}}` or `{job: id}`); the ETA is the median of earlier finished
/// jobs of the same manager + kind, omitted when there's no history.
pub fn derive_job(action: &str, args: &Value, result: &Value, b: &Before) -> Option<Value> {
    if !action.starts_with("packages.") {
        return None;
    }
    let job = result.get("job")?;
    let id = match job {
        Value::Object(o) => o.get("id").map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()))?,
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => return None,
    };
    let manager = job.get("manager").and_then(Value::as_str).or(args.get("manager").and_then(Value::as_str));
    let label = match action {
        "packages.install" => format!("Installing {}", args.get("id").or(args.get("name")).and_then(Value::as_str).unwrap_or("the package")),
        "packages.uninstall" => format!("Removing {}", args.get("id").or(args.get("name")).and_then(Value::as_str).unwrap_or("the package")),
        _ => match manager {
            Some(m) => format!("Installing {m} updates"),
            None => "Installing updates".into(),
        },
    };
    let mut out = json!({"id": id, "label": label});
    if let Some(eta) = job_eta(&b.package_jobs, manager, job.get("kind").and_then(Value::as_str)) {
        out["eta_ms"] = json!(eta);
    }
    Some(out)
}

/// Add `delta` / `job` to an action result (object results only; `null` becomes an object).
pub fn annotate_result(result: Value, delta: Option<Value>, job: Option<Value>) -> Value {
    if delta.is_none() && job.is_none() {
        return result;
    }
    let mut r = if result.is_null() { json!({}) } else { result };
    if let Some(o) = r.as_object_mut() {
        if let Some(d) = delta {
            o.entry("delta").or_insert(d);
        }
        if let Some(j) = job {
            o.entry("job").or_insert(j);
        }
    }
    r
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn meta_block_parsed_and_stripped() {
        let t = "Fans are loud because the miner runs.\n\n```actions\n[]\n```\n```meta\nused: m-1, m-2 m-1\n- remember: \"Prefers Silent mode at night\"\nfollowup: Would Silent mode help?\nfollowup: none\nfollowups: How hot is it?\nfollowup: c\nfollowup: d\n```";
        let (text, m) = split_meta(t);
        assert!(text.ends_with("```actions\n[]\n```"), "{text}");
        assert_eq!(m.used, vec!["m-1", "m-2"]);
        assert_eq!(m.remember, vec!["Prefers Silent mode at night"]);
        assert_eq!(m.followups, vec!["Would Silent mode help?", "How hot is it?", "c"]);
        let (text, m) = split_meta("plain ```rust\nx\n``` answer");
        assert_eq!(text, "plain ```rust\nx\n``` answer");
        assert_eq!(m, MetaBlock::default());
        // unterminated meta block at the end is hidden too
        let (text, m) = split_meta("Hi\n```meta\nremember: has a 5080");
        assert_eq!((text.as_str(), m.remember[0].as_str()), ("Hi", "has a 5080"));
    }

    #[test]
    fn sources_widgets_followups() {
        let ids = |q: &str| sources_for(q).iter().map(|s| s.id).collect::<Vec<_>>();
        assert_eq!(ids("Why are my fans so loud while mining?"), vec!["sensors", "miner"]);
        assert_eq!(ids("Should I take an umbrella?"), vec!["weather"]);
        assert!(ids("hello there").is_empty());
        assert_eq!(widgets_for("why are the fans loud")[0]["metric"], "gpu_temp");
        assert_eq!(widgets_for("is my cpu too hot")[0]["metric"], "cpu_temp");
        assert_eq!(widgets_for("why is my PC so slow")[0]["sort"], "cpu");
        assert_eq!(widgets_for("what is using all my RAM")[0]["sort"], "mem");
        assert!(widgets_for("program running?").is_empty(), "ram must be a word prefix");
        assert!(widgets_for("tell me a joke").is_empty());
        assert_eq!(followups_for("fans loud")[0], "What’s making it hot?");
        assert!(followups_for("hi").is_empty());
    }

    #[test]
    fn routes() {
        assert_eq!(route_reason(true, false, true), None);
        assert_eq!(route_reason(false, true, true).unwrap(), "Uses the model picked for this chat");
        assert!(route_reason(false, false, true).unwrap().contains("vision"));
        assert!(route_reason(false, false, false).is_some());
    }

    #[test]
    fn titles() {
        assert_eq!(clean_title("Title: \"Quieting the fans.\"\nextra").unwrap(), "Quieting the fans");
        assert_eq!(clean_title("\n## **GPU temps under load**").unwrap(), "GPU temps under load");
        assert!(clean_title("  \n ").is_none());
        let long = clean_title(&"word ".repeat(30)).unwrap();
        assert!(long.chars().count() <= 60 && !long.ends_with(' '));
    }

    #[test]
    fn deltas_and_jobs() {
        let b = Before { perf_mode: Some("balanced".into()), volume: Some(0.6), brightness: Some(80.0), mining: Some(true), package_jobs: vec![], gpu_power_limits: vec![Some(115.0)] };
        assert_eq!(derive_delta("gpu.set_power_limit", &json!({"watts": 90}), &b).unwrap(), json!({"label": "GPU power limit", "from": 115, "to": 90, "unit": "W"}));
        assert_eq!(derive_delta("gpu.set_power_limit", &json!({"watts": 90, "gpu": 1}), &b), None);
        assert_eq!(derive_delta("perf.set_mode", &json!({"mode": "silent"}), &b).unwrap(), json!({"label": "Mode", "from": "Balanced", "to": "Silent"}));
        assert_eq!(derive_delta("perf.set_mode", &json!({"mode": "balanced"}), &b), None);
        assert_eq!(derive_delta("audio.set_volume", &json!({"value": 0.3}), &b).unwrap(), json!({"label": "Volume", "from": 60, "to": 30, "unit": "%"}));
        assert_eq!(derive_delta("audio.set_volume", &json!({"delta": -0.1}), &b), None);
        assert_eq!(derive_delta("display.set_brightness", &json!({"value": 40}), &b).unwrap()["to"], 40);
        assert_eq!(derive_delta("miner.stop", &json!({}), &b).unwrap()["to"], "Stopped");
        assert_eq!(derive_delta("miner.start", &json!({}), &b), None);
        assert_eq!(derive_delta("perf.set_mode", &json!({"mode": "silent"}), &Before::default()), None);

        let jobs = vec![
            json!({"manager": "winget", "kind": "upgrade", "status": "success", "started_ms": 0, "finished_ms": 1000}),
            json!({"manager": "winget", "kind": "upgrade", "status": "success", "started_ms": 0, "finished_ms": 3000}),
            json!({"manager": "winget", "kind": "upgrade", "status": "failed", "started_ms": 0, "finished_ms": 9000}),
            json!({"manager": "npm", "kind": "upgrade", "status": "success", "started_ms": 0, "finished_ms": 7000}),
        ];
        let b = Before { package_jobs: jobs, ..Default::default() };
        let r = json!({"job": {"id": "j7", "manager": "winget", "kind": "upgrade"}});
        assert_eq!(derive_job("packages.upgrade", &json!({"manager": "winget"}), &r, &b).unwrap(), json!({"id": "j7", "label": "Installing winget updates", "eta_ms": 3000}));
        let j = derive_job("packages.install", &json!({"manager": "winget", "id": "Git.Git"}), &json!({"job": 12}), &b).unwrap();
        assert_eq!(j, json!({"id": "12", "label": "Installing Git.Git"}));
        assert_eq!(derive_job("packages.upgrade_all", &json!({}), &json!({"ok": true}), &b), None);
        assert_eq!(derive_job("perf.set_mode", &json!({}), &r, &b), None);

        assert_eq!(annotate_result(Value::Null, Some(json!(1)), None), json!({"delta": 1}));
        assert_eq!(annotate_result(json!({"delta": 0}), Some(json!(1)), Some(json!(2))), json!({"delta": 0, "job": 2}));
        assert_eq!(annotate_result(json!("ok"), Some(json!(1)), None), json!("ok"));
    }
}
