// Real app icons for process rows (backend gap):
//   GET /processes/icons?names=chrome.exe,code.exe
//     → { icons: { "chrome.exe": "data:image/png;base64,…", "svchost.exe": null } }
// Keys are lower-case exe names; values are small (32–64 px) PNG/SVG data: URLs, or null when the exe
// has no icon. One batched request per burst of newly visible rows; hits are cached in localStorage
// so icons are there instantly on the next visit. A list entry's own `icon` field wins if the agent
// ever sends one inline. 404/501 → stop asking for the session (rows keep their glyph / monogram).

import { SvelteMap } from 'svelte/reactivity';
import { api, ApiError } from '$lib/core/api';

const KEY = 'ao.monitor.processes.icons';
const MAX = 96;

let supported = true;
const queue = new Set<string>();
const inflight = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;

// hydrated at module load (never inside a $derived, where writing state isn't allowed)
function saved(): [string, string][] {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
    return Object.entries(s).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].startsWith('data:'));
  } catch {
    return [];
  }
}
const cache = new SvelteMap<string, string | null>(saved());

function persist() {
  try {
    const hits = [...cache].filter((e): e is [string, string] => typeof e[1] === 'string').slice(-MAX);
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(hits)));
  } catch {
    /* storage full: icons just load again next time */
  }
}

async function flush() {
  timer = null;
  const names = [...queue].slice(0, 40);
  for (const n of names) {
    queue.delete(n);
    inflight.add(n);
  }
  if (!names.length) return;
  try {
    const r = await api.get<{ icons?: Record<string, string | null> }>('/processes/icons', { query: { names: names.join(',') } });
    const icons = r?.icons ?? {};
    for (const n of names) {
      const v = icons[n] ?? icons[n.replace(/\.exe$/, '')] ?? null;
      cache.set(n, typeof v === 'string' && v.startsWith('data:') ? v : null);
    }
    persist();
  } catch (e) {
    if (e instanceof ApiError && (e.unsupported || e.status === 404 || e.status === 405)) supported = false;
    // offline / transient: forget these so a later render asks again
  } finally {
    for (const n of names) inflight.delete(n);
    if (queue.size && supported) timer = setTimeout(flush, 80);
  }
}

/**
 * The icon for an executable, or null (show the glyph / monogram). Reactive: becomes the data URL
 * once the batched request answers. `load=false` only reads the cache (rows not yet on screen).
 */
export function appIcon(name: string, opts: { inline?: string | null; load?: boolean } = {}): string | null {
  if (opts.inline) return opts.inline;
  const k = name.toLowerCase();
  const v = cache.get(k);
  if (v !== undefined) return v;
  if (opts.load !== false && supported && !queue.has(k) && !inflight.has(k)) {
    queue.add(k);
    timer ??= setTimeout(flush, 60);
  }
  return null;
}
