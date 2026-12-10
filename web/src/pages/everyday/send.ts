// Send to PC: modes, link parsing, recents.
import type { IconName } from '$lib/ui/icons';
import type { GlyphName } from './Glyph.svelte';

/** modes that make a history entry (attention is a one-off alert, not a message) */
export type SendMode = 'notify' | 'speak' | 'link' | 'clip' | 'drop';
export type Mode = SendMode | 'attention';

export interface ModeMeta {
  id: Mode;
  label: string;
  /** any of these caps enables the mode (null = always) */
  cap: string[] | null;
  tone: string;
  icon?: IconName;
  glyph?: GlyphName;
  verb: string;
  noun: string;
  missing: string;
}

export const MODES: ModeMeta[] = [
  { id: 'notify', label: 'Notify', cap: ['notify'], tone: 'var(--bad)', icon: 'bell', verb: 'Show Notification', noun: 'Notification', missing: 'Notifications aren’t available on this PC.' },
  { id: 'speak', label: 'Speak', cap: ['tts'], tone: 'var(--accent)', glyph: 'speaker-wave', verb: 'Speak on PC', noun: 'Spoken', missing: 'Text-to-speech needs Windows or macOS.' },
  { id: 'link', label: 'Link', cap: null, tone: 'var(--cool)', icon: 'link', verb: 'Open on PC', noun: 'Link', missing: '' },
  { id: 'clip', label: 'Clipboard', cap: ['clipboard'], tone: 'var(--warn)', icon: 'clipboard', verb: 'Copy to PC', noun: 'Clipboard', missing: 'This PC has no desktop session to copy into.' },
  { id: 'drop', label: 'Drop', cap: ['files'], tone: 'var(--good)', icon: 'image', verb: 'Send to Desktop', noun: 'Drop', missing: 'File access is turned off on this PC.' },
  { id: 'attention', label: 'Attention', cap: ['audio', 'tts'], tone: 'color-mix(in oklch, var(--warn), var(--bad) 55%)', glyph: 'bell-ring', verb: 'Get Attention', noun: 'Attention', missing: 'Getting attention needs sound or speech on this PC.' },
];
export const modeMeta = (m: Mode) => MODES.find((x) => x.id === m) ?? MODES[0];
export const isMode = (m: unknown): m is Mode => MODES.some((x) => x.id === m);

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
  spotify: ['Opens in Spotify', null, 'spotify'],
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

/** Brand mark for well-known sites; the globe for everything else. */
function siteGlyph(host: string): GlyphName {
  const h = host.toLowerCase();
  if (/(^|\.)(youtube\.com|youtu\.be)$/.test(h)) return 'youtube';
  if (h === 'mail.google.com' || h === 'gmail.com') return 'gmail';
  if (/(^|\.)spotify\.com$/.test(h)) return 'spotify';
  return 'globe';
}

function web(s: string): LinkInfo {
  try {
    const u = new URL(s);
    const host = u.hostname.replace(/^www\./, '');
    const path = decodeURIComponent(u.pathname + u.search).replace(/\/$/, '');
    return { url: u.href, ok: !!host, title: host + (path.length > 1 ? path : ''), detail: 'Opens in your default browser', glyph: siteGlyph(host) };
  } catch {
    return { url: s, ok: false, title: 'That link doesn’t look right', detail: 'Check for typos or missing parts.', icon: 'warning' };
  }
}

// ---------------------------------------------------------------------------------------- recents

export interface Reply {
  text: string;
  at: number;
  /** who answered on the PC (Windows user name), when known */
  by?: string;
}

/** One sent item. Server-side (`/notify/history`) when the agent has it, else this phone only. */
export interface Sent {
  id: string;
  mode: SendMode;
  title?: string;
  text: string;
  rate?: number;
  voice?: string;
  /** quick-reply buttons offered on the Windows toast */
  actions?: string[];
  /** the toast also offers a text box so they can type an answer */
  reply_input?: boolean;
  reply?: Reply | null;
  /** notify receipts from the PC (`notify.status`): shown on screen, then opened/dismissed */
  status?: Receipt;
  status_at?: number;
  /** which phone sent it ("iPhone", "Pixel 9") — shown when it isn't this one */
  device?: string;
  /** drop: where the files went */
  dest?: 'desktop' | 'clipboard';
  size?: number;
  at: number;
}

export type Receipt = 'delivered' | 'seen' | 'dismissed';
export const isReceipt = (v: unknown): v is Receipt => v === 'delivered' || v === 'seen' || v === 'dismissed';

export const MAX_SENDS = 30;

/** same message (re-sending moves it to the top instead of duplicating it) */
export const sameSend = (a: Pick<Sent, 'mode' | 'text' | 'title'>, b: Pick<Sent, 'mode' | 'text' | 'title'>) =>
  a.mode === b.mode && a.text === b.text && (a.title ?? '') === (b.title ?? '');

export function withSend(list: Sent[], s: Sent): Sent[] {
  return [s, ...list.filter((x) => x.id !== s.id && !(sameSend(x, s) && !x.reply))].slice(0, MAX_SENDS);
}

export const newId = () => Math.random().toString(36).slice(2, 10);

/** text for a recents row */
export function recentLine(s: Sent): string {
  if (s.mode === 'notify') return [s.title, s.text].filter(Boolean).join(' — ');
  if (s.mode === 'link') return parseLink(s.text)?.title ?? s.text;
  return s.text;
}

/** What happened to it: "Seen", "Delivered", "Waiting for a reply", "Spoken", "Opened", "Copied". */
export function statusLine(s: Sent): string {
  if (s.reply) return '';
  if (s.mode === 'notify') {
    if (s.status === 'seen') return 'Seen';
    if (s.status === 'dismissed') return 'Dismissed';
    if (s.actions?.length || s.reply_input) return s.status === 'delivered' ? 'Delivered · waiting for a reply' : 'Waiting for a reply';
    return s.status === 'delivered' ? 'Delivered' : 'Sent';
  }
  if (s.mode === 'speak') return 'Spoken';
  if (s.mode === 'link') return 'Opened';
  if (s.mode === 'clip') return 'Copied';
  return s.dest === 'clipboard' ? 'On the clipboard' : 'On the desktop';
}

// ---------------------------------------------------------------------------------------- replies

/** Default quick replies offered on the toast (Windows shows up to 5 buttons; we cap at 3). */
export const REPLY_PRESETS = ['On my way', 'Give me 5', 'Can’t right now', 'OK'];
export const MAX_REPLIES = 3;

// ---------------------------------------------------------------------------------------- files

export function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

/** "IMG_4821.jpg", "IMG_4821.jpg and 2 more" */
export function filesLine(names: string[]) {
  if (!names.length) return '';
  return names.length === 1 ? names[0] : `${names[0]} and ${names.length - 1} more`;
}

// ---------------------------------------------------------------------------------------- AI drafts

/** First line of a notify draft is the title when the model returns two lines. */
export function splitDraft(s: string, wantTitle: boolean): { title: string; body: string } {
  const clean = cleanRewrite(s);
  if (!wantTitle) return { title: '', body: clean };
  const lines = clean.split(/\n+/).map((l) => l.replace(/^(title|message|body)\s*:\s*/i, '').trim()).filter(Boolean);
  if (lines.length < 2) return { title: '', body: lines[0] ?? '' };
  return { title: lines[0].replace(/[.:]$/, ''), body: lines.slice(1).join(' ') };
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
