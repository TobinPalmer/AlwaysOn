// Battery history analysis: classify each history interval as charging / on battery / on AC (held
// or idle), merge them into segments for chart shading, and total them up for the stats row.
//
// The real agent's `battery_w` is an absolute rate, so the direction comes from the level slope;
// the mock's (and a future agent's) signed `battery_w` wins when present (negative = discharging).

import type { HistPointX } from '../history.svelte.js';

export type BState = 'charging' | 'battery' | 'ac';

export interface Seg {
  state: BState;
  from: number; // ts
  to: number; // ts
}

export interface Totals {
  charging: number; // ms
  battery: number;
  ac: number;
  unplugs: number;
  longest: number; // longest on-battery stretch, ms
}

/** Points with a battery reading, oldest first. */
export const withBattery = (pts: HistPointX[]) => pts.filter((p) => p.battery != null);

/** State of the interval ending at point i. `live` overrides the newest interval. */
export function classify(pts: HistPointX[], live?: BState | null): BState[] {
  const out: BState[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const prev = pts[i - 1];
    let s: BState = 'ac';
    if (p.battery_w != null && p.battery_w < -0.5) s = 'battery';
    else if (prev && prev.battery != null && p.battery != null) {
      const dh = Math.max(1 / 60, (p.ts - prev.ts) / 3600e3);
      const rate = (p.battery - prev.battery) / dh; // %/h
      if (rate <= -1.5) s = 'battery';
      else if (rate >= 1.5) s = 'charging';
      else if (p.battery_w != null && p.battery_w > 0.5 && prev.battery_w != null && prev.battery_w > 0.5 && out[i - 1] === 'charging') s = 'charging';
    } else if (p.battery_w != null && p.battery_w > 0.5) s = 'charging';
    out.push(s);
  }
  if (live && out.length) out[out.length - 1] = live;
  // the first point has no slope: borrow its neighbour's state
  if (out.length > 1) out[0] = out[1];
  return out;
}

/** Contiguous runs of the same state. */
export function segments(pts: HistPointX[], states: BState[]): Seg[] {
  const segs: Seg[] = [];
  for (let i = 1; i < pts.length; i++) {
    const s = states[i];
    const last = segs.at(-1);
    if (last && last.state === s && last.to === pts[i - 1].ts) last.to = pts[i].ts;
    else segs.push({ state: s, from: pts[i - 1].ts, to: pts[i].ts });
  }
  return segs;
}

/** Time spent in each state since `since` (ms). */
export function totals(segs: Seg[], since = 0): Totals {
  const t: Totals = { charging: 0, battery: 0, ac: 0, unplugs: 0, longest: 0 };
  let prev: BState | null = null;
  for (const s of segs) {
    const from = Math.max(s.from, since);
    if (s.to <= from) {
      prev = s.state;
      continue;
    }
    const d = s.to - from;
    t[s.state] += d;
    if (s.state === 'battery') {
      if (prev !== 'battery') t.unplugs++;
      t.longest = Math.max(t.longest, d);
    }
    prev = s.state;
  }
  return t;
}

/** Start of the current on-battery stretch (ms), if the newest segment is on battery. */
export function batteryStretchStart(segs: Seg[]): number | null {
  const last = segs.at(-1);
  return last && last.state === 'battery' ? last.from : null;
}

/** Local midnight today. */
export function startOfToday(now = Date.now()) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** "1 h 20 min", "55 min", "21 h 38 min", "2 d 3 h" — the one duration format on the Battery page. */
export function hm(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '–';
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h >= 24) {
    const d = Math.floor(h / 24);
    const rh = h % 24;
    return rh ? `${d} d ${rh} h` : `${d} d`;
  }
  return r ? `${h} h ${r} min` : `${h} h`;
}

/** Least-squares slope of y over x. */
export function slope(xs: number[], ys: number[]): number {
  const n = xs.length;
  if (n < 2) return 0;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    den += (xs[i] - mx) ** 2;
  }
  return den ? num / den : 0;
}

// ------------------------------------------------------------------ health history (proposed GET /battery/health-history)

export interface HealthPoint {
  ts: number;
  full_wh: number;
  design_wh: number;
  cycles: number;
}

export interface HealthHistory {
  points: HealthPoint[];
  last_calibrated_ms?: number | null;
  report_ms?: number | null;
  stats?: { window_days?: number; docked_pct?: number; time_at_full_pct?: number; avg_temp_c?: number; peak_temp_c?: number } | null;
  /** pack identity from the Windows battery report (`powercfg /batteryreport`) */
  pack?: { chemistry?: string | null; serial?: string | null } | null;
}

/** Wear in health-% per month (positive = losing capacity), from a least-squares fit. */
export function wearPerMonth(points: HealthPoint[]): number | null {
  const p = points.filter((q) => q.design_wh > 0);
  if (p.length < 3) return null;
  const span = p.at(-1)!.ts - p[0].ts;
  if (span < 45 * 86400e3) return null;
  const months = p.map((q) => q.ts / (30.4 * 86400e3));
  const health = p.map((q) => (q.full_wh / q.design_wh) * 100);
  return -slope(months, health);
}

/** "3 days ago", "6 weeks ago", "Today". */
export function ago(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return '–';
  const d = Math.floor((now - ms) / 86400e3);
  if (d <= 0) return 'Today';
  if (d === 1) return 'Yesterday';
  if (d < 14) return `${d} days ago`;
  if (d < 60) return `${Math.round(d / 7)} weeks ago`;
  return `${Math.round(d / 30.4)} months ago`;
}

// ------------------------------------------------------------------ charge to 100% once (proposed)

export interface ChargeOnce {
  active: boolean;
  previous: number | null;
  until_ms: number | null;
  started_ms?: number | null;
  revert?: string;
}

// ------------------------------------------------------------------ power adapter (proposed topic battery.adapter / system.battery.adapter)

export interface Adapter {
  /** rated output (W) */
  watts: number;
  /** maker or kind as reported ("ASUS", "USB-C charger") */
  name: string;
  kind: 'barrel' | 'usb-c-pd' | string;
  /** what it's supplying right now (W) */
  drawing_w: number | null;
  /** what the PC would pull with an unlimited supply (W); above `watts` means the battery covers the gap */
  demand_w?: number | null;
}

/** "240 W ASUS adapter", "100 W USB-C charger" */
export function adapterLabel(a: Adapter): string {
  const n = a.name.trim();
  const usb = a.kind === 'usb-c-pd';
  if (/charger|adapter/i.test(n)) return `${Math.round(a.watts)} W ${n}`;
  return `${Math.round(a.watts)} W ${n} ${usb ? 'USB-C charger' : 'adapter'}`;
}

/**
 * Can this adapter run the PC flat out (GPU at its power limit + a busy CPU)? Returns the shortfall
 * in watts when it can't, else null.
 */
export function adapterShortfall(a: Adapter, gpuLimitW: number | null | undefined): number | null {
  const need = (gpuLimitW && gpuLimitW > 20 ? gpuLimitW : 0) + 65 + 20; // GPU + CPU package + the rest
  if (need <= 85) return null; // no dGPU we know of: nearly any charger keeps up
  return a.watts < need * 0.85 ? Math.round(need - a.watts) : null;
}

// ------------------------------------------------------------------ apps on battery (proposed GET /battery/apps)

export interface AppDrain {
  exe: string;
  name: string;
  share_pct: number;
  wh: number | null;
  fg_min?: number | null;
}
export interface BatteryApps {
  session: { from_ms: number; to_ms: number; live?: boolean; start_pct?: number | null; end_pct?: number | null; drained_wh?: number | null; avg_w?: number | null } | null;
  apps: AppDrain[];
  other_pct?: number | null;
}

/** "Today 7:15 PM", "Yesterday 9:12 PM", "Mon 6:00 AM", "12 Mar" */
export function whenLabel(ms: number, now = Date.now()): string {
  const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(ms);
  const day = (t: number) => {
    const d = new Date(t);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const days = Math.round((day(now) - day(ms)) / 86400e3);
  if (days <= 0) return `today ${clock}`;
  if (days === 1) return `yesterday ${clock}`;
  if (days < 7) return `${new Intl.DateTimeFormat(undefined, { weekday: 'long' }).format(ms)} ${clock}`;
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).format(ms);
}
