// Launch history (frequency × recency) and pinned apps, kept on this device in localStorage.
// Suggested = pinned first, then the highest decayed launch score, then apps that are running,
// then sensible defaults, so the row is never empty on a fresh install.
import type { App } from '$lib/types/desktop';

const HKEY = 'ao.apps.launches';
const PKEY = 'ao.apps.pins';
const KEEP = 20;
/** a launch loses half its weight every 3 days */
const HALF_LIFE = 3 * 86_400_000;
const DEFAULTS = ['google chrome', 'visual studio code', 'spotify', 'discord', 'terminal', 'file explorer', 'obs studio', 'slack', 'notion', 'outlook', 'settings', 'task manager'];

function read<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* private mode / full: history is a nicety */
  }
}

class History {
  launches = $state<Record<string, number[]>>(read(HKEY, {}));
  pins = $state<string[]>(read(PKEY, []));

  record(id: string) {
    const list = [...(this.launches[id] ?? []), Date.now()].slice(-KEEP);
    this.launches = { ...this.launches, [id]: list };
    write(HKEY, this.launches);
  }
  score(id: string, now = Date.now()): number {
    return (this.launches[id] ?? []).reduce((s, t) => s + 0.5 ** ((now - t) / HALF_LIFE), 0);
  }
  last(id: string): number | null {
    const l = this.launches[id];
    return l?.length ? l[l.length - 1] : null;
  }
  pinned(id: string) {
    return this.pins.includes(id);
  }
  togglePin(id: string): boolean {
    const on = !this.pinned(id);
    this.pins = on ? [id, ...this.pins] : this.pins.filter((p) => p !== id);
    write(PKEY, this.pins);
    return on;
  }

  /** `n` apps for the Suggested row with a short reason each. Apps that already have a window open
   *  are left out (they're one row up, in Open Windows). */
  suggested(apps: App[], running: Set<string>, n = 4): { app: App; why: string }[] {
    const out: { app: App; why: string }[] = [];
    const seen = new Set<string>();
    const add = (a: App | undefined, why: string) => {
      if (!a || seen.has(a.id) || out.length >= n || running.has(a.name.toLowerCase())) return;
      seen.add(a.id);
      out.push({ app: a, why });
    };
    const byId = new Map(apps.map((a) => [a.id, a]));
    for (const id of this.pins) add(byId.get(id), 'Pinned');
    const now = Date.now();
    const scored = apps
      .map((a) => ({ a, s: this.score(a.id, now) }))
      .filter((x) => x.s > 0.05)
      .sort((x, y) => y.s - x.s);
    for (const { a } of scored) add(a, 'Frequent');
    for (const d of DEFAULTS) add(apps.find((a) => a.name.toLowerCase() === d), '');
    for (const a of apps) add(a, '');
    return out;
  }
}

export const history = new History();
