// Helpers for the Files page: file kinds, sorting, paths and breadcrumbs.
import type { FileEntry, FileRoots } from '$lib/types/system';

export type FileKind =
  | 'folder' | 'image' | 'video' | 'audio' | 'pdf' | 'archive' | 'app' | 'disk'
  | 'text' | 'code' | 'doc' | 'sheet' | 'slide' | 'link' | 'other';

const EXT: Record<string, FileKind> = {};
const add = (k: FileKind, list: string) => list.split(' ').forEach((e) => (EXT[e] = k));
add('image', 'jpg jpeg png gif webp heic heif bmp tif tiff svg avif raw cr2 nef arw dng ico');
add('video', 'mp4 mov mkv avi webm m4v wmv flv 3gp');
add('audio', 'mp3 flac m4a wav aac ogg opus wma aiff alac');
add('pdf', 'pdf');
add('archive', 'zip 7z rar tar gz tgz bz2 xz zst cab');
add('app', 'exe msi msix appx bat cmd ps1 com scr appimage deb rpm apk dmg');
add('disk', 'iso img vhd vhdx vmdk');
add('text', 'txt md markdown log rtf ini cfg conf env csv tsv nfo');
add('code', 'rs ts tsx js jsx mjs cjs json toml yaml yml xml html css scss svelte vue py rb go java kt c h cpp hpp cs swift sh bash zsh fish lua sql gitconfig gitignore wslconfig bashrc profile');
add('doc', 'doc docx odt pages');
add('sheet', 'xls xlsx ods numbers');
add('slide', 'ppt pptx odp key');
add('link', 'lnk url webloc');

export function kindOf(e: Pick<FileEntry, 'kind' | 'ext' | 'mime' | 'name'>): FileKind {
  if (e.kind === 'dir') return 'folder';
  const ext = e.ext ?? (e.name.startsWith('.') ? e.name.slice(1).toLowerCase() : null);
  if (ext && EXT[ext]) return EXT[ext];
  const m = e.mime ?? '';
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  if (m.startsWith('text/')) return 'text';
  return 'other';
}

export const KIND_LABEL: Record<FileKind, string> = {
  folder: 'Folder', image: 'Image', video: 'Video', audio: 'Audio', pdf: 'PDF document', archive: 'Archive', app: 'Program',
  disk: 'Disk image', text: 'Text document', code: 'Source file', doc: 'Word document', sheet: 'Spreadsheet', slide: 'Presentation',
  link: 'Shortcut', other: 'File',
};

const extOf = (e: Pick<FileEntry, 'ext'>) => (e.ext ?? '').toLowerCase();
/** Formats the PC's image decoder can't read (HEIC/RAW): `/files/thumb` fails for these. */
const NO_DECODE = new Set(['heic', 'heif', 'raw', 'cr2', 'cr3', 'nef', 'arw', 'dng', 'orf', 'rw2', 'ico']);

/** Images `/files/thumb` can thumbnail (no HEIC/RAW decode on the PC). */
export const thumbable = (e: FileEntry) => e.kind !== 'dir' && kindOf(e) === 'image' && !NO_DECODE.has(extOf(e));

/** HEIC/RAW photos: only previewable through the server transcode (`/files/preview`). */
export const transcoded = (e: FileEntry) => e.kind !== 'dir' && kindOf(e) === 'image' && NO_DECODE.has(extOf(e)) && extOf(e) !== 'ico';

/** Files with a server-rendered poster (`/files/preview`): HEIC → JPEG, PDF first page, video frame. */
export const posterable = (e: FileEntry) => {
  if (e.kind === 'dir') return false;
  const k = kindOf(e);
  return transcoded(e) || k === 'pdf' || k === 'video';
};

export type PreviewKind = 'image' | 'heic' | 'pdf' | 'video' | 'audio' | 'text' | null;
/** What Quick Look can show for a file. */
export function previewKind(e: FileEntry): PreviewKind {
  if (e.kind === 'dir') return null;
  const k = kindOf(e);
  if (thumbable(e)) return 'image';
  if (transcoded(e)) return 'heic';
  if (k === 'pdf') return 'pdf';
  if (k === 'video') return 'video';
  if (k === 'audio') return 'audio';
  if (textual(e)) return 'text';
  return null;
}

/** Photos and videos go to the Photos library via the share sheet ("Save Image / Save Video"). */
export const photoLike = (e: FileEntry) => {
  const k = kindOf(e);
  return e.kind !== 'dir' && (k === 'image' || k === 'video');
};

/** Installers / disk images / setup archives that are safe to clear out of Downloads once old. */
export function installerLike(e: FileEntry): boolean {
  if (e.kind === 'dir') return false;
  const k = kindOf(e);
  if (k === 'app' && !['bat', 'cmd', 'ps1', 'lnk'].includes(extOf(e))) return true;
  if (k === 'disk') return true;
  return k === 'archive' && /setup|install|installer|windows|win(64|x64)|x64|amd64|portable|driver|resolve|sdk/i.test(e.name);
}

export const CLEANUP_DAYS = 30;
/** Old installers in a folder listing, largest first (what the AI cleanup proposes). */
export function cleanupCandidates(list: FileEntry[], now = Date.now()): FileEntry[] {
  const cutoff = now - CLEANUP_DAYS * 86400e3;
  return list.filter((e) => installerLike(e) && (e.modified_ms ?? now) < cutoff).sort((a, b) => (b.size ?? 0) - (a.size ?? 0));
}

/** "3 days", "5 weeks", "4 months" since `ms`. */
export function age(ms: number | null, now = Date.now()): string {
  if (!ms) return '';
  const d = Math.max(0, Math.floor((now - ms) / 86400e3));
  if (d < 1) return 'today';
  if (d < 14) return `${d} ${d === 1 ? 'day' : 'days'}`;
  if (d < 60) return `${Math.round(d / 7)} weeks`;
  if (d < 365) return `${Math.round(d / 30)} months`;
  const y = Math.round(d / 365);
  return `${y} ${y === 1 ? 'year' : 'years'}`;
}

/** Text-like files we can preview / summarize (first 64 KB). */
export const textual = (e: FileEntry) => {
  const k = kindOf(e);
  return (k === 'text' || k === 'code') && (e.size ?? 0) < 8 * 1024 * 1024;
};

export type SortKey = 'name' | 'date' | 'size' | 'kind';
const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function sortEntries(list: FileEntry[], key: SortKey, desc: boolean, foldersFirst = true): FileEntry[] {
  const dir = desc ? -1 : 1;
  return [...list].sort((a, b) => {
    if (foldersFirst && (a.kind === 'dir') !== (b.kind === 'dir')) return a.kind === 'dir' ? -1 : 1;
    let c = 0;
    if (key === 'date') c = (a.modified_ms ?? 0) - (b.modified_ms ?? 0);
    else if (key === 'size') c = (a.size ?? -1) - (b.size ?? -1);
    else if (key === 'kind') c = coll.compare(kindOf(a), kindOf(b)) || coll.compare(a.ext ?? '', b.ext ?? '');
    return c * dir || coll.compare(a.name, b.name);
  });
}

export const SORT_LABEL: Record<SortKey, string> = { name: 'Name', date: 'Date Modified', size: 'Size', kind: 'Kind' };
/** Natural default direction per key (newest/largest first). */
export const SORT_DESC_DEFAULT: Record<SortKey, boolean> = { name: false, date: true, size: true, kind: false };

export const sepOf = (p: string) => (p.includes('\\') ? '\\' : '/');

export function baseName(p: string): string {
  const s = p.replace(/[\\/]+$/, '');
  if (/^[A-Za-z]:$/.test(s)) return s.toUpperCase();
  const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
  return i >= 0 ? s.slice(i + 1) || s : s;
}

export function joinPath(dir: string, name: string): string {
  const sep = sepOf(dir);
  return dir.endsWith(sep) ? dir + name : dir + sep + name;
}

export function parentPath(p: string): string | null {
  const s = p.replace(/[\\/]+$/, '');
  if (/^[A-Za-z]:$/.test(s) || s === '' || s === '/') return null;
  const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
  if (i < 0) return null;
  const par = s.slice(0, i);
  if (/^[A-Za-z]:$/.test(par)) return par + '\\';
  if (par === '' ) return '/';
  if (/^\\\\[^\\]+$/.test(par)) return null; // \\server
  return par;
}

const same = (a: string, b: string) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase();

export interface Crumb {
  name: string;
  path: string;
}

/** Breadcrumbs from the nearest known root (drive / home folder / WSL) down to `path`. */
export function crumbs(path: string, roots: FileRoots | null): Crumb[] {
  const anchors: Crumb[] = [];
  if (roots) {
    for (const r of [...roots.quick, ...roots.other, ...roots.drives]) if (r.path) anchors.push({ name: r.name, path: r.path });
  }
  // longest anchor that is a prefix of path wins (so Downloads beats C:\)
  let best: Crumb | null = null;
  for (const a of anchors) {
    const ap = a.path.replace(/[\\/]+$/, '');
    if (same(path, ap) || path.toLowerCase().startsWith(ap.toLowerCase() + sepOf(ap))) {
      if (!best || ap.length > best.path.replace(/[\\/]+$/, '').length) best = a;
    }
  }
  const out: Crumb[] = [];
  let cur: string | null = path;
  while (cur) {
    if (best && same(cur, best.path)) {
      out.unshift({ name: best.name, path: best.path });
      break;
    }
    out.unshift({ name: baseName(cur), path: cur });
    cur = parentPath(cur);
  }
  return out;
}

/** "Today 9:41 AM", "Yesterday", "Mon", "Dec 2", "Dec 2, 2024" */
export function when(ms: number | null, now = Date.now()): string {
  if (!ms) return '';
  const d = new Date(ms);
  const t = new Date(now);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(t) - day(d)) / 86400e3);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (diff === 0) return `Today ${time}`;
  if (diff === 1) return `Yesterday ${time}`;
  if (diff > 1 && diff < 7) return d.toLocaleDateString([], { weekday: 'long' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(d.getFullYear() !== t.getFullYear() ? { year: 'numeric' } : {}) });
}

/** Windows forbids these in names. */
export const badName = (n: string) => !n.trim() || /[\\/:*?"<>|]/.test(n) || /^\.+$/.test(n.trim());
