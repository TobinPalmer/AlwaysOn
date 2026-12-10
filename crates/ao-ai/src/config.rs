//! `[ai]` section of config.toml.
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AiConfig {
    /// Master switch.
    pub enabled: bool,
    /// Path of the `agy` binary *inside Linux* (WSL on a Windows host). `None` = auto-detect
    /// (`command -v agy`, then `~/.local/bin/agy`).
    pub agy_path: Option<String>,
    /// Working directory for agy sessions (inside Linux / WSL). Empty, holds only temporary
    /// attachments. Must not be inside a git repo (agy loads GEMINI.md/AGENTS.md rules walking up).
    pub workdir: String,
    /// Model for chat, explainers, log doctor, vision.
    pub chat_model: String,
    /// Model for the command bar, briefings, anomaly explanations.
    pub fast_model: String,
    /// Optional vision model override (defaults to `chat_model`).
    pub vision_model: Option<String>,
    /// `--effort` passed to agy (`none|low|medium|high|xhigh|max`); `None` = model default.
    pub effort: Option<String>,

    // ---- runner / warm pool ----
    /// Idle warm sessions kept per warm model while the AI was used recently.
    pub warm_per_model: usize,
    /// Keep the pool warm for this long after the last AI request (minutes). 0 = never pre-warm.
    pub warm_keepalive_min: u64,
    /// Hard cap on concurrently running agy processes (idle + busy).
    pub max_processes: usize,
    /// Recycle a session after this many turns (context grows every turn).
    pub max_turns_per_session: u32,
    /// Recycle a session whose last turn used more input tokens than this.
    pub max_session_tokens: u64,
    /// Kill idle sessions after this many seconds (when not needed for warm targets).
    pub idle_timeout_s: u64,
    /// Recycle any session older than this (seconds).
    pub max_session_age_s: u64,
    /// Per-turn timeout (seconds).
    pub turn_timeout_s: u64,
    /// How long a request may wait for a free process slot (seconds).
    pub queue_timeout_s: u64,

    // ---- background features ----
    /// Refresh the briefing every N minutes while someone is connected. 0 = off.
    pub briefing_interval_min: u64,
    /// Local time "HH:MM" for the daily morning briefing (always generated). Empty = off.
    pub briefing_morning: String,
    pub anomalies_enabled: bool,
    pub anomaly_interval_s: u64,
    /// Max AI anomaly explanations per hour.
    pub anomaly_max_per_hour: u32,
}

impl Default for AiConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            agy_path: None,
            workdir: "/tmp/alwayson-ai".into(),
            chat_model: "gemini-3.8-flash-medium".into(),
            fast_model: "gemini-3.8-flash-low".into(),
            vision_model: None,
            effort: None,
            warm_per_model: 1,
            warm_keepalive_min: 30,
            max_processes: 4,
            max_turns_per_session: 6,
            max_session_tokens: 60_000,
            idle_timeout_s: 600,
            max_session_age_s: 1800,
            turn_timeout_s: 120,
            queue_timeout_s: 60,
            briefing_interval_min: 30,
            briefing_morning: "07:30".into(),
            anomalies_enabled: true,
            anomaly_interval_s: 300,
            anomaly_max_per_hour: 3,
        }
    }
}

impl AiConfig {
    pub fn vision_model(&self) -> String {
        self.vision_model.clone().filter(|s| !s.is_empty()).unwrap_or_else(|| self.chat_model.clone())
    }
}

/// Body of `PUT /ai/settings` – every field optional.
#[derive(Debug, Default, Deserialize)]
pub struct SettingsPatch {
    pub chat_model: Option<String>,
    pub fast_model: Option<String>,
    pub vision_model: Option<String>,
    /// `""` or `"default"` clears it.
    pub effort: Option<String>,
    pub warm_per_model: Option<usize>,
    pub warm_keepalive_min: Option<u64>,
    pub briefing_interval_min: Option<u64>,
    pub briefing_morning: Option<String>,
    pub anomalies_enabled: Option<bool>,
    pub anomaly_max_per_hour: Option<u32>,
    pub agy_path: Option<String>,
}

impl SettingsPatch {
    pub fn apply(self, c: &mut AiConfig) -> Result<(), String> {
        const EFFORTS: [&str; 6] = ["none", "low", "medium", "high", "xhigh", "max"];
        let valid_model = |m: &str| !m.is_empty() && m.len() < 80 && m.chars().all(|ch| ch.is_ascii_alphanumeric() || "-._".contains(ch));
        if let Some(m) = self.chat_model {
            if !valid_model(&m) {
                return Err("invalid chat_model".into());
            }
            c.chat_model = m;
        }
        if let Some(m) = self.fast_model {
            if !valid_model(&m) {
                return Err("invalid fast_model".into());
            }
            c.fast_model = m;
        }
        if let Some(m) = self.vision_model {
            if m.is_empty() {
                c.vision_model = None;
            } else if valid_model(&m) {
                c.vision_model = Some(m);
            } else {
                return Err("invalid vision_model".into());
            }
        }
        if let Some(e) = self.effort {
            if e.is_empty() || e == "default" {
                c.effort = None;
            } else if EFFORTS.contains(&e.as_str()) {
                c.effort = Some(e);
            } else {
                return Err(format!("effort must be one of {EFFORTS:?}"));
            }
        }
        if let Some(n) = self.warm_per_model {
            c.warm_per_model = n.min(3);
        }
        if let Some(n) = self.warm_keepalive_min {
            c.warm_keepalive_min = n;
        }
        if let Some(n) = self.briefing_interval_min {
            c.briefing_interval_min = n;
        }
        if let Some(s) = self.briefing_morning {
            if !s.is_empty() && parse_hhmm(&s).is_none() {
                return Err("briefing_morning must be HH:MM".into());
            }
            c.briefing_morning = s;
        }
        if let Some(b) = self.anomalies_enabled {
            c.anomalies_enabled = b;
        }
        if let Some(n) = self.anomaly_max_per_hour {
            c.anomaly_max_per_hour = n.min(30);
        }
        if let Some(p) = self.agy_path {
            c.agy_path = if p.is_empty() { None } else { Some(p) };
        }
        Ok(())
    }
}

pub fn parse_hhmm(s: &str) -> Option<(u32, u32)> {
    let (h, m) = s.split_once(':')?;
    let (h, m) = (h.trim().parse::<u32>().ok()?, m.trim().parse::<u32>().ok()?);
    (h < 24 && m < 60).then_some((h, m))
}
