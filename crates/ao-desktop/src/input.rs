//! Synthetic keyboard / mouse input (enigo; Windows SendInput). One dedicated thread owns the
//! `Enigo` handle; callers post commands. Used by `POST /input/*` and the `/stream/input` WS.

use crate::platform::Monitor;
use ao_core::{ApiError, ApiResult};
use serde::Deserialize;
use std::sync::mpsc;
use parking_lot::Mutex;
use tokio::sync::oneshot;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Btn {
    Left,
    Right,
    Middle,
    Back,
    Forward,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Dir {
    Click,
    Down,
    Up,
}

#[derive(Debug, Clone)]
pub enum Cmd {
    /// Absolute virtual-desktop pixel coordinates.
    MoveAbs(i32, i32),
    MoveRel(i32, i32),
    Button(Btn, Dir),
    /// Wheel notches (fractions accumulate). +dy = scroll down, +dx = scroll right.
    Scroll(f64, f64),
    Key { key: String, mods: Vec<String>, dir: Dir },
    Text(String),
}

/// Remote-input message (WS `/stream/input` and `POST /input`). Coordinates are normalized
/// 0..1 relative to the selected monitor.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum InputMsg {
    Move { x: f64, y: f64 },
    MoveRel { dx: f64, dy: f64 },
    Click {
        button: Option<Btn>,
        x: Option<f64>,
        y: Option<f64>,
        #[serde(default)]
        double: bool,
    },
    Down { button: Option<Btn>, x: Option<f64>, y: Option<f64> },
    Up { button: Option<Btn>, x: Option<f64>, y: Option<f64> },
    Scroll {
        #[serde(default)]
        dx: f64,
        #[serde(default)]
        dy: f64,
    },
    Key {
        key: String,
        #[serde(default)]
        modifiers: Vec<String>,
        /// `press` (default) | `down` | `up`
        action: Option<String>,
    },
    Text { text: String },
    /// Switch the monitor that normalized coordinates refer to.
    Monitor { index: usize },
}

/// Normalized 0..1 point on `m` → virtual-desktop physical pixel.
pub fn abs_point(m: &Monitor, x: f64, y: f64) -> (i32, i32) {
    let x = x.clamp(0.0, 1.0);
    let y = y.clamp(0.0, 1.0);
    let px = m.x + ((m.width.saturating_sub(1)) as f64 * x).round() as i32;
    let py = m.y + ((m.height.saturating_sub(1)) as f64 * y).round() as i32;
    (px, py)
}

/// Translate a message into engine commands.
pub fn to_cmds(msg: &InputMsg, m: &Monitor) -> Vec<Cmd> {
    let mv = |x: Option<f64>, y: Option<f64>| match (x, y) {
        (Some(x), Some(y)) => {
            let (px, py) = abs_point(m, x, y);
            Some(Cmd::MoveAbs(px, py))
        }
        _ => None,
    };
    let mut out = Vec::new();
    match msg {
        InputMsg::Move { x, y } => out.extend(mv(Some(*x), Some(*y))),
        InputMsg::MoveRel { dx, dy } => out.push(Cmd::MoveRel(dx.round() as i32, dy.round() as i32)),
        InputMsg::Click { button, x, y, double } => {
            out.extend(mv(*x, *y));
            let b = button.unwrap_or(Btn::Left);
            out.push(Cmd::Button(b, Dir::Click));
            if *double {
                out.push(Cmd::Button(b, Dir::Click));
            }
        }
        InputMsg::Down { button, x, y } => {
            out.extend(mv(*x, *y));
            out.push(Cmd::Button(button.unwrap_or(Btn::Left), Dir::Down));
        }
        InputMsg::Up { button, x, y } => {
            out.extend(mv(*x, *y));
            out.push(Cmd::Button(button.unwrap_or(Btn::Left), Dir::Up));
        }
        InputMsg::Scroll { dx, dy } => out.push(Cmd::Scroll(*dx, *dy)),
        InputMsg::Key { key, modifiers, action } => {
            let dir = match action.as_deref() {
                Some("down") => Dir::Down,
                Some("up") => Dir::Up,
                _ => Dir::Click,
            };
            out.push(Cmd::Key { key: key.clone(), mods: modifiers.clone(), dir });
        }
        InputMsg::Text { text } => out.push(Cmd::Text(text.chars().take(10_000).collect())),
        InputMsg::Monitor { .. } => {}
    }
    out
}

type Job = (Cmd, Option<oneshot::Sender<ApiResult<()>>>);

static TX: Mutex<Option<mpsc::SyncSender<Job>>> = Mutex::new(None);

fn sender() -> ApiResult<mpsc::SyncSender<Job>> {
    if !supported() {
        return Err(ApiError::unsupported("input"));
    }
    let mut g = TX.lock();
    if let Some(tx) = g.as_ref() {
        return Ok(tx.clone());
    }
    let (tx, rx) = mpsc::sync_channel::<Job>(1024);
    std::thread::Builder::new()
        .name("ao-input".into())
        .spawn(move || engine::run(rx))
        .map_err(|e| ApiError::internal(format!("input thread: {e}")))?;
    *g = Some(tx.clone());
    Ok(tx)
}

pub fn supported() -> bool {
    cfg!(any(windows, target_os = "macos"))
}

/// Fire-and-forget (remote-input stream). Drops the command if the queue is full.
pub fn post(cmd: Cmd) -> ApiResult<()> {
    let tx = sender()?;
    match tx.try_send((cmd, None)) {
        Ok(()) | Err(mpsc::TrySendError::Full(_)) => Ok(()),
        Err(mpsc::TrySendError::Disconnected(_)) => {
            *TX.lock() = None;
            Err(ApiError::internal("input engine stopped"))
        }
    }
}

/// Run a command and wait for the result.
pub async fn exec(cmd: Cmd) -> ApiResult<()> {
    let tx = sender()?;
    let (otx, orx) = oneshot::channel();
    if tx.try_send((cmd, Some(otx))).is_err() {
        *TX.lock() = None;
        return Err(ApiError::internal("input engine busy"));
    }
    orx.await.map_err(|_| ApiError::internal("input engine stopped"))?
}

#[cfg(any(windows, target_os = "macos"))]
mod engine {
    use super::*;
    use enigo::{Axis, Button, Coordinate, Direction, Enigo, Key, Keyboard, Mouse, Settings};

    fn key_for(name: &str) -> ApiResult<Key> {
        let n = name.trim();
        let mut chars = n.chars();
        if let (Some(c), None) = (chars.next(), chars.clone().next()) {
            return Ok(Key::Unicode(c.to_ascii_lowercase()));
        }
        let l = n.to_ascii_lowercase().replace(['_', '-', ' '], "");
        if let Some(num) = l.strip_prefix('f').and_then(|d| d.parse::<u8>().ok()) {
            return Ok(match num {
                1 => Key::F1,
                2 => Key::F2,
                3 => Key::F3,
                4 => Key::F4,
                5 => Key::F5,
                6 => Key::F6,
                7 => Key::F7,
                8 => Key::F8,
                9 => Key::F9,
                10 => Key::F10,
                11 => Key::F11,
                12 => Key::F12,
                13 => Key::F13,
                14 => Key::F14,
                15 => Key::F15,
                16 => Key::F16,
                17 => Key::F17,
                18 => Key::F18,
                19 => Key::F19,
                20 => Key::F20,
                _ => return Err(ApiError::bad(format!("unknown key '{name}'"))),
            });
        }
        Ok(match l.as_str() {
            "enter" | "return" => Key::Return,
            "tab" => Key::Tab,
            "esc" | "escape" => Key::Escape,
            "backspace" => Key::Backspace,
            "delete" | "del" => Key::Delete,
            "space" | "spacebar" => Key::Space,
            "up" | "arrowup" => Key::UpArrow,
            "down" | "arrowdown" => Key::DownArrow,
            "left" | "arrowleft" => Key::LeftArrow,
            "right" | "arrowright" => Key::RightArrow,
            "home" => Key::Home,
            "end" => Key::End,
            "pageup" | "pgup" => Key::PageUp,
            "pagedown" | "pgdn" => Key::PageDown,
            "shift" => Key::Shift,
            "ctrl" | "control" => Key::Control,
            "alt" | "option" => Key::Alt,
            "meta" | "win" | "windows" | "super" | "cmd" | "command" => Key::Meta,
            "capslock" => Key::CapsLock,
            "volumeup" => Key::VolumeUp,
            "volumedown" => Key::VolumeDown,
            "volumemute" | "mute" => Key::VolumeMute,
            "playpause" | "mediaplaypause" => Key::MediaPlayPause,
            "next" | "nexttrack" | "medianexttrack" => Key::MediaNextTrack,
            "prev" | "previous" | "prevtrack" | "mediaprevtrack" => Key::MediaPrevTrack,
            #[cfg(windows)]
            "insert" | "ins" => Key::Insert,
            #[cfg(windows)]
            "printscreen" | "printscr" | "prtsc" => Key::PrintScr,
            _ => return Err(ApiError::bad(format!("unknown key '{name}'"))),
        })
    }

    fn button(b: Btn) -> Button {
        match b {
            Btn::Left => Button::Left,
            Btn::Right => Button::Right,
            Btn::Middle => Button::Middle,
            Btn::Back => Button::Back,
            Btn::Forward => Button::Forward,
        }
    }

    fn dir(d: Dir) -> Direction {
        match d {
            Dir::Click => Direction::Click,
            Dir::Down => Direction::Press,
            Dir::Up => Direction::Release,
        }
    }

    fn e<E: std::fmt::Display>(x: E) -> ApiError {
        ApiError::internal(format!("input: {x}"))
    }

    struct State {
        enigo: Enigo,
        acc: (f64, f64),
    }

    fn apply(s: &mut State, cmd: Cmd) -> ApiResult<()> {
        match cmd {
            Cmd::MoveAbs(x, y) => {
                #[cfg(windows)]
                {
                    crate::platform::set_cursor_pos(x, y)
                }
                #[cfg(not(windows))]
                {
                    s.enigo.move_mouse(x, y, Coordinate::Abs).map_err(e)
                }
            }
            Cmd::MoveRel(dx, dy) => s.enigo.move_mouse(dx, dy, Coordinate::Rel).map_err(e),
            Cmd::Button(b, d) => s.enigo.button(button(b), dir(d)).map_err(e),
            Cmd::Scroll(dx, dy) => {
                s.acc.0 += dx;
                s.acc.1 += dy;
                let (ix, iy) = (s.acc.0.trunc() as i32, s.acc.1.trunc() as i32);
                s.acc.0 -= ix as f64;
                s.acc.1 -= iy as f64;
                if iy != 0 {
                    s.enigo.scroll(iy, Axis::Vertical).map_err(e)?;
                }
                if ix != 0 {
                    s.enigo.scroll(ix, Axis::Horizontal).map_err(e)?;
                }
                Ok(())
            }
            Cmd::Key { key, mods, dir: d } => {
                let k = key_for(&key)?;
                let mods: Vec<Key> = mods.iter().map(|m| key_for(m)).collect::<ApiResult<_>>()?;
                for m in &mods {
                    s.enigo.key(*m, Direction::Press).map_err(e)?;
                }
                let r = s.enigo.key(k, dir(d)).map_err(e);
                for m in mods.iter().rev() {
                    let _ = s.enigo.key(*m, Direction::Release);
                }
                r
            }
            Cmd::Text(t) => {
                if t.is_empty() {
                    return Ok(());
                }
                s.enigo.text(&t).map_err(e)
            }
        }
    }

    pub fn run(rx: mpsc::Receiver<Job>) {
        #[cfg(windows)]
        crate::platform::thread_dpi_aware();
        let mut state = match Enigo::new(&Settings::default()) {
            Ok(en) => State { enigo: en, acc: (0.0, 0.0) },
            Err(err) => {
                tracing::warn!("enigo init failed: {err}");
                *TX.lock() = None;
                while let Ok((_, reply)) = rx.recv() {
                    if let Some(r) = reply {
                        let _ = r.send(Err(ApiError::unsupported(format!("input: {err}"))));
                    }
                }
                return;
            }
        };
        while let Ok((cmd, reply)) = rx.recv() {
            let r = apply(&mut state, cmd);
            if let Err(err) = &r {
                tracing::debug!("input: {err}");
            }
            if let Some(tx) = reply {
                let _ = tx.send(r);
            }
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod engine {
    use super::*;
    pub fn run(rx: mpsc::Receiver<Job>) {
        while let Ok((_, reply)) = rx.recv() {
            if let Some(r) = reply {
                let _ = r.send(Err(ApiError::unsupported("input")));
            }
        }
    }
}
