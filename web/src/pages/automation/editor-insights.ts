// Live previews under the WHEN card:
//   nextRuns(trigger)        upcoming fire times for schedule triggers (time + weekdays, or a 5-field cron with
//                            lists, ranges, */N steps and day/month names; dom/dow OR semantics like the agent's
//                            Cron::matches in crates/ao-extras/src/automations.rs).
//   runsText(times)          "Tonight 11:00 PM · Tue 11:00 PM · Wed 11:00 PM"
//   estimateMetric(t, cool)  "would have fired N× in the last 7 days": POST /automations/estimate when the agent has it
//                            (backend gap), else counted client-side from real history: /miner/history?range=7d
//                            (gpu/cpu temps, 5 min points) or /system/history?window_ms=86400000 (24 h, per-minute).
//                            Counting mirrors the agent: fires once per episode after `for_s`, cooldown respected.

import type { AutomationTrigger, CompareOp } from '$lib/types/extras';
import { api } from '$lib/core/api';
import { PATH } from './triggers';

// ---------------------------------------------------------------- cron

const DOW = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

interface Cron {
  min: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  mon: Set<number>;
  dow: Set<number>;
  domAny: boolean;
  dowAny: boolean;
}

function nameNum(s: string, names: string[], base: number): number | null {
  const l = s.toLowerCase();
  const i = names.findIndex((n) => l.startsWith(n));
  if (i >= 0) return i + base;
  return /^\d+$/.test(s) ? Number(s) : null;
}

function field(s: string, lo: number, hi: number, names: string[] = [], base = 0): { set: Set<number>; any: boolean } | null {
  const set = new Set<number>();
  for (const part of s.split(',')) {
    const [range, stepS] = part.split('/');
    const step = stepS === undefined ? 1 : Math.max(1, Number(stepS));
    if (!Number.isFinite(step)) return null;
    let a: number | null;
    let b: number | null;
    if (range === '*' || range === '?') [a, b] = [lo, hi];
    else if (range.includes('-')) {
      const [x, y] = range.split('-');
      [a, b] = [nameNum(x, names, base), nameNum(y, names, base)];
    } else {
      a = nameNum(range, names, base);
      b = stepS !== undefined ? hi : a;
    }
    if (a === null || b === null || a < lo || b > hi || a > b) return null;
    for (let v = a; v <= b; v += step) set.add(v);
  }
  return { set, any: s === '*' || s === '?' };
}

export function parseCron(s: string): Cron | null {
  const f = s.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const min = field(f[0], 0, 59);
  const hour = field(f[1], 0, 23);
  const dom = field(f[2], 1, 31);
  const mon = field(f[3], 1, 12, MON, 1);
  const dow = field(f[4], 0, 7, DOW, 0);
  if (!min || !hour || !dom || !mon || !dow) return null;
  if (dow.set.has(7)) dow.set.add(0);
  return { min: min.set, hour: hour.set, dom: dom.set, mon: mon.set, dow: dow.set, domAny: dom.any, dowAny: dow.any };
}

function dayOk(c: Cron, d: Date) {
  const dm = c.dom.has(d.getDate());
  const w = c.dow.has(d.getDay());
  if (c.domAny && c.dowAny) return true;
  if (!c.domAny && c.dowAny) return dm;
  if (c.domAny && !c.dowAny) return w;
  return dm || w;
}

/** Next `n` fire times of a cron after `from` (scans up to ~400 days). */
export function cronNext(c: Cron, n: number, from = new Date()): Date[] {
  const out: Date[] = [];
  const hours = [...c.hour].sort((a, b) => a - b);
  const mins = [...c.min].sort((a, b) => a - b);
  const day = new Date(from);
  day.setHours(0, 0, 0, 0);
  for (let i = 0; i < 400 && out.length < n; i++, day.setDate(day.getDate() + 1)) {
    if (!c.mon.has(day.getMonth() + 1) || !dayOk(c, day)) continue;
    for (const h of hours) {
      for (const m of mins) {
        const t = new Date(day);
        t.setHours(h, m, 0, 0);
        if (t.getTime() > from.getTime()) out.push(t);
        if (out.length >= n) return out;
      }
    }
  }
  return out;
}

/** Upcoming runs for a schedule trigger (empty for other triggers or an invalid cron). */
export function nextRuns(t: AutomationTrigger, n = 4, from = new Date()): Date[] {
  if (t.type !== 'schedule') return [];
  let cron = t.cron?.trim();
  if (!cron) {
    const [h, m] = (t.time ?? '').split(':').map(Number);
    if (!Number.isFinite(h)) return [];
    const days = (t.weekdays ?? []).map((d) => DOW.indexOf(d)).filter((i) => i >= 0);
    cron = `${m || 0} ${h} * * ${days.length && days.length < 7 ? days.join(',') : '*'}`;
  }
  const c = parseCron(cron);
  return c ? cronNext(c, n, from) : [];
}

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const wdFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const mdFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

function dayLabel(d: Date, now: Date): string {
  const a = new Date(now);
  a.setHours(0, 0, 0, 0);
  const b = new Date(d);
  b.setHours(0, 0, 0, 0);
  const diff = Math.round((b.getTime() - a.getTime()) / 86400e3);
  if (diff === 0) return d.getHours() >= 18 ? 'Tonight' : 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff < 7) return wdFmt.format(d);
  return mdFmt.format(d);
}

/** "Tonight 11:00 PM · Tue 11:00 PM"; later runs on the same day show just the time. */
export function runsText(times: Date[], now = new Date()): string[] {
  let prev = '';
  return times.map((t) => {
    const day = dayLabel(t, now);
    const s = day === prev ? timeFmt.format(t) : `${day} ${timeFmt.format(t)}`;
    prev = day;
    return s;
  });
}

// ---------------------------------------------------------------- metric estimate

export interface Estimate {
  /** fire timestamps (ms), oldest first */
  fires: number[];
  /** how far back the data reaches (ms) */
  windowMs: number;
  peak: number | null;
  unit: string;
  /** true when we only had the agent's 24 h buffer (or less) */
  short: boolean;
}

type Pt = { ts: number; v: number };

/** Count trigger firings over a series, the way the agent evaluates metric triggers. */
export function countFires(points: Pt[], op: CompareOp, value: number, forS: number, cooldownS: number, intervalMs: number): number[] {
  const out: number[] = [];
  let since: number | null = null;
  let fired = false;
  let last = -Infinity;
  for (const p of points) {
    if (cmp(p.v, op, value)) {
      since ??= p.ts;
      // a sample stands for its whole interval, so a single 5-min point above 85 counts as "held 60 s"
      if (!fired && p.ts - since + intervalMs >= forS * 1000) {
        fired = true;
        if (p.ts - last >= cooldownS * 1000) {
          out.push(p.ts);
          last = p.ts;
        }
      }
    } else {
      since = null;
      fired = false;
    }
  }
  return out;
}

function cmp(a: number, op: CompareOp, b: number) {
  switch (op) {
    case '>':
      return a > b;
    case '>=':
      return a >= b;
    case '<':
      return a < b;
    case '<=':
      return a <= b;
    case '==':
      return a === b;
    case '!=':
      return a !== b;
    default:
      return false;
  }
}

const SERIES: Record<string, { miner?: string; system?: string; unit: string }> = {
  [PATH.gpuTemp]: { miner: 'gpu_temp_c', system: 'gpu_temp', unit: '°C' },
  [PATH.cpuTemp]: { miner: 'cpu_temp_c', system: 'cpu_temp', unit: '°C' },
  [PATH.battery]: { system: 'battery', unit: '%' },
  'system.cpu.usage': { system: 'cpu', unit: '%' },
  'system.gpu.0.usage': { system: 'gpu', unit: '%' },
};

/** Can we estimate this trigger from history at all? */
export const canEstimate = (t: AutomationTrigger) => t.type === 'metric' && typeof t.value === 'number' && t.op !== 'contains' && !!SERIES[t.path];

interface ServerEstimate {
  window_ms: number;
  fires: number[];
  peak?: number | null;
  unit?: string;
}

export async function estimateMetric(t: AutomationTrigger, cooldownS: number, signal?: AbortSignal): Promise<Estimate | null> {
  if (t.type !== 'metric' || !canEstimate(t)) return null;
  const s = SERIES[t.path];
  const value = Number(t.value);
  // 1) the agent evaluates the trigger against its own history (backend gap: POST /automations/estimate)
  try {
    const r = await api.post<ServerEstimate>('/automations/estimate', { trigger: t, cooldown_s: cooldownS, days: 7 }, { signal });
    if (r && Array.isArray(r.fires)) return { fires: r.fires, windowMs: r.window_ms, peak: r.peak ?? null, unit: r.unit ?? s.unit, short: r.window_ms < 6 * 86400e3 };
  } catch (e) {
    if (signal?.aborted) return null;
    void e; // fall through to client-side counting
  }
  // 2) 7 days of 5-min temperature points from the miner's persisted history
  if (s.miner) {
    try {
      const r = await api.get<{ step_s: number; from_ms: number; to_ms: number; points: Record<string, unknown>[] }>('/miner/history', { query: { range: '7d' }, signal });
      const pts = (r.points ?? []).map((p) => ({ ts: Number(p.ts), v: Number(p[s.miner!]) })).filter((p) => Number.isFinite(p.v));
      if (pts.length > 12) {
        const span = pts[pts.length - 1].ts - pts[0].ts;
        return { fires: countFires(pts, t.op, value, t.for_s ?? 0, cooldownS, (r.step_s || 300) * 1000), windowMs: span, peak: peakOf(pts, t.op), unit: s.unit, short: span < 6 * 86400e3 };
      }
    } catch {
      if (signal?.aborted) return null;
    }
  }
  // 3) the agent's in-memory per-minute history (up to 24 h since it started)
  if (s.system) {
    try {
      const r = await api.get<{ interval_ms: number; points: Record<string, unknown>[] }>('/system/history', { query: { window_ms: 86_400_000, points: 1440 }, signal });
      const pts = (r.points ?? []).map((p) => ({ ts: Number(p.ts), v: Number(p[s.system!]) })).filter((p) => Number.isFinite(p.v));
      if (pts.length > 2) {
        const span = pts[pts.length - 1].ts - pts[0].ts;
        return { fires: countFires(pts, t.op, value, t.for_s ?? 0, cooldownS, r.interval_ms || 60e3), windowMs: span, peak: peakOf(pts, t.op), unit: s.unit, short: true };
      }
    } catch {
      /* no history */
    }
  }
  return null;
}

function peakOf(pts: Pt[], op: CompareOp): number | null {
  if (!pts.length) return null;
  const vals = pts.map((p) => p.v);
  return Math.round(op.startsWith('<') ? Math.min(...vals) : Math.max(...vals));
}

/** "the last 7 days" / "the last 24 hours" / "the last 3 hours" */
export function windowText(ms: number): string {
  const d = Math.round(ms / 86400e3);
  if (d >= 6) return 'the last 7 days';
  if (d >= 2) return `the last ${d} days`;
  const h = Math.max(1, Math.round(ms / 3600e3));
  return h >= 20 ? 'the last 24 hours' : `the last ${h} ${h === 1 ? 'hour' : 'hours'}`;
}
