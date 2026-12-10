// Live link to the agent's `/stream/input` WebSocket: reconnects with backoff, pings every 8 s (the agent
// drops silent clients after 10 s), measures round-trip latency, coalesces pointer motion per animation frame,
// and falls back to REST (`POST /input`) for discrete events while the socket is down.

import { api, getToken, url } from '$lib/core/api';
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
    const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    let ws: SocketLike;
    try {
      ws = transport().socket(proto + location.host + url('/stream/input', { token: getToken(), monitor: this.#monitor }));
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
        if (m.type === 'pong' && this.#pingAt) this.rtt = Math.round(performance.now() - this.#pingAt);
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

  setMonitor(index: number) {
    this.#monitor = index;
    if (!this.#raw({ type: 'monitor', index })) this.connect();
  }

  reconnect() {
    this.#attempt = 0;
    this.connect();
  }

  destroy() {
    this.#closed = true;
    clearTimeout(this.#retry);
    if (this.#raf) cancelAnimationFrame(this.#raf);
    document.removeEventListener('visibilitychange', this.#onVis);
    this.#drop();
  }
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

export const SHORTCUT_GROUPS: { id: string; label: string; keys: Shortcut[] }[] = [
  {
    id: 'nav',
    label: 'Keys',
    keys: [
      { id: 'esc', label: 'Escape', glyph: 'esc', key: 'escape' },
      { id: 'up', label: 'Up', icon: 'chevron-up', key: 'up', repeat: true },
      { id: 'tab', label: 'Tab', glyph: 'tab', key: 'tab' },
      { id: 'left', label: 'Left', icon: 'chevron-left', key: 'left', repeat: true },
      { id: 'down', label: 'Down', icon: 'chevron-down', key: 'down', repeat: true },
      { id: 'right', label: 'Right', icon: 'chevron-right', key: 'right', repeat: true },
      { id: 'bksp', label: 'Backspace', glyph: '⌫', key: 'backspace', repeat: true },
      { id: 'del', label: 'Delete', glyph: 'del', key: 'delete', repeat: true },
      { id: 'enter', label: 'Enter', glyph: '↵', key: 'enter' },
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
      { id: 'all', label: 'Select All', glyph: 'A', key: 'a', modifiers: ['ctrl'] },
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
      { id: 'voldown', label: 'Volume Down', icon: 'minus', key: 'volumedown', repeat: true },
      { id: 'mute', label: 'Mute', icon: 'volume-mute', key: 'volumemute' },
      { id: 'volup', label: 'Volume Up', icon: 'plus', key: 'volumeup', repeat: true },
      { id: 'prev', label: 'Previous', icon: 'previous', key: 'prev' },
      { id: 'play', label: 'Play/Pause', icon: 'play', key: 'playpause' },
      { id: 'next', label: 'Next', icon: 'next', key: 'next' },
    ],
  },
];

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
}

const PREFS_KEY = 'ao.input.prefs';

export function loadPrefs(): InputPrefs {
  const d: InputPrefs = { speed: 0.5, natural: true, tapToClick: true, mode: 'trackpad' };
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
