// Clipboard history: per-phone entries (things sent from this phone, AI results, pins) kept in
// localStorage, merged with the PC's own history (GET /clipboard/history, in memory on the agent).
// Pins and "deleted" PC rows are local (the agent has no per-entry DELETE).

import type { ClipboardHistoryEntry } from '$lib/types/desktop';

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

export const pcKeyOf = (e: ClipboardHistoryEntry) => `${e.kind}:${e.ts}:${e.kind === 'text' ? norm(e.text ?? '').slice(0, 64) : `${e.width}x${e.height}`}`;

/** Merge local entries with the PC's history: one row per distinct text, pinned first, newest first. */
export function merge(local: ClipEntry[], pc: ClipboardHistoryEntry[], hidden: Set<string>): Row[] {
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
    if (e.kind === 'text') {
      const t = e.text ?? '';
      const same = byText.get(norm(t));
      if (same) {
        same.pcId = String(e.id);
        same.pcKey = pcKey;
        same.at = Math.max(same.at, e.ts);
        continue;
      }
      const r: Row = { key: `p:${pcKey}`, kind: 'text', text: t, source: 'pc', at: e.ts, pinned: false, pcId: String(e.id), pcKey, chars: e.chars ?? t.length };
      rows.push(r);
      byText.set(norm(t), r);
    } else {
      rows.push({ key: `p:${pcKey}`, kind: 'image', text: '', source: 'pc', at: e.ts, pinned: false, pcId: String(e.id), pcKey, width: e.width, height: e.height });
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

export const LANGS = ['English', 'Spanish', 'French', 'German', 'Italian', 'Portuguese', 'Japanese', 'Chinese', 'Korean'];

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
