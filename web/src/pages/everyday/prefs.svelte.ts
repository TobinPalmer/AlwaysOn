// Persisted view preferences for the Files page.
import type { SortKey } from './files';

interface FilesPrefs {
  sort: SortKey;
  desc: boolean;
  view: 'list' | 'grid';
  hidden: boolean;
}

const KEY = 'ao.everyday.files';
const DEFAULTS: FilesPrefs = { sort: 'name', desc: false, view: 'list', hidden: false };

function load(): FilesPrefs {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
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
