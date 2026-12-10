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

/** "1 h 20 m", "6 min", "45 s" — the short form used in headers and stats. */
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
  return r ? `${h} h ${r} m` : `${h} h`;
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
