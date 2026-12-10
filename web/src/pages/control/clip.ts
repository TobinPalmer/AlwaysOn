// Clipboard history: per-phone entries (things sent from this phone, AI results, pins) kept in
// localStorage, merged with the PC's own history (GET /clipboard/history, in memory on the agent,
// change-stamped by the `clipboard` topic). Deleting a PC row calls DELETE /clipboard/history/{id};
// the hidden-keys list only bridges the undo window (and agents that 404 the per-entry delete).

import type { ClipboardHistoryEntry } from '$lib/types/desktop';

/** A `GET /clipboard/history` entry incl. `source_app` (exe name of the app that copied it; docs/API.md). */
export type PcEntry = ClipboardHistoryEntry & { source_app?: string | null };

const APP_NAMES: Record<string, string> = {
  code: 'VS Code',
  'code - insiders': 'VS Code Insiders',
  chrome: 'Chrome',
  msedge: 'Edge',
  firefox: 'Firefox',
  brave: 'Brave',
  arc: 'Arc',
  safari: 'Safari',
  windowsterminal: 'Terminal',
  wt: 'Terminal',
  powershell: 'PowerShell',
  pwsh: 'PowerShell',
  cmd: 'Command Prompt',
  explorer: 'File Explorer',
  finder: 'Finder',
  outlook: 'Outlook',
  olk: 'Outlook',
  winword: 'Word',
  excel: 'Excel',
  powerpnt: 'PowerPoint',
  onenote: 'OneNote',
  'ms-teams': 'Teams',
  teams: 'Teams',
  slack: 'Slack',
  discord: 'Discord',
  notepad: 'Notepad',
  snippingtool: 'Snipping Tool',
  screenclippinghost: 'Snipping Tool',
  obsidian: 'Obsidian',
  notion: 'Notion',
  '1password': '1Password',
  spotify: 'Spotify',
  photos: 'Photos',
  'microsoft.photos': 'Photos',
};

/**
 * Friendly app name for a `source_app` exe ("Code.exe" → "VS Code", "chrome.exe" → "Chrome"), or
 * an app/window name ("Visual Studio Code" → "VS Code"). Null for unknown and for the agent itself
 * (clips set through the API, i.e. sent from a phone).
 */
export function appName(exe: string | null | undefined): string | null {
  if (!exe) return null;
  const base = exe.split(/[\\/]/).pop()!.replace(/\.(exe|app)$/i, '').trim();
  const k = base.toLowerCase();
  if (!k || k === 'ao-agent' || k === 'alwayson' || k === 'alwayson-agent') return null;
  if (k === 'visual studio code') return 'VS Code';
  return APP_NAMES[k] ?? (base[0] === base[0].toLowerCase() ? base[0].toUpperCase() + base.slice(1) : base);
}

export type Source = 'pc' | 'phone' | 'ai';
export type EntryKind = 'text' | 'image' | 'file';

export interface ClipEntry {
  id: string;
  /** text clips: the text; images/files: '' */
  text: string;
  source: Source;
  at: number;
  pinned?: boolean;
  /** default 'text' (entries saved before images/files existed have no kind) */
  kind?: EntryKind;
  /** small JPEG data URL (images sent from this phone) */
  thumb?: string;
  width?: number;
  height?: number;
  /** files sent to the PC */
  name?: string;
  size?: number;
  /** where the PC saved it */
  path?: string;
}

/** One row of the merged Recent list. */
export interface Row {
  key: string;
  kind: EntryKind;
  text: string;
  source: Source;
  at: number;
  pinned: boolean;
  thumb?: string;
  name?: string;
  size?: number;
  path?: string;
  /** id in the PC's history (restorable with POST /clipboard/history/{id}/copy) */
  pcId?: string;
  /** PC-history key used to hide it locally */
  pcKey?: string;
  /** friendly name of the PC app it was copied in ("Chrome"), from the history's `source_app` */
  app?: string;
  local?: ClipEntry;
  chars?: number;
  width?: number;
  height?: number;
}

const KEY = 'ao.clipboard.history';
const HIDDEN_KEY = 'ao.clipboard.hidden';
const LANG_KEY = 'ao.clipboard.lang';
const MAX = 40;

function read<T>(k: string, fallback: T): T {
  try {
    const v = JSON.parse(localStorage.getItem(k) ?? 'null');
    return v ?? fallback;
  } catch {
    return fallback;
  }
}
function write(k: string, v: unknown) {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* quota / private mode */
  }
}

export function loadHistory(): ClipEntry[] {
  const v = read<ClipEntry[]>(KEY, []);
  return Array.isArray(v) ? v.filter((e) => typeof e?.text === 'string' && e.id) : [];
}
export function saveHistory(list: ClipEntry[]) {
  // pinned entries never fall off the end
  const pinned = list.filter((e) => e.pinned);
  const rest = list.filter((e) => !e.pinned).slice(0, Math.max(0, MAX - pinned.length));
  write(KEY, [...pinned, ...rest]);
}

export const loadHidden = (): string[] => {
  const v = read<string[]>(HIDDEN_KEY, []);
  return Array.isArray(v) ? v : [];
};
export const saveHidden = (v: string[]) => write(HIDDEN_KEY, v.slice(-200));

/** Last-used translation language (the default next time). */
export const loadLang = () => {
  try {
    return localStorage.getItem(LANG_KEY) || 'Spanish';
  } catch {
    return 'Spanish';
  }
};
export const saveLang = (l: string) => {
  try {
    localStorage.setItem(LANG_KEY, l);
  } catch {
    /* private mode */
  }
};

const norm = (t: string) => t.trim().replace(/\s+/g, ' ');
const uid = () => Math.random().toString(36).slice(2, 10);

/** Adds an image or file entry (sent from this phone) at the top. */
export function rememberItem(list: ClipEntry[], e: Omit<ClipEntry, 'id' | 'at' | 'text'>): ClipEntry[] {
  return [{ ...e, id: uid(), text: '', at: Date.now() }, ...list];
}

/** Adds (or bumps) an entry; identical text moves to the top instead of duplicating. */
export function remember(list: ClipEntry[], text: string, source: Source): ClipEntry[] {
  const t = norm(text);
  if (!t) return list;
  const old = list.find((e) => norm(e.text) === t);
  const rest = list.filter((e) => e !== old);
  const entry: ClipEntry = { id: old?.id ?? uid(), text, source: old?.source === 'ai' ? 'ai' : source, at: Date.now(), pinned: old?.pinned };
  return [entry, ...rest];
}

export const pcKeyOf = (e: PcEntry) => `${e.kind}:${e.ts}:${e.kind === 'text' ? norm(e.text ?? '').slice(0, 64) : `${e.width}x${e.height}`}`;

/** Merge local entries with the PC's history: one row per distinct text, pinned first, newest first. */
export function merge(local: ClipEntry[], pc: PcEntry[], hidden: Set<string>): Row[] {
  const rows: Row[] = [];
  const byText = new Map<string, Row>();
  for (const e of local) {
    const kind = e.kind ?? 'text';
    if (kind !== 'text') {
      rows.push({ key: `l:${e.id}`, kind, text: '', source: e.source, at: e.at, pinned: !!e.pinned, local: e, thumb: e.thumb, width: e.width, height: e.height, name: e.name, size: e.size, path: e.path });
      continue;
    }
    const r: Row = { key: `l:${e.id}`, kind: 'text', text: e.text, source: e.source, at: e.at, pinned: !!e.pinned, local: e, chars: e.text.length };
    rows.push(r);
    byText.set(norm(e.text), r);
  }
  for (const e of pc) {
    const pcKey = pcKeyOf(e);
    if (hidden.has(pcKey)) continue;
    const app = appName(e.source_app) ?? undefined;
    if (e.kind === 'text') {
      const t = e.text ?? '';
      const same = byText.get(norm(t));
      if (same) {
        same.pcId = String(e.id);
        same.pcKey = pcKey;
        same.at = Math.max(same.at, e.ts);
        if (same.source === 'pc') same.app ??= app;
        continue;
      }
      const r: Row = { key: `p:${pcKey}`, kind: 'text', text: t, source: 'pc', at: e.ts, pinned: false, pcId: String(e.id), pcKey, chars: e.chars ?? t.length, app };
      rows.push(r);
      byText.set(norm(t), r);
    } else {
      rows.push({ key: `p:${pcKey}`, kind: 'image', text: '', source: 'pc', at: e.ts, pinned: false, pcId: String(e.id), pcKey, width: e.width, height: e.height, app });
    }
  }
  return rows.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at - a.at);
}

export function firstLine(text: string, max = 80): string {
  const line = text.trim().split(/\r?\n/).find((l) => l.trim()) ?? '';
  const s = line.trim().replace(/\s+/g, ' ');
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

export function stats(text: string, total?: number): string {
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const lines = text.split(/\r?\n/).length;
  const chars = total ?? text.length;
  const parts = [`${words.toLocaleString()} word${words === 1 ? '' : 's'}`, `${chars.toLocaleString()} characters`];
  if (lines > 1) parts.push(`${lines} lines`);
  return parts.join(' · ');
}

// ------------------------------------------------------------------ translation languages

/** the short list every phone gets (after its own languages and recent picks) */
export const COMMON_LANGS = ['English', 'Spanish', 'French', 'German', 'Italian', 'Portuguese', 'Dutch', 'Swedish', 'Polish', 'Turkish', 'Russian', 'Ukrainian', 'Arabic', 'Hebrew', 'Hindi', 'Japanese', 'Chinese', 'Korean', 'Vietnamese', 'Indonesian'];
const RECENT_LANGS_KEY = 'ao.clipboard.langs';

/** Languages this phone is set to (navigator.languages), as English names ("en-GB" → "English"). */
export function deviceLangs(): string[] {
  const tags = typeof navigator !== 'undefined' ? (navigator.languages?.length ? navigator.languages : [navigator.language]) : [];
  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames(['en'], { type: 'language' });
  } catch {
    /* old engine */
  }
  const out: string[] = [];
  for (const t of tags) {
    const base = (t || '').split('-')[0];
    if (!base) continue;
    const n = names?.of(base) ?? COMMON_LANGS.find((l) => l.slice(0, 2).toLowerCase() === base);
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

/** Most recent translation targets first (at most 4). */
export function loadRecentLangs(): string[] {
  const v = read<string[]>(RECENT_LANGS_KEY, []);
  return Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x).slice(0, 4) : [];
}
/** Moves `l` to the front of the recent languages and saves it as the default target. */
export function useLang(l: string): string[] {
  const next = [l, ...loadRecentLangs().filter((x) => x !== l)].slice(0, 4);
  write(RECENT_LANGS_KEY, next);
  saveLang(l);
  return next;
}

/** Chips for the result card: the current language, recents, the phone's own, then common ones. */
export function quickLangs(current: string, max = 7): string[] {
  const all = [current, ...loadRecentLangs(), ...deviceLangs(), ...COMMON_LANGS];
  return [...new Set(all)].slice(0, max);
}

/** "2.4 MB" */
export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

/** A small JPEG thumbnail (longest side `max` px) of an image data URL / object URL, for history rows. */
export function thumbnail(src: string, max = 160): Promise<string> {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * s));
      c.height = Math.max(1, Math.round(img.naturalHeight * s));
      const g = c.getContext('2d');
      if (!g) return res('');
      g.drawImage(img, 0, 0, c.width, c.height);
      res(c.toDataURL('image/jpeg', 0.72));
    };
    img.onerror = () => res('');
    img.src = src;
  });
}

/** Read a File / Blob as a data URL. */
export const dataUrl = (b: Blob) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(r.error);
    r.readAsDataURL(b);
  });
