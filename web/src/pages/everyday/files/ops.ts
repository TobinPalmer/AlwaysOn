// File operations shared by the Files page and its sheets: Recycle Bin with Undo, move/copy,
// download / share / save-to-photos, share links, open on PC.
import type { DeleteResult, FileEntry } from '$lib/types/system';
import { api, authedUrl } from '$lib/core/api';
import { haptic } from '$lib/core/haptics';
import { toast } from '$lib/core/toast.svelte.js';
import { bytes } from '$lib/core/format';
import { baseName, photoLike } from '../files';

/** Largest file we pull into memory for the share sheet; bigger ones stream as a plain download. */
export const BLOB_MAX = 64 * 1024 * 1024;

const label = (list: FileEntry[]) => (list.length === 1 ? `“${list[0].name}”` : `${list.length} items`);
const total = (list: FileEntry[]) => list.reduce((n, e) => n + (e.kind === 'dir' ? 0 : (e.size ?? 0)), 0);

export interface RestoreResult {
  ok: boolean;
  restored: number;
  entries: FileEntry[];
}

/**
 * Move items to the Recycle Bin right away and offer Undo (iOS Files style). One pattern for
 * every delete entry point: swipe, context menu, Quick Look, multi-select and AI cleanup.
 * `onchange` runs after the delete and again after a successful Undo, so callers can reload.
 */
export async function trash(list: FileEntry[], onchange?: (restored: boolean) => void, opts: { what?: string } = {}): Promise<boolean> {
  if (!list.length) return false;
  const paths = list.map((e) => e.path);
  try {
    const r = await api.post<DeleteResult>('/files/delete', { paths });
    haptic('success');
    onchange?.(false);
    const size = total(list);
    const what = opts.what ?? label(list);
    if (r.permanent) {
      toast.success(`Deleted ${what}`, { icon: 'trash' });
      return true;
    }
    toast.undo(`Moved ${what} to the Recycle Bin`, () => void restore(paths, list.length, onchange), {
      icon: 'trash',
      detail: size > 0 && list.length > 1 ? `${bytes(size)} freed` : undefined,
    });
    return true;
  } catch (x) {
    haptic('error');
    toast.error(x);
    return false;
  }
}

async function restore(paths: string[], n: number, onchange?: (restored: boolean) => void) {
  try {
    const r = await api.post<RestoreResult>('/files/restore', { paths });
    haptic('success');
    toast.success(r.restored === 1 && n === 1 ? `Restored “${r.entries[0]?.name ?? 'item'}”` : `Restored ${r.restored} items`, { icon: 'history' });
    onchange?.(true);
  } catch (x) {
    haptic('error');
    toast.error(x, { detail: 'You can still restore it from the Recycle Bin on your PC.' });
  }
}

/** Move or copy into `dest`. Move offers Undo (moves everything back to where it came from). */
export async function transfer(op: 'move' | 'copy', list: FileEntry[], dest: string, onchange?: () => void): Promise<FileEntry[] | null> {
  try {
    const r = await api.post<{ ok: boolean; moved?: FileEntry[]; copied?: FileEntry[] }>(`/files/${op}`, { paths: list.map((e) => e.path), dest });
    const out = (op === 'move' ? r.moved : r.copied) ?? [];
    haptic('success');
    onchange?.();
    const where = baseName(dest);
    if (op === 'copy') {
      toast.success(`Copied ${label(list)} to ${where}`, { icon: 'copy' });
    } else {
      // group by original parent so Undo can put each one back
      const back = new Map<string, string[]>();
      list.forEach((e, i) => {
        const from = e.path.slice(0, Math.max(e.path.lastIndexOf('\\'), e.path.lastIndexOf('/'))) || e.path;
        const now = out[i]?.path;
        if (now && now !== e.path) back.set(from, [...(back.get(from) ?? []), now]);
      });
      toast.undo(`Moved ${label(list)} to ${where}`, async () => {
        try {
          for (const [from, paths] of back) await api.post('/files/move', { paths, dest: /^[A-Za-z]:$/.test(from) ? from + '\\' : from });
          haptic('success');
          toast.success('Moved back', { icon: 'history' });
          onchange?.();
        } catch (x) {
          toast.error(x);
        }
      }, { icon: 'folder' });
    }
    return out;
  } catch (x) {
    haptic('error');
    toast.error(x);
    return null;
  }
}

export async function fetchBlob(e: FileEntry, signal?: AbortSignal): Promise<Blob> {
  const r = await api.get<Response>('/files/download', { query: { path: e.path }, raw: true, timeoutMs: 120_000, signal });
  return r.blob();
}

export function saveHref(href: string, name: string) {
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Plain download into the phone's Downloads / Files app. */
export async function download(e: FileEntry): Promise<void> {
  if ((e.size ?? 0) > BLOB_MAX) {
    saveHref(authedUrl('/files/download', { path: e.path }), e.name);
    toast.show(`Downloading ${e.name}…`, { icon: 'download' });
    return;
  }
  try {
    const u = URL.createObjectURL(await fetchBlob(e));
    saveHref(u, e.name);
    setTimeout(() => URL.revokeObjectURL(u), 60_000);
    haptic('success');
  } catch (x) {
    toast.error(x);
  }
}

const canShareFiles = (files: File[]) => typeof navigator !== 'undefined' && !!navigator.canShare?.({ files });

/**
 * System share sheet with the actual files (so iOS offers "Save Image / Save Video" → Photos,
 * AirDrop, Messages…). Falls back to a download when the browser can't share files.
 */
export async function shareFiles(list: FileEntry[]): Promise<void> {
  const files = list.filter((e) => e.kind !== 'dir');
  if (!files.length) return;
  if (total(files) > BLOB_MAX * 2) {
    toast.warning('That’s too big to share from the phone', { detail: 'Try Share Link instead — it sends a download link.' });
    return;
  }
  try {
    const blobs = await Promise.all(files.map((e) => fetchBlob(e)));
    const fs = blobs.map((b, i) => new File([b], files[i].name, { type: files[i].mime ?? b.type }));
    if (canShareFiles(fs)) {
      await navigator.share({ files: fs, title: fs.length === 1 ? fs[0].name : `${fs.length} files` });
      haptic('success');
    } else {
      fs.forEach((f) => {
        const u = URL.createObjectURL(f);
        saveHref(u, f.name);
        setTimeout(() => URL.revokeObjectURL(u), 60_000);
      });
      toast.show(fs.length === 1 ? 'Sharing isn’t available here, so it was downloaded' : `Downloaded ${fs.length} files`, { icon: 'download' });
    }
  } catch (x) {
    if ((x as DOMException)?.name !== 'AbortError') toast.error(x);
  }
}

/** "Save to Photos" for images/videos, "Save to Phone" for everything else. */
export const saveLabel = (e: FileEntry) => (photoLike(e) ? 'Save to Photos' : 'Save to Phone');
export async function saveToPhone(e: FileEntry): Promise<void> {
  if (photoLike(e) && (e.size ?? 0) <= BLOB_MAX) return shareFiles([e]);
  return download(e);
}

export interface ShareLink {
  url: string;
  expires_ms: number;
  path: string;
}
export const shareLink = (path: string, ttl_s: number) => api.post<ShareLink>('/files/share', { path, ttl_s });

/** One link for several items: the PC zips them on the fly (backend gap: POST /files/share-zip). */
export interface ZipShareLink {
  url: string;
  expires_ms: number;
  /** suggested download name, e.g. "Downloads (5 items).zip" */
  name: string;
  /** uncompressed total, when the agent knows it */
  size: number | null;
  count: number;
}
export const shareZipLink = (paths: string[], ttl_s: number) => api.post<ZipShareLink>('/files/share-zip', { paths, ttl_s });

export async function openOnPc(e: FileEntry) {
  try {
    await api.post('/files/open', { path: e.path });
    haptic('success');
    toast.show(`Opened ${e.name} on your PC`, { icon: 'screen' });
  } catch (x) {
    toast.error(x);
  }
}

export function copyText(text: string, ok = 'Copied') {
  navigator.clipboard?.writeText(text).then(
    () => (haptic('success'), toast.success(ok, { icon: 'copy' })),
    () => toast.warning('Couldn’t copy'),
  );
}
