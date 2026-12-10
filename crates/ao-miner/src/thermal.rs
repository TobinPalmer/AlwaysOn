//! Thermal guard: staged cooling (pause/run duty cycle, as in `mining_thermal.py`) plus a hard
//! stop when the stop limit is exceeded for `sustain` seconds, resuming after a cooldown.
use serde::Serialize;

/// (pause_s, run_s) per cooling level, from the Python `COOLING_STAGES`.
pub const STAGES: [(i64, i64); 3] = [(4, 12), (6, 10), (8, 8)];

#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub reduce_c: f64,
    pub stop_c: f64,
    pub sustain_ms: i64,
    pub cooldown_ms: i64,
    pub resume_margin_c: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
enum Phase {
    #[default]
    Normal,
    Pausing(i64),
    Running(i64),
}

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    Cooling { level: u8, temp: f64 },
    Cleared { temp: f64 },
    Stopped { temp: f64 },
    Recovered { temp: f64 },
}

#[derive(Debug, Clone, Default)]
pub struct Guard {
    level: u8,
    phase: Phase,
    hot_since: Option<i64>,
    over_since: Option<i64>,
    pub stopped: bool,
    cool_since: Option<i64>,
    pub last_temp: Option<f64>,
    stopped_at: Option<i64>,
}

fn stage(level: u8) -> (i64, i64) {
    STAGES[(level.clamp(1, 3) - 1) as usize]
}

impl Guard {
    /// Mining should be paused through the API right now (cooling duty cycle).
    pub fn wants_pause(&self) -> bool {
        matches!(self.phase, Phase::Pausing(_))
    }

    pub fn level(&self) -> u8 {
        self.level
    }

    /// `normal` | `reducing` | `cooling` | `stopped`
    pub fn state(&self) -> &'static str {
        if self.stopped {
            "stopped"
        } else {
            match self.phase {
                Phase::Normal => "normal",
                Phase::Pausing(_) => "cooling",
                Phase::Running(_) => "reducing",
            }
        }
    }

    /// When the current pause/run phase (or cooldown) ends.
    pub fn until_ms(&self, lim: &Limits) -> Option<i64> {
        if self.stopped {
            return self.cool_since.map(|c| c + lim.cooldown_ms);
        }
        match self.phase {
            Phase::Pausing(u) | Phase::Running(u) => Some(u),
            Phase::Normal => None,
        }
    }

    pub fn active(&self) -> bool {
        self.stopped || self.phase != Phase::Normal || self.hot_since.is_some() || self.over_since.is_some()
    }

    pub fn reset(&mut self) {
        *self = Guard { last_temp: self.last_temp, ..Default::default() };
    }

    pub fn update(&mut self, temp: Option<f64>, now: i64, lim: &Limits) -> Option<Event> {
        let Some(t) = temp else {
            // No sensor: while stopped, assume an idle device cools down within a few cooldowns.
            if self.stopped && self.stopped_at.is_some_and(|s| now - s >= lim.cooldown_ms * 3) {
                self.reset();
                return Some(Event::Recovered { temp: f64::NAN });
            }
            return None;
        };
        self.last_temp = Some(t);
        if self.stopped {
            if t <= lim.reduce_c - lim.resume_margin_c {
                let since = *self.cool_since.get_or_insert(now);
                if now - since >= lim.cooldown_ms {
                    self.reset();
                    return Some(Event::Recovered { temp: t });
                }
            } else {
                self.cool_since = None;
            }
            return None;
        }
        if t >= lim.stop_c {
            let since = *self.over_since.get_or_insert(now);
            if now - since >= lim.sustain_ms {
                *self = Guard { stopped: true, stopped_at: Some(now), last_temp: Some(t), ..Default::default() };
                return Some(Event::Stopped { temp: t });
            }
            if self.level < 3 {
                self.level = 3;
                self.phase = Phase::Pausing(now + stage(3).0 * 1000);
                self.hot_since = None;
                return Some(Event::Cooling { level: 3, temp: t });
            }
        } else {
            self.over_since = None;
        }
        match self.phase {
            Phase::Normal => {
                if t >= lim.reduce_c {
                    let since = *self.hot_since.get_or_insert(now);
                    if now - since >= lim.sustain_ms {
                        self.level = 1;
                        self.hot_since = None;
                        self.phase = Phase::Pausing(now + stage(1).0 * 1000);
                        return Some(Event::Cooling { level: 1, temp: t });
                    }
                } else {
                    self.hot_since = None;
                }
            }
            Phase::Pausing(until) => {
                if now >= until && t <= lim.stop_c - 3.0 {
                    self.phase = Phase::Running(now + stage(self.level).1 * 1000);
                }
            }
            Phase::Running(until) => {
                if t <= lim.reduce_c - 3.0 {
                    self.level = 0;
                    self.phase = Phase::Normal;
                    return Some(Event::Cleared { temp: t });
                }
                if now >= until {
                    if t >= lim.reduce_c {
                        let escalated = self.level < 3;
                        self.level = (self.level + 1).min(3);
                        self.phase = Phase::Pausing(now + stage(self.level).0 * 1000);
                        if escalated {
                            return Some(Event::Cooling { level: self.level, temp: t });
                        }
                    } else {
                        self.phase = Phase::Running(now + stage(self.level).1 * 1000);
                    }
                }
            }
        }
        None
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ThermalView {
    pub state: &'static str,
    pub sensor: &'static str,
    pub level: u8,
    pub temp_c: Option<f64>,
    pub reduce_c: f64,
    pub stop_c: f64,
    pub until_ms: Option<i64>,
    pub message: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    const L: Limits = Limits { reduce_c: 85.0, stop_c: 89.0, sustain_ms: 15_000, cooldown_ms: 60_000, resume_margin_c: 5.0 };

    #[test]
    fn staged_cooling_then_clear() {
        let mut g = Guard::default();
        assert_eq!(g.update(Some(86.0), 0, &L), None);
        assert_eq!(g.update(Some(86.0), 10_000, &L), None);
        assert_eq!(g.update(Some(86.0), 15_000, &L), Some(Event::Cooling { level: 1, temp: 86.0 }));
        assert!(g.wants_pause());
        assert_eq!(g.state(), "cooling");
        // pause 4s
        g.update(Some(84.0), 17_000, &L);
        assert!(g.wants_pause());
        g.update(Some(84.0), 19_000, &L);
        assert!(!g.wants_pause());
        assert_eq!(g.state(), "reducing");
        // still hot at the end of the run window → escalate
        assert_eq!(g.update(Some(85.5), 31_000, &L), Some(Event::Cooling { level: 2, temp: 85.5 }));
        assert!(g.wants_pause());
        g.update(Some(83.0), 37_000, &L); // pause over (6s)
        assert_eq!(g.update(Some(81.0), 40_000, &L), Some(Event::Cleared { temp: 81.0 }));
        assert_eq!(g.state(), "normal");
    }

    #[test]
    fn short_spike_ignored() {
        let mut g = Guard::default();
        g.update(Some(87.0), 0, &L);
        g.update(Some(80.0), 5_000, &L);
        assert_eq!(g.update(Some(87.0), 16_000, &L), None);
        assert_eq!(g.state(), "normal");
    }

    #[test]
    fn hard_stop_and_recover() {
        let mut g = Guard::default();
        assert_eq!(g.update(Some(90.0), 0, &L), Some(Event::Cooling { level: 3, temp: 90.0 }));
        assert_eq!(g.update(Some(90.0), 8_000, &L), None);
        assert_eq!(g.update(Some(89.5), 15_000, &L), Some(Event::Stopped { temp: 89.5 }));
        assert!(g.stopped);
        assert_eq!(g.update(Some(82.0), 20_000, &L), None); // not below 80 yet
        assert_eq!(g.update(Some(79.0), 30_000, &L), None);
        assert_eq!(g.update(Some(81.0), 60_000, &L), None); // bounced → cooldown restarts
        assert_eq!(g.update(Some(78.0), 70_000, &L), None);
        assert_eq!(g.update(Some(78.0), 130_000, &L), Some(Event::Recovered { temp: 78.0 }));
        assert_eq!(g.state(), "normal");
    }
}
