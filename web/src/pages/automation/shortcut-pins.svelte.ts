// Pinned shortcuts (this device only): the ones you want one tap away outside the Shortcuts page.
//
//   pins.ids / pins.has(id) / pins.toggle(id)   reactive, saved to localStorage, kept in sync across tabs
//   pinnedShortcuts(list)                       the pinned ones from a list, in pin order
//   pinnedManifestShortcuts(list)               PWA manifest `shortcuts` entries (long-press the app icon → run)
//   syncManifestShortcuts(list)                 swaps <link rel="manifest"> for a copy that includes them
//
// <ShortcutPinned /> renders them as a compact row for Home, Control and the Assistant.

import type { Shortcut } from '$lib/types/extras';

const KEY = 'ao.shortcuts.pinned';

function read(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

class Pins {
  ids = $state<string[]>(typeof localStorage === 'undefined' ? [] : read());

  constructor() {
    if (typeof window !== 'undefined')
      window.addEventListener('storage', (e) => {
        if (e.key === KEY) this.ids = read();
      });
  }
  has(id: string) {
    return this.ids.includes(id);
  }
  /** Returns whether it's pinned now. */
  toggle(id: string, on = !this.has(id)) {
    this.ids = on ? (this.has(id) ? this.ids : [...this.ids, id]) : this.ids.filter((x) => x !== id);
    localStorage.setItem(KEY, JSON.stringify(this.ids));
    return on;
  }
  /** Drop pins whose shortcut was deleted (call with the full list). */
  prune(list: Pick<Shortcut, 'id'>[]) {
    const live = new Set(list.map((s) => s.id));
    if (this.ids.some((id) => !live.has(id))) {
      this.ids = this.ids.filter((id) => live.has(id));
      localStorage.setItem(KEY, JSON.stringify(this.ids));
    }
  }
}

export const pins = new Pins();

export function pinnedShortcuts<T extends Pick<Shortcut, 'id'>>(list: T[] | null | undefined): T[] {
  if (!list) return [];
  const by = new Map(list.map((s) => [s.id, s]));
  return pins.ids.map((id) => by.get(id)).filter((s): s is T => !!s);
}

export interface ManifestShortcut {
  name: string;
  short_name?: string;
  description?: string;
  url: string;
  icons: { src: string; sizes: string; type?: string }[];
}

/**
 * Manifest `shortcuts` for the pinned shortcuts (Android / desktop show up to ~4 on long-press of the app icon).
 * Each opens `#/shortcuts?run=<id>`, which runs it (protected ones still ask you to hold to confirm).
 */
export function pinnedManifestShortcuts(list: Shortcut[] | null | undefined, max = 4): ManifestShortcut[] {
  return pinnedShortcuts(list)
    .slice(0, max)
    .map((s) => ({
      name: s.name,
      short_name: s.name.slice(0, 12),
      description: `Run “${s.name}”${s.dangerous ? ' (hold to confirm)' : ''}`,
      url: `/#/shortcuts?run=${encodeURIComponent(s.id)}`,
      icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
    }));
}

let blobUrl: string | null = null;
let baseHref: string | null = null;
/**
 * Point <link rel="manifest"> at a copy of the manifest whose `shortcuts` are the built-in ones plus the pinned
 * shortcuts. Browsers read it again the next time the app is installed or updated. Safe to call often.
 */
export async function syncManifestShortcuts(list: Shortcut[] | null | undefined): Promise<void> {
  const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if (!link) return;
  baseHref ??= link.getAttribute('href');
  if (!baseHref) return;
  try {
    const base = new URL(baseHref, location.href);
    const m = (await (await fetch(base)).json()) as { shortcuts?: ManifestShortcut[]; start_url?: string; scope?: string; icons?: { src: string }[] };
    const abs = (u: string) => new URL(u, base).href;
    const own = (m.shortcuts ?? []).filter((s) => !s.url.includes('shortcuts?run='));
    const next = { ...m, start_url: abs(m.start_url ?? '/'), scope: abs(m.scope ?? '/'), icons: m.icons?.map((i) => ({ ...i, src: abs(i.src) })), shortcuts: [...pinnedManifestShortcuts(list), ...own].slice(0, 8).map((s) => ({ ...s, url: abs(s.url), icons: s.icons.map((i) => ({ ...i, src: abs(i.src) })) })) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(next)], { type: 'application/manifest+json' }));
    link.href = url;
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl = url;
  } catch {
    /* keep the static manifest */
  }
}
