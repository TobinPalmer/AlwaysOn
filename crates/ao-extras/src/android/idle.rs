//! A Salt & Straw launch arms exactly one factory reset. Streaming, screenshots,
//! inbox checks and keeping an emulator warm never extend this deadline.
use super::{factory_reset, save, template_installers, Instance, Store, LIFECYCLE, STORE};
use ao_core::{now_ms, ApiError, ApiResult};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};

pub(super) const IDLE_MS: i64 = 30 * 60 * 1000;
static DIRTY: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum IdleReset {
    #[default]
    Off,
    Waiting {
        at_ms: i64,
    },
    Resetting,
    Failed,
}

impl IdleReset {
    pub(super) fn after_launch(now: i64) -> Self {
        Self::Waiting {
            at_ms: now.saturating_add(IDLE_MS),
        }
    }

    pub(super) fn restore(&mut self) {
        match self {
            // Never automatically repeat an interrupted destructive operation.
            Self::Resetting => *self = Self::Failed,
            // Input is checkpointed every 30s. Allow for a partially saved interval.
            Self::Waiting { at_ms } => *at_ms = at_ms.saturating_add(30_000),
            _ => {}
        }
    }

    pub(super) fn waiting(self) -> bool {
        matches!(self, Self::Waiting { .. })
    }

    fn due(self, now: i64) -> bool {
        matches!(self, Self::Waiting { at_ms } if at_ms <= now)
    }

    fn touch(&mut self, now: i64) {
        if self.waiting() {
            *self = Self::after_launch(now);
        }
    }
}

// Keep touch events off the disk I/O path. The lifecycle worker checkpoints
// changed deadlines alongside the other emulator state.
pub(super) fn input(session: &Instance) -> ApiResult<()> {
    let s = STORE
        .get()
        .ok_or_else(|| ApiError::bad("Android is unavailable"))?;
    let mut instances = s.instances.lock();
    let current = instances
        .get_mut(&session.id)
        .filter(|i| {
            i.last_reset_ms == session.last_reset_ms && i.idle_reset != IdleReset::Resetting
        })
        .ok_or_else(|| ApiError::Conflict("Device session changed. Refresh Android.".into()))?;
    if current.idle_reset.waiting() {
        current.idle_reset.touch(now_ms());
        DIRTY.store(true, Ordering::Relaxed);
    }
    Ok(())
}

pub(super) fn failed(s: &Store, id: &str) {
    if let Some(i) = s.instances.lock().get_mut(id) {
        i.idle_reset = IdleReset::Failed;
    }
    if let Err(e) = save(s) {
        tracing::warn!("Could not persist Android reset failure: {e}");
    }
}

// This check and the transition to Resetting are atomic with respect to input.
// Checking APKs can take several seconds, during which a user can resume using the phone.
fn claim(s: &Store, candidate: &Instance) -> bool {
    let mut instances = s.instances.lock();
    let Some(current) = instances.get_mut(&candidate.id) else {
        return false;
    };
    if current.last_reset_ms != candidate.last_reset_ms
        || current.idle_reset != candidate.idle_reset
        || !current.idle_reset.due(now_ms())
    {
        return false;
    }
    current.idle_reset = IdleReset::Resetting;
    true
}

pub(super) fn sweep(s: &Store) {
    let Ok(_guard) = LIFECYCLE.try_lock() else {
        return;
    };
    if DIRTY.swap(false, Ordering::Relaxed) {
        if let Err(e) = save(s) {
            DIRTY.store(true, Ordering::Relaxed);
            tracing::warn!("Could not checkpoint Android inactivity: {e}");
        }
    }
    let now = now_ms();
    let due = s
        .instances
        .lock()
        .values()
        .filter(|i| i.idle_reset.due(now))
        .cloned()
        .collect::<Vec<_>>();
    for i in due {
        let installers = template_installers(i.salt_straw_only);
        if !claim(s, &i) {
            continue;
        }
        match installers {
            Ok(paths) => {
                if let Err(e) = factory_reset(s, i, &paths) {
                    tracing::warn!("Salt & Straw idle reset failed: {e}");
                }
            }
            Err(e) => {
                failed(s, &i.id);
                tracing::warn!("Salt & Straw idle reset skipped before erasing data: {e}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn legacy_device() -> Instance {
        serde_json::from_value(serde_json::json!({
            "id":"fixture", "name":"Shared", "avd":"test", "android_id":"abcd",
            "created_ms":1, "running":true, "salt_straw_installed":true
        }))
        .unwrap()
    }

    #[test]
    fn upgrades_and_ordinary_input_do_not_arm_a_reset() {
        let mut i = legacy_device();
        i.idle_reset.restore();
        i.idle_reset.touch(10);
        assert_eq!(i.idle_reset, IdleReset::Off);
        assert!(!i.idle_reset.due(i64::MAX));
        assert!(i.salt_location_granted.is_none());
    }

    #[test]
    fn launch_and_touch_each_allow_thirty_minutes() {
        let mut timer = IdleReset::after_launch(100);
        assert!(!timer.due(1_800_099));
        assert!(timer.due(1_800_100));
        timer.touch(1_800_099);
        assert!(!timer.due(1_800_100));
        assert!(timer.due(3_600_099));
    }

    #[test]
    fn restart_preserves_a_deadline_but_never_repeats_a_wipe() {
        let saved = serde_json::to_vec(&IdleReset::after_launch(300)).unwrap();
        let mut restored: IdleReset = serde_json::from_slice(&saved).unwrap();
        restored.restore();
        assert!(restored.waiting());
        assert!(!restored.due(300 + IDLE_MS - 1));
        assert!(restored.due(300 + IDLE_MS + 30_000));
        let mut interrupted = IdleReset::Resetting;
        interrupted.restore();
        interrupted.touch(400);
        assert_eq!(interrupted, IdleReset::Failed);
        assert!(!interrupted.due(i64::MAX));
    }

    #[test]
    fn a_resumed_or_replaced_session_cannot_be_claimed() {
        let mut i = legacy_device();
        i.idle_reset = IdleReset::Waiting { at_ms: 1 };
        let s = Store {
            file: Default::default(),
            instances: parking_lot::Mutex::new(HashMap::from([(i.id.clone(), i.clone())])),
        };
        let mut stale = i.clone();
        stale.last_reset_ms += 1;
        assert!(!claim(&s, &stale));
        s.instances
            .lock()
            .get_mut(&i.id)
            .unwrap()
            .idle_reset
            .touch(now_ms());
        assert!(!claim(&s, &i));
        s.instances.lock().insert(i.id.clone(), i.clone());
        assert!(claim(&s, &i));
        assert!(!claim(&s, &i));
    }
}
