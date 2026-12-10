// Launch history (frequency × recency) and pinned apps, kept on this device in localStorage.
// Suggested = pinned first, then the highest decayed launch score, then apps that are running,
// then sensible defaults, so the row is never empty on a fresh install. Each suggestion carries a
// one-line reason read from the same history: a habit hour (“Usually opened around 9 PM”), an
// app it's launched alongside (“Opened with Discord”), this week's count or the last launch.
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
    for (const { a } of scored) add(a, this.reason(a, apps, running, now));
    for (const d of DEFAULTS) add(apps.find((a) => a.name.toLowerCase() === d), 'Popular on Windows PCs');
    for (const a of apps) add(a, 'Not opened from here yet');
    return out;
  }

  /** Why `app` is suggested, in one short line. */
  reason(app: App, apps: App[], running: Set<string>, now = Date.now()): string {
    const ls = this.launches[app.id] ?? [];
    if (!ls.length) return 'Not opened from here yet';
    // launched within 10 min of another app at least twice: prefer a partner that's open now
    const partners = apps
      .filter((b) => b.id !== app.id)
      .map((b) => ({ b, n: ls.filter((t) => (this.launches[b.id] ?? []).some((u) => Math.abs(u - t) <= 10 * 60_000)).length }))
      .filter((x) => x.n >= 2)
      .sort((x, y) => Number(running.has(y.b.name.toLowerCase())) - Number(running.has(x.b.name.toLowerCase())) || y.n - x.n);
    const p = partners[0];
    if (p && running.has(p.b.name.toLowerCase())) return `Opened with ${p.b.name}`;
    // a habit hour: 3+ launches, all within ±75 min of their circular mean time of day
    if (ls.length >= 3) {
      const ang = ls.map((t) => {
        const d = new Date(t);
        return ((d.getHours() * 60 + d.getMinutes()) / 1440) * 2 * Math.PI;
      });
      const x = ang.reduce((s, a) => s + Math.cos(a), 0);
      const y = ang.reduce((s, a) => s + Math.sin(a), 0);
      const mean = (Math.atan2(y, x) + 2 * Math.PI) % (2 * Math.PI);
      const off = (a: number) => Math.abs(((a - mean + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
      if (ang.every((a) => off(a) <= (75 / 1440) * 2 * Math.PI)) {
        const at = new Date(now);
        at.setHours(0, Math.round((mean / (2 * Math.PI)) * 24) * 60, 0, 0);
        return `Usually opened around ${at.toLocaleTimeString([], { hour: 'numeric' })}`;
      }
    }
    if (p) return `Often opened with ${p.b.name}`;
    const week = ls.filter((t) => now - t < 7 * 86_400_000).length;
    if (week >= 3) return `Opened ${week} times this week`;
    const last = ls[ls.length - 1];
    const days = Math.floor((new Date(now).setHours(0, 0, 0, 0) - new Date(last).setHours(0, 0, 0, 0)) / 86_400_000);
    return days <= 0 ? 'Opened earlier today' : days === 1 ? 'Opened yesterday' : `Opened ${days} days ago`;
  }
}

export const history = new History();
