// Send to PC: modes, link parsing, recents.
import type { IconName } from '$lib/ui/icons';
import type { GlyphName } from './Glyph.svelte';

export type SendMode = 'notify' | 'speak' | 'link' | 'clip';
export type Mode = SendMode | 'find';

export interface ModeMeta {
  id: Mode;
  label: string;
  cap: string | null;
  tone: string;
  icon?: IconName;
  glyph?: GlyphName;
  verb: string;
  noun: string;
  missing: string;
}

export const MODES: ModeMeta[] = [
  { id: 'notify', label: 'Notify', cap: 'notify', tone: 'var(--bad)', icon: 'bell', verb: 'Show Notification', noun: 'Notification', missing: 'Notifications aren’t available on this PC.' },
  { id: 'speak', label: 'Speak', cap: 'tts', tone: 'var(--accent)', glyph: 'speaker-wave', verb: 'Speak on PC', noun: 'Spoken', missing: 'Text-to-speech needs Windows or macOS.' },
  { id: 'link', label: 'Link', cap: null, tone: 'var(--cool)', icon: 'link', verb: 'Open on PC', noun: 'Link', missing: '' },
  { id: 'clip', label: 'Clipboard', cap: 'clipboard', tone: 'var(--warn)', icon: 'clipboard', verb: 'Copy to PC', noun: 'Clipboard', missing: 'This PC has no desktop session to copy into.' },
  { id: 'find', label: 'Find PC', cap: 'audio', tone: 'var(--good)', glyph: 'bell-ring', verb: 'Play Sound', noun: 'Find', missing: 'Find needs audio control on this PC.' },
];
export const modeMeta = (m: Mode) => MODES.find((x) => x.id === m)!;

// ------------------------------------------------------------------------------------------ links

const SCHEMES = ['http', 'https', 'mailto', 'tel', 'spotify', 'steam', 'discord', 'ms-settings', 'zoommtg', 'msteams', 'slack', 'obsidian'];

export interface LinkInfo {
  url: string;
  ok: boolean;
  title: string;
  detail: string;
  icon?: IconName;
  glyph?: GlyphName;
}

const APP: Record<string, [string, IconName | null, GlyphName | null]> = {
  spotify: ['Opens in Spotify', 'music', null],
  steam: ['Opens in Steam', 'apps', null],
  discord: ['Opens in Discord', 'apps', null],
  slack: ['Opens in Slack', 'apps', null],
  msteams: ['Opens in Microsoft Teams', null, 'video'],
  zoommtg: ['Joins in Zoom', null, 'video'],
  'ms-settings': ['Opens Windows Settings', 'settings', null],
  obsidian: ['Opens in Obsidian', 'text', null],
};

const SETTINGS: Record<string, string> = {
  windowsupdate: 'Windows Update',
  sound: 'Sound',
  display: 'Display',
  bluetooth: 'Bluetooth & devices',
  'network-status': 'Network',
  powersleep: 'Power & sleep',
  personalization: 'Personalization',
  appsfeatures: 'Installed apps',
};

/** Turn what the user typed into something /open-url accepts (bare domains get https://, words become a search). */
export function parseLink(raw: string): LinkInfo | null {
  const s = raw.trim();
  if (!s) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(s)?.[1]?.toLowerCase();
  if (scheme && !(scheme === 'localhost' || /^\d+$/.test(s.slice(scheme.length + 1, scheme.length + 2) ?? ''))) {
    if (!SCHEMES.includes(scheme))
      return { url: s, ok: false, title: `${scheme}: links aren’t allowed`, detail: 'Your PC opens web, email, phone and app links like Spotify, Zoom and Teams.', icon: 'warning' };
    if (scheme === 'http' || scheme === 'https') return web(s);
    if (scheme === 'mailto') return { url: s, ok: true, title: decodeURIComponent(s.slice(7).split('?')[0]) || 'New email', detail: 'Starts an email in your mail app', icon: 'send' };
    if (scheme === 'tel') return { url: s, ok: true, title: s.slice(4), detail: 'Calls with Phone Link', icon: 'phone' };
    const [detail, icon, glyph] = APP[scheme];
    const rest = s.slice(scheme.length + 1).replace(/^\/+/, '');
    const name = scheme === 'ms-settings' ? (SETTINGS[rest.toLowerCase()] ?? (rest ? rest[0].toUpperCase() + rest.slice(1) : 'Settings')) : rest;
    return { url: s, ok: true, title: name || detail.replace(/^\w+ in /, ''), detail, icon: icon ?? undefined, glyph: glyph ?? undefined };
  }
  if (/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(s)) return { url: `mailto:${s}`, ok: true, title: s, detail: 'Starts an email in your mail app', icon: 'send' };
  if (/^(localhost|[\w-]+(\.[\w-]+)+)(:\d+)?([/?#]\S*)?$/i.test(s)) return web(`${/^localhost/i.test(s) ? 'http' : 'https'}://${s}`);
  return { url: `https://www.google.com/search?q=${encodeURIComponent(s)}`, ok: true, title: `“${s}”`, detail: 'Searches Google in your browser', icon: 'search' };
}

function web(s: string): LinkInfo {
  try {
    const u = new URL(s);
    const host = u.hostname.replace(/^www\./, '');
    const path = decodeURIComponent(u.pathname + u.search).replace(/\/$/, '');
    return { url: u.href, ok: !!host, title: host + (path.length > 1 ? path : ''), detail: 'Opens in your default browser', glyph: 'globe' };
  } catch {
    return { url: s, ok: false, title: 'That link doesn’t look right', detail: 'Check for typos or missing parts.', icon: 'warning' };
  }
}

// ---------------------------------------------------------------------------------------- recents

export interface Sent {
  id: string;
  mode: SendMode;
  title?: string;
  text: string;
  rate?: number;
  at: number;
}

const KEY = 'ao.everyday.sends';
const MAX = 12;

export function loadSends(): Sent[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => x && typeof x.text === 'string' && MODES.some((m) => m.id === x.mode)).slice(0, MAX) : [];
  } catch {
    return [];
  }
}

export function saveSends(list: Sent[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
  } catch {
    /* private mode */
  }
}

/** newest first; re-sending the same thing moves it to the top instead of duplicating it */
export function withSend(list: Sent[], s: Omit<Sent, 'id' | 'at'>): Sent[] {
  const same = (x: Sent) => x.mode === s.mode && x.text === s.text && (x.title ?? '') === (s.title ?? '');
  return [{ ...s, id: Math.random().toString(36).slice(2, 10), at: Date.now() }, ...list.filter((x) => !same(x))].slice(0, MAX);
}

/** rough speaking time at the chosen rate (SAPI −10..10, ~2.6 words/s at 0) */
export function speakSeconds(text: string, rate: number) {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  if (!words) return 0;
  return Math.max(1, Math.round(words / (2.6 * Math.pow(1.08, rate))));
}

/** strip what a model tends to wrap a rewrite in: quotes, "Here's…:" lead-ins, markdown */
export function cleanRewrite(s: string) {
  return s
    .replace(/^\s*(here(’|')?s|sure)[^:\n]*:\s*/i, '')
    .replace(/\*\*|__|`/g, '')
    .trim()
    .replace(/^["“”'‘’]+|["“”'‘’]+$/g, '')
    .trim();
}
