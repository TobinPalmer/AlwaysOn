// Types for the ao-desktop crate (media, audio, display, clipboard, apps/windows, screen,
// camera, mic/talkback, remote input). See docs/API.md → "Desktop (ao-desktop)".

// ------------------------------------------------------------------ topics

/** Topic `media` (GET /media). When nothing is playing: `{active:false, playing:false, title:'', ...}`. */
export interface MediaState {
  active: boolean;
  title: string;
  artist: string;
  album: string;
  /** Friendly app name ("Spotify", "Chrome"). */
  app: string;
  /** Raw AppUserModelId. */
  app_id?: string;
  playing: boolean;
  status?: 'playing' | 'paused' | 'stopped' | 'changing' | 'closed' | 'opened';
  position_s?: number | null;
  duration_s?: number | null;
  /** Server time (ms) `position_s` was sampled at — extrapolate while `playing`. */
  position_ts?: number;
  /** `/api/v1/media/artwork?v=<hash>` (append `&token=` for <img>), null if none. */
  artwork_url?: string | null;
  can_play?: boolean;
  can_pause?: boolean;
  can_next?: boolean;
  can_previous?: boolean;
  can_seek?: boolean;
}

export type MediaCommand = 'play' | 'pause' | 'toggle' | 'next' | 'previous' | 'seek';

export interface AudioDevice {
  id: string;
  name: string;
  default: boolean;
}

/** Topic `audio` (GET /audio). */
export interface AudioState {
  /** 0..1 master volume of the default output. */
  volume: number;
  muted: boolean;
  mic_muted: boolean | null;
  mic_volume: number | null;
  devices: AudioDevice[];
  inputs: AudioDevice[];
  /** Whether POST /audio/device can switch the default output. */
  can_switch: boolean;
  /** Per-app mixer entries on the default output (absent on older agents). */
  sessions?: AudioSession[];
}

/** One per-app mixer entry of `AudioState.sessions`. */
export interface AudioSession {
  id: string;
  name: string;
  /** Exe file name, or `system` for system sounds. */
  app: string;
  pid: number;
  /** 0..1 */
  volume: number;
  muted: boolean;
}

/** Topic `display` (GET /display). */
export interface DisplayState {
  /** 0..1, null when the panel doesn't support WMI brightness (external monitors). */
  brightness: number | null;
}

/** Topics `camera`, `mic`, `screen`. */
export interface ViewerState {
  /** True while someone is watching/listening (device is open). */
  active: boolean;
  /** Names of the paired devices currently viewing. */
  viewers: string[];
  since_ms: number | null;
  /** `screen` only: devices with remote control open. */
  controllers?: string[];
  /** `mic` only: devices currently talking through the PC speakers. */
  talkback?: string[];
}

export interface WindowInfo {
  /** HWND. */
  id: number;
  title: string;
  app: string;
  exe: string;
  pid: number;
  focused: boolean;
  minimized: boolean;
  maximized: boolean;
  /** `/api/v1/windows/icon?pid=N` (PNG). */
  icon_url: string;
  /** GlazeWM workspace name holding this window; null if unmanaged / no GlazeWM (absent on older agents). */
  workspace?: string | null;
}

export interface GlazeWorkspace {
  name: string;
  display_name: string | null;
  focused: boolean;
  displayed: boolean;
  window_count: number;
}

/** Topic `windows` (GET /windows). */
export interface WindowsState {
  windows: WindowInfo[];
  /** null when GlazeWM isn't running / reachable. */
  workspaces: GlazeWorkspace[] | null;
  glazewm: boolean;
}

// ------------------------------------------------------------------ REST

export interface App {
  /** AppUserModelId / shell:AppsFolder id. */
  id: string;
  name: string;
  /** `/api/v1/apps/icon?id=...` (PNG, `&size=16..256`). */
  icon_url: string;
}
export interface AppsResponse {
  apps: App[];
}

export type WindowAction = 'focus' | 'close' | 'minimize' | 'maximize' | 'restore';

export type ClipboardContent =
  | { kind: 'text'; text: string; truncated: boolean }
  | { kind: 'image'; image: string; width: number; height: number }
  | { kind: 'empty' };

/** Topic `clipboard`: change notifications (content itself via GET /clipboard). */
export interface ClipboardTopic {
  changed_ms: number;
  /** Last change was skipped as password-manager content. */
  private: boolean;
  latest: ClipboardLatest | null;
  /** Entries in the history. */
  count: number;
}
export interface ClipboardLatest {
  id: string;
  kind: 'text' | 'image';
  /** ≤ 200 chars (text only). */
  preview?: string | null;
  chars?: number | null;
  width?: number | null;
  height?: number | null;
}

/** One `GET /clipboard/history` entry (newest first). */
export interface ClipboardHistoryEntry {
  id: string;
  ts: number;
  kind: 'text' | 'image';
  /** Cut to 4000 chars; `chars` = full length. */
  text?: string;
  chars?: number;
  width?: number;
  height?: number;
}
export interface ClipboardHistory {
  entries: ClipboardHistoryEntry[];
  max: number;
}

/** `GET /tts/voices`. Pass a `name` as `voice` to POST /speak. */
export interface TtsVoice {
  name: string;
  lang: string;
  gender: 'female' | 'male' | null;
}
export interface TtsVoices {
  voices: TtsVoice[];
  default: string | null;
}

export interface Monitor {
  index: number;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  primary: boolean;
}

export interface CameraDevice {
  index: number;
  id: string;
  name: string;
}

// ------------------------------------------------------------------ streaming WebSockets
// All: auth via `?token=`; client must send `{"type":"ping"}` (or "ping") at least every
// 10 s — the server closes after 25 s of silence and answers `{"type":"pong"}`.
// Server text frames are JSON; binary frames are media.

export interface StreamError {
  type: 'error';
  error: string;
}
export interface StreamPong {
  type: 'pong';
}

/** /stream/screen text frames (binary frames = JPEG). */
export type ScreenServerMsg =
  | { type: 'monitor'; monitor: Monitor; monitors: Monitor[] }
  | { type: 'info'; width: number; height: number; monitor: Monitor }
  /** Capture problem (locked / secure desktop); `error:null` = recovered. */
  | { type: 'status'; error: string | null }
  | StreamError
  | StreamPong;

/** Client → /stream/screen. */
export interface ScreenConfigMsg {
  type: 'config';
  fps?: number;
  scale?: number;
  quality?: number;
  max_width?: number;
  monitor?: number;
}

/** /stream/camera text frames (binary frames = JPEG). */
export type CameraServerMsg =
  | { type: 'info'; width: number; height: number; fps: number; mode: 'mjpeg' | 'raw'; device: string }
  | StreamError
  | StreamPong;

/** /stream/mic and /stream/talk: binary frames are s16le mono PCM @ 16 kHz (mic: 640 samples = 40 ms). */
export interface AudioStreamInfo {
  type: 'info';
  format: 's16le';
  sample_rate: 16000;
  channels: 1;
  chunk_ms?: number;
  device: string;
  device_rate: number;
}
export type AudioServerMsg = AudioStreamInfo | StreamError | StreamPong;

export type MouseButton = 'left' | 'right' | 'middle' | 'back' | 'forward';

/**
 * Client → /stream/input (and body of POST /input, plus optional `monitor`).
 * x/y are normalized 0..1 within the selected monitor; dx/dy for move_rel are pixels;
 * scroll dx/dy are wheel notches (fractions accumulate, +dy = down).
 */
export type InputMsg =
  | { type: 'move'; x: number; y: number }
  | { type: 'move_rel'; dx: number; dy: number }
  | { type: 'click'; button?: MouseButton; x?: number; y?: number; double?: boolean }
  | { type: 'down'; button?: MouseButton; x?: number; y?: number }
  | { type: 'up'; button?: MouseButton; x?: number; y?: number }
  | { type: 'scroll'; dx?: number; dy?: number }
  | { type: 'key'; key: string; modifiers?: string[]; action?: 'press' | 'down' | 'up' }
  | { type: 'text'; text: string }
  | { type: 'monitor'; index: number }
  | { type: 'ping' };
