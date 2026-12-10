// Persisted view preferences for the Files page.
import type { SortKey } from './files';

export interface FileFav {
  path: string;
  name: string;
  dir: boolean;
}

interface FilesPrefs {
  /** folder sort */
  sort: SortKey;
  desc: boolean;
  /** Recents keep their own sort (newest first by default) */
  rsort: SortKey;
  rdesc: boolean;
  view: 'list' | 'grid';
  hidden: boolean;
  /** search scope used last in a folder */
  scope: 'folder' | 'pc';
  /** swiped-in favourites, shown at the top of the Files root */
  favs: FileFav[];
}

const KEY = 'ao.everyday.files';
const DEFAULTS: FilesPrefs = { sort: 'name', desc: false, rsort: 'date', rdesc: true, view: 'list', hidden: false, scope: 'folder', favs: [] };

function load(): FilesPrefs {
  try {
    const v = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } as FilesPrefs;
    if (!Array.isArray(v.favs)) v.favs = [];
    return v;
  } catch {
    return { ...DEFAULTS };
  }
}

export const filePrefs = $state<FilesPrefs>(load());

export function saveFilePrefs() {
  try {
    localStorage.setItem(KEY, JSON.stringify(filePrefs));
  } catch {
    /* private mode */
  }
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
export const isFav = (path: string) => filePrefs.favs.some((f) => same(f.path, path));

/** Toggle a favourite; returns the new state. */
export function toggleFav(e: { path: string; name: string; kind: string }): boolean {
  const on = !isFav(e.path);
  filePrefs.favs = on ? [...filePrefs.favs, { path: e.path, name: e.name, dir: e.kind === 'dir' }].slice(-12) : filePrefs.favs.filter((f) => !same(f.path, e.path));
  saveFilePrefs();
  return on;
}

/** Keep favourites pointing at the right place after a rename / move. */
export function moveFav(from: string, to: string, name: string) {
  if (!isFav(from)) return;
  filePrefs.favs = filePrefs.favs.map((f) => (same(f.path, from) ? { ...f, path: to, name } : f));
  saveFilePrefs();
}
