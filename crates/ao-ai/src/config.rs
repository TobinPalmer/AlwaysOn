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
    /// Send failed Antigravity turns to Purdue GenAI Studio, using the agent's local key.
    pub purdue_backup_enabled: bool,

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
    /// Skip background AI (scheduled briefings, anomaly explanations) while the background model's
    /// remaining quota is below this percentage, so chat keeps working. 0 = never pause.
    pub pause_background_below_pct: u8,
    /// Background-only model override (briefing, anomaly watch) instead of `fast_model`.
    pub background_model: Option<String>,
    /// Epoch ms when `background_model` reverts on its own (`None` = stays until cleared).
    pub background_model_until_ms: Option<i64>,
}

impl Default for AiConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            agy_path: None,
            workdir: "/tmp/alwayson-ai".into(),
            chat_model: "gemini-helium-medium".into(),
            fast_model: "gemini-helium-low".into(),
            vision_model: None,
            effort: None,
            purdue_backup_enabled: false,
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
            pause_background_below_pct: 0,
            background_model: None,
            background_model_until_ms: None,
        }
    }
}

impl AiConfig {
    /// Migrate defaults from releases that targeted the retired Flash model IDs.
    /// User-selected models are preserved, while the old built-in defaults move to
    /// the currently advertised Gemini model in the enterprise `agy` subscription.
    pub fn migrate_legacy_models(&mut self) {
        fn migrate(value: &mut String) {
            *value = match value.as_str() {
                "gemini-3.8-flash-low" => "gemini-helium-low".into(),
                "gemini-3.8-flash-medium" => "gemini-helium-medium".into(),
                "gemini-3.8-flash-high" => "gemini-helium-high".into(),
                _ => return,
            };
        }
        migrate(&mut self.chat_model);
        migrate(&mut self.fast_model);
        if let Some(value) = self.vision_model.as_mut() { migrate(value); }
        if let Some(value) = self.background_model.as_mut() { migrate(value); }
    }

    pub fn vision_model(&self) -> String {
        self.vision_model.clone().filter(|s| !s.is_empty()).unwrap_or_else(|| self.chat_model.clone())
    }

    /// Model for background features at `now_ms`: the unexpired `background_model` override, else
    /// `fast_model`.
    pub fn background_model_at(&self, now_ms: i64) -> String {
        match (&self.background_model, self.background_model_until_ms) {
            (Some(m), until) if !m.is_empty() && until.is_none_or(|u| u > now_ms) => m.clone(),
            _ => self.fast_model.clone(),
        }
    }
}

/// Whether background AI should pause: `remaining` is the model's quota fraction (0–1), `None` when
/// unknown (never pauses on missing data).
pub fn quota_below(threshold_pct: u8, remaining: Option<f64>) -> bool {
    threshold_pct > 0 && remaining.is_some_and(|r| r * 100.0 < threshold_pct as f64)
}

/// `null` → `Some(None)` (clear), absent → `None` (unchanged), value → `Some(Some(v))`.
fn nullable<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(d).map(Some)
}

/// Body of `PUT /ai/settings` – every field optional.
#[derive(Debug, Default, Deserialize)]
pub struct SettingsPatch {
    pub purdue_backup_enabled: Option<bool>,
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
    /// 0–90; 0 = never pause.
    pub pause_background_below_pct: Option<u8>,
    /// `null` or `""` clears the override.
    #[serde(default, deserialize_with = "nullable")]
    pub background_model: Option<Option<String>>,
    #[serde(default, deserialize_with = "nullable")]
    pub background_model_until_ms: Option<Option<i64>>,
}

impl SettingsPatch {
    pub fn apply(self, c: &mut AiConfig) -> Result<(), String> {
        const EFFORTS: [&str; 6] = ["none", "low", "medium", "high", "xhigh", "max"];
        let valid_model = |m: &str| !m.is_empty() && m.len() < 80 && m.chars().all(|ch| ch.is_ascii_alphanumeric() || "-._:".contains(ch));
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
        if let Some(enabled) = self.purdue_backup_enabled {
            c.purdue_backup_enabled = enabled;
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
        if let Some(n) = self.pause_background_below_pct {
            c.pause_background_below_pct = n.min(90);
        }
        if let Some(m) = self.background_model {
            match m.filter(|m| !m.is_empty()) {
                None => {
                    c.background_model = None;
                    c.background_model_until_ms = None;
                }
                Some(m) if valid_model(&m) => c.background_model = Some(m),
                Some(_) => return Err("invalid background_model".into()),
            }
        }
        if let Some(t) = self.background_model_until_ms {
            c.background_model_until_ms = t.filter(|t| *t > 0);
        }
        Ok(())
    }
}

pub fn parse_hhmm(s: &str) -> Option<(u32, u32)> {
    let (h, m) = s.split_once(':')?;
    let (h, m) = (h.trim().parse::<u32>().ok()?, m.trim().parse::<u32>().ok()?);
    (h < 24 && m < 60).then_some((h, m))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn background_override_and_patch() {
        let mut c = AiConfig::default();
        assert_eq!(c.background_model_at(1000), c.fast_model);
        let p: SettingsPatch = serde_json::from_str(r#"{"background_model":"gemini-helium-medium","background_model_until_ms":5000,"pause_background_below_pct":120}"#).unwrap();
        p.apply(&mut c).unwrap();
        assert_eq!(c.pause_background_below_pct, 90);
        assert_eq!(c.background_model_at(4999), "gemini-helium-medium");
        assert_eq!(c.background_model_at(5000), c.fast_model);
        // absent fields leave the override alone
        serde_json::from_str::<SettingsPatch>(r#"{"anomalies_enabled":true}"#).unwrap().apply(&mut c).unwrap();
        assert!(c.background_model.is_some());
        // explicit null clears it (and its expiry)
        serde_json::from_str::<SettingsPatch>(r#"{"background_model":null,"background_model_until_ms":null}"#).unwrap().apply(&mut c).unwrap();
        assert_eq!((c.background_model.as_deref(), c.background_model_until_ms), (None, None));
        assert!(serde_json::from_str::<SettingsPatch>(r#"{"background_model":"bad model!"}"#).unwrap().apply(&mut c).is_err());
    }

    #[test]
    fn migrates_retired_flash_defaults() {
        let mut c = AiConfig {
            chat_model: "gemini-3.8-flash-medium".into(),
            fast_model: "gemini-3.8-flash-low".into(),
            vision_model: Some("gemini-3.8-flash-high".into()),
            background_model: Some("gemini-3.8-flash-medium".into()),
            ..Default::default()
        };
        c.migrate_legacy_models();
        assert_eq!(c.chat_model, "gemini-helium-medium");
        assert_eq!(c.fast_model, "gemini-helium-low");
        assert_eq!(c.vision_model.as_deref(), Some("gemini-helium-high"));
        assert_eq!(c.background_model.as_deref(), Some("gemini-helium-medium"));
    }

    #[test]
    fn pause_threshold() {
        assert!(!quota_below(0, Some(0.01)));
        assert!(!quota_below(20, None));
        assert!(quota_below(20, Some(0.19)));
        assert!(!quota_below(20, Some(0.2)));
    }
}
