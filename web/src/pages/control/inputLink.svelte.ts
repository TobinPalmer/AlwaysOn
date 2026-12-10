// Live link to the agent's `/stream/input` WebSocket: reconnects with backoff, pings every 8 s (the agent
// drops silent clients after 10 s), measures round-trip latency, coalesces pointer motion per animation frame,
// and falls back to REST (`POST /input`) for discrete events while the socket is down.

import { api, wsUrl } from '$lib/core/api';
import { transport, type SocketLike } from '$lib/core/transport';
import type { InputMsg } from '$lib/types/desktop';
import type { IconName } from '$lib/ui/icons';

export type LinkStatus = 'connecting' | 'live' | 'offline';

const PING_MS = 8000;
const BACKOFF = [400, 1000, 2000, 4000, 8000];

export class InputLink {
  status = $state<LinkStatus>('connecting');
  /** Round-trip time of the last ping, ms. */
  rtt = $state<number | null>(null);
  /** The last 24 round-trip times, oldest first (connection popover chart). */
  history = $state<number[]>([]);
  /** Messages sent since the page opened (shown as a tiny activity blip). */
  sent = $state(0);

  #ws: SocketLike | null = null;
  #ping: ReturnType<typeof setInterval> | undefined;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #attempt = 0;
  #pingAt = 0;
  #closed = false;
  #monitor = 0;
  // coalesced motion
  #mx = 0;
  #my = 0;
  #sx = 0;
  #sy = 0;
  #abs: { x: number; y: number } | null = null;
  #raf = 0;

  constructor(monitor = 0) {
    this.#monitor = monitor;
    this.connect();
    document.addEventListener('visibilitychange', this.#onVis);
  }

  #onVis = () => {
    if (document.hidden) this.#drop();
    else if (!this.#ws && !this.#closed) this.connect();
  };

  connect() {
    if (this.#closed) return;
    clearTimeout(this.#retry);
    this.#drop();
    this.status = 'connecting';
    let ws: SocketLike;
    try {
      ws = transport().socket(wsUrl('/stream/input', { monitor: this.#monitor }));
    } catch {
      this.#schedule();
      return;
    }
    this.#ws = ws;
    ws.onopen = () => {
      if (this.#ws !== ws) return;
      this.status = 'live';
      this.#attempt = 0;
      this.#sendPing();
      this.#ping = setInterval(() => this.#sendPing(), PING_MS);
    };
    ws.onmessage = (ev) => {
      if (this.#ws !== ws) return;
      try {
        const m = JSON.parse(String(ev.data)) as { type?: string };
        if (m.type === 'pong' && this.#pingAt) {
          const r = Math.round(performance.now() - this.#pingAt);
          this.rtt = r;
          this.history = [...this.history.slice(-23), r];
        }
      } catch {
        /* binary / junk */
      }
    };
    ws.onclose = () => {
      if (this.#ws !== ws) return;
      this.#ws = null;
      clearInterval(this.#ping);
      if (!this.#closed && !document.hidden) this.#schedule();
    };
    ws.onerror = () => {
      /* onclose follows */
    };
  }

  #schedule() {
    this.status = this.#attempt >= 2 ? 'offline' : 'connecting';
    const wait = BACKOFF[Math.min(this.#attempt++, BACKOFF.length - 1)];
    this.#retry = setTimeout(() => this.connect(), wait);
  }

  #drop() {
    clearInterval(this.#ping);
    const ws = this.#ws;
    this.#ws = null;
    if (ws) {
      ws.onclose = ws.onmessage = ws.onopen = null;
      try {
        ws.close();
      } catch {
        /* already closed */
      }
    }
  }

  #sendPing() {
    this.#pingAt = performance.now();
    this.#raw({ type: 'ping' });
  }

  #raw(m: InputMsg): boolean {
    const ws = this.#ws;
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(JSON.stringify(m));
      return true;
    } catch {
      return false;
    }
  }

  /** Discrete event (click, key, text…): socket when live, else REST so taps are never lost. */
  send(m: InputMsg) {
    this.flush();
    this.sent++;
    if (this.#raw(m)) return;
    if (m.type === 'move_rel' || m.type === 'scroll' || m.type === 'ping') return;
    api.post('/input', { ...m, monitor: this.#monitor }).catch(() => {});
  }

  /** Relative pointer motion in device pixels; coalesced to one message per frame. */
  move(dx: number, dy: number) {
    this.#mx += dx;
    this.#my += dy;
    this.#queue();
  }

  /** Absolute position 0..1 within the selected monitor; coalesced. */
  moveTo(x: number, y: number) {
    this.#abs = { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
    this.#queue();
  }

  /** Wheel notches (+dy = down); fractions accumulate on the agent. */
  scroll(dx: number, dy: number) {
    this.#sx += dx;
    this.#sy += dy;
    this.#queue();
  }

  #queue() {
    if (!this.#raf) this.#raf = requestAnimationFrame(() => this.flush());
  }

  flush() {
    if (this.#raf) cancelAnimationFrame(this.#raf);
    this.#raf = 0;
    if (this.#abs) {
      this.#raw({ type: 'move', ...this.#abs });
      this.#abs = null;
    }
    const dx = Math.trunc(this.#mx);
    const dy = Math.trunc(this.#my);
    if (dx || dy) {
      this.#raw({ type: 'move_rel', dx, dy });
      this.#mx -= dx;
      this.#my -= dy;
    }
    if (Math.abs(this.#sx) >= 0.05 || Math.abs(this.#sy) >= 0.05) {
      this.#raw({ type: 'scroll', dx: +this.#sx.toFixed(2), dy: +this.#sy.toFixed(2) });
      this.#sx = this.#sy = 0;
    }
  }

  get monitor() {
    return this.#monitor;
  }

  /** Hold / release a key (pinch-zoom holds Ctrl while wheeling). */
  hold(key: string, down: boolean) {
    this.send({ type: 'key', key, action: down ? 'down' : 'up' });
  }

  setMonitor(index: number) {
    this.#monitor = index;
    if (!this.#raw({ type: 'monitor', index })) this.connect();
  }

  reconnect() {
    this.#attempt = 0;
    this.connect();
  }

  /** Measure now (the connection popover opens → fresh number instead of one up to 8 s old). */
  probe() {
    if (this.status === 'live') this.#sendPing();
  }

  destroy() {
    this.#closed = true;
    clearTimeout(this.#retry);
    if (this.#raf) cancelAnimationFrame(this.#raf);
    document.removeEventListener('visibilitychange', this.#onVis);
    this.#drop();
  }
}

// ---------------------------------------------------------------------------- display names

/**
 * Monitors report their EDID name, which is often shouted ("LG ULTRAGEAR", "DELL U2723QE"). Title-case
 * long all-caps words, keep short brand acronyms and model numbers as they are:
 * "LG ULTRAGEAR" → "LG Ultragear", "DELL U2723QE" → "Dell U2723QE", "Built-in Display" unchanged.
 */
export function monitorName(name: string | undefined, fallback = 'your PC'): string {
  if (!name?.trim()) return fallback;
  return name
    .trim()
    .split(/(\s+)/)
    .map((w) => (/^[A-Z]{4,}$/.test(w) ? w[0] + w.slice(1).toLowerCase() : w))
    .join('');
}

// ---------------------------------------------------------------------------- keys

export type Mod = 'ctrl' | 'alt' | 'shift' | 'win';

export const MODS: { id: Mod; label: string }[] = [
  { id: 'ctrl', label: 'Ctrl' },
  { id: 'alt', label: 'Alt' },
  { id: 'shift', label: 'Shift' },
  { id: 'win', label: 'Win' },
];

export interface Shortcut {
  id: string;
  label: string;
  /** Short glyph shown on the key cap instead of an icon. */
  glyph?: string;
  icon?: IconName;
  key: string;
  modifiers?: Mod[];
  /** Repeat while held (arrows, volume, backspace). */
  repeat?: boolean;
}

export type GroupId = 'keys' | 'num' | 'edit' | 'win' | 'media';

/** F1–F12, shown as a scrolling strip above the navigation keys. */
export const FKEYS: Shortcut[] = Array.from({ length: 12 }, (_, i) => ({ id: `f${i + 1}`, label: `F${i + 1}`, glyph: `F${i + 1}`, key: `f${i + 1}` }));

/** The navigation block (Ins / Home / PgUp …), shown as a compact row under the F-keys. Glyphs use the
 *  same title-case abbreviations as every other key cap (Esc, Tab, Del, PgUp …). */
export const NAVKEYS: Shortcut[] = [
  { id: 'ins', label: 'Insert', glyph: 'Ins', key: 'insert' },
  { id: 'home', label: 'Home', glyph: 'Home', key: 'home' },
  { id: 'end', label: 'End', glyph: 'End', key: 'end' },
  { id: 'pgup', label: 'Page Up', glyph: 'PgUp', key: 'pageup', repeat: true },
  { id: 'pgdn', label: 'Page Down', glyph: 'PgDn', key: 'pagedown', repeat: true },
  { id: 'prtsc', label: 'Print Screen', glyph: 'PrtSc', key: 'printscreen' },
];

export const SHORTCUT_GROUPS: { id: GroupId; label: string; keys: Shortcut[] }[] = [
  {
    id: 'keys',
    label: 'Keys',
    keys: [
      { id: 'esc', label: 'Escape', glyph: 'Esc', key: 'esc' },
      { id: 'up', label: 'Up', icon: 'chevron-up', key: 'up', repeat: true },
      { id: 'tab', label: 'Tab', glyph: 'Tab', key: 'tab' },
      { id: 'left', label: 'Left', icon: 'chevron-left', key: 'left', repeat: true },
      { id: 'down', label: 'Down', icon: 'chevron-down', key: 'down', repeat: true },
      { id: 'right', label: 'Right', icon: 'chevron-right', key: 'right', repeat: true },
      { id: 'bksp', label: 'Backspace', icon: 'backspace', key: 'backspace', repeat: true },
      { id: 'del', label: 'Delete', glyph: 'Del', key: 'delete', repeat: true },
      { id: 'enter', label: 'Enter', glyph: '↵', key: 'enter' },
    ],
  },
  {
    // The agent has no numpad virtual keys yet (backend gap), so digits and operators are typed as
    // characters — identical for text fields, spreadsheets and calculators.
    id: 'num',
    label: 'Numpad',
    keys: [
      { id: 'n7', label: '7', glyph: '7', key: '7' },
      { id: 'n8', label: '8', glyph: '8', key: '8' },
      { id: 'n9', label: '9', glyph: '9', key: '9' },
      { id: 'ndiv', label: 'Divide', glyph: '÷', key: '/' },
      { id: 'n4', label: '4', glyph: '4', key: '4' },
      { id: 'n5', label: '5', glyph: '5', key: '5' },
      { id: 'n6', label: '6', glyph: '6', key: '6' },
      { id: 'nmul', label: 'Multiply', glyph: '×', key: '*' },
      { id: 'n1', label: '1', glyph: '1', key: '1' },
      { id: 'n2', label: '2', glyph: '2', key: '2' },
      { id: 'n3', label: '3', glyph: '3', key: '3' },
      { id: 'nsub', label: 'Minus', glyph: '−', key: '-' },
      { id: 'n0', label: '0', glyph: '0', key: '0' },
      { id: 'ndot', label: 'Decimal point', glyph: '.', key: '.' },
      { id: 'nent', label: 'Enter', glyph: '↵', key: 'enter' },
      { id: 'nadd', label: 'Plus', glyph: '+', key: '+' },
    ],
  },
  {
    id: 'edit',
    label: 'Edit',
    keys: [
      { id: 'copy', label: 'Copy', icon: 'copy', key: 'c', modifiers: ['ctrl'] },
      { id: 'paste', label: 'Paste', icon: 'clipboard', key: 'v', modifiers: ['ctrl'] },
      { id: 'cut', label: 'Cut', glyph: '✂', key: 'x', modifiers: ['ctrl'] },
      { id: 'undo', label: 'Undo', icon: 'history', key: 'z', modifiers: ['ctrl'] },
      { id: 'all', label: 'Select All', icon: 'text', key: 'a', modifiers: ['ctrl'] },
      { id: 'find', label: 'Find', icon: 'search', key: 'f', modifiers: ['ctrl'] },
    ],
  },
  {
    id: 'win',
    label: 'Windows',
    keys: [
      { id: 'alttab', label: 'Switch App', icon: 'window', key: 'tab', modifiers: ['alt'] },
      { id: 'taskview', label: 'Task View', icon: 'apps', key: 'tab', modifiers: ['win'] },
      { id: 'desktop', label: 'Show Desktop', icon: 'screen', key: 'd', modifiers: ['win'] },
      { id: 'start', label: 'Start', icon: 'home', key: 'win' },
      { id: 'close', label: 'Close Window', icon: 'close', key: 'f4', modifiers: ['alt'] },
      { id: 'lock', label: 'Lock', icon: 'lock', key: 'l', modifiers: ['win'] },
    ],
  },
  {
    id: 'media',
    label: 'Media',
    keys: [
      { id: 'prev', label: 'Previous', icon: 'previous', key: 'prev' },
      { id: 'play', label: 'Play/Pause', icon: 'play', key: 'playpause' },
      { id: 'next', label: 'Next', icon: 'next', key: 'next' },
    ],
  },
];

/** System gestures on the pad (3/4 fingers) → Windows shortcuts, with the HUD label shown. */
export const GESTURES = {
  up: { label: 'Task View', icon: 'apps', key: 'tab', modifiers: ['win'] },
  down: { label: 'Show Desktop', icon: 'screen', key: 'd', modifiers: ['win'] },
  left: { label: 'Next Desktop', icon: 'chevron-right', key: 'right', modifiers: ['ctrl', 'win'] },
  right: { label: 'Previous Desktop', icon: 'chevron-left', key: 'left', modifiers: ['ctrl', 'win'] },
  tap4: { label: 'Quick Settings', icon: 'sliders', key: 'a', modifiers: ['win'] },
} satisfies Record<string, { label: string; icon: IconName; key: string; modifiers: Mod[] }>;

/** Minimal edit script between two strings: delete `del` chars from the end of the common prefix, then insert. */
export function diffText(prev: string, next: string): { del: number; ins: string } {
  let i = 0;
  const n = Math.min(prev.length, next.length);
  while (i < n && prev[i] === next[i]) i++;
  return { del: [...prev.slice(i)].length, ins: next.slice(i) };
}

// ---------------------------------------------------------------------------- prefs

export interface InputPrefs {
  speed: number; // 0..1
  natural: boolean;
  tapToClick: boolean;
  mode: 'trackpad' | 'direct';
  /** three/four-finger swipes and taps send Windows shortcuts */
  gestures: boolean;
  /** trackpad mode: the PC's screen as a dimmed backdrop behind the pad */
  backdrop: boolean;
  /** dictation: let Gemini add punctuation and drop filler words before typing (with a preview) */
  cleanup: boolean;
}

const PREFS_KEY = 'ao.input.prefs';

export function loadPrefs(): InputPrefs {
  const d: InputPrefs = { speed: 0.5, natural: true, tapToClick: true, mode: 'trackpad', gestures: true, backdrop: false, cleanup: true };
  try {
    return { ...d, ...(JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<InputPrefs>) };
  } catch {
    return d;
  }
}

export function savePrefs(p: InputPrefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* private mode */
  }
}
