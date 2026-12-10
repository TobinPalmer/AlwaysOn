// Steady-state prediction for a proposed fan curve, grounded in the last 3 days of telemetry
// (GET /system/history, 10-minute averages; the agent keeps up to 7 days). A small lumped thermal model:
//
//   T = A + Q / G(f),  G(f) = g0 + f   (f = airflow ∝ RPM / RPM_max, g0 = passive cooling)
//
// Q is calibrated so the *current* curve reproduces the observed sustained peak (p95 of the
// window), then the proposed curve is solved for its own fixed point (bisection: monotonic).
// Noise follows the fan affinity law: ΔdB ≈ 50·log10(rpm₁ / rpm₀).
import type { CurvePoint, FanId, HistPoint, SystemHistory } from '$lib/types/system';
import { api } from '$lib/core/api';
import { curveAt, rpmAt, type RpmTable } from '../curve';

export interface FanPrediction {
  fan: FanId;
  /** observed sustained peak over the window (p95), °C */
  observed: number;
  /** predicted steady-state peak with the proposed curve, °C */
  temp: number;
  rpm: number;
  rpmNow: number;
  /** noise change at that peak, dB (negative = quieter) */
  db: number;
}

export interface Prediction {
  cpu: FanPrediction | null;
  gpu: FanPrediction | null;
  /** how much telemetry it's based on, e.g. "last 3 days" / "last 3 h" */
  basis: string;
  /** span of that telemetry, hours */
  spanH: number;
  /** usual sustained-load band of the hotter sensor (p75–p95), °C */
  load: { lo: number; hi: number } | null;
  samples: number;
}

const AMBIENT = 30; // °C at the heatsink with no load (laptop chassis, warm room)
const G0 = 0.22;

function pct(v: number[], q: number): number | null {
  if (v.length < 6) return null;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * q))];
}
const p95 = (v: number[]) => pct(v, 0.95);

export function predictFan(fan: FanId, observed: number, now: CurvePoint[], next: CurvePoint[], table: RpmTable): FanPrediction {
  const max = table[table.length - 1]?.[1] || 6400;
  const flow = (pts: CurvePoint[], t: number) => rpmAt(table, curveAt(pts, t)) / max;
  const T0 = Math.max(observed, AMBIENT + 1);
  const q = (T0 - AMBIENT) * (G0 + flow(now, T0));
  // h(T) = T - A - q / G(f(T)) is increasing in T → bisection
  let lo = AMBIENT;
  let hi = 115;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    const h = mid - AMBIENT - q / (G0 + flow(next, mid));
    if (h > 0) hi = mid;
    else lo = mid;
  }
  const temp = Math.round((lo + hi) / 2);
  const rpm = rpmAt(table, curveAt(next, temp));
  const rpmNow = rpmAt(table, curveAt(now, T0));
  const db = rpm && rpmNow ? 50 * Math.log10(rpm / rpmNow) : rpm ? 12 : rpmNow ? -12 : 0;
  return { fan, observed: Math.round(T0), temp, rpm, rpmNow, db: Math.max(-20, Math.min(20, Math.round(db * 10) / 10)) };
}

let cache: { at: number; points: HistPoint[] } | null = null;

/** Last 3 days of telemetry, 10-minute averages (cached for 5 min). */
export async function dayHistory(): Promise<HistPoint[]> {
  if (cache && Date.now() - cache.at < 300_000) return cache.points;
  const r = await api.get<SystemHistory>('/system/history', { query: { window_ms: 259_200_000, points: 432 } });
  cache = { at: Date.now(), points: r?.points ?? [] };
  return cache.points;
}

/** A typical activity from the last week of telemetry (GET /perf/sessions). */
export interface PerfSession {
  id: string;
  /** "YouTube", "ELDEN RING", "Mining" */
  label: string;
  /** exe, when it's an app */
  app?: string;
  icon_url?: string;
  kind: 'game' | 'browse' | 'work' | 'app' | 'mining' | 'idle' | 'video' | 'other';
  /** average hours per day */
  hours: number;
  /** sustained temperatures during it (p90), °C */
  cpu_temp: number;
  gpu_temp: number;
}

export interface SessionNoise {
  session: PerfSession;
  /** louder fan's RPM now / proposed */
  rpmNow: number;
  rpm: number;
  /** ΔdB (negative = quieter) */
  db: number;
}

let sessCache: { at: number; list: PerfSession[]; days: number } | null = null;
/** Days of telemetry behind the last /perf/sessions answer (`window_days`, 7 on current agents). */
export const sessionDays = () => sessCache?.days ?? 0;
export async function sessions(): Promise<PerfSession[]> {
  if (sessCache && Date.now() - sessCache.at < 300_000) return sessCache.list;
  const r = await api.get<{ sessions: PerfSession[]; window_days?: number }>('/perf/sessions');
  sessCache = { at: Date.now(), list: (r?.sessions ?? []).filter((s) => s.hours > 0), days: r?.window_days ?? 7 };
  return sessCache.list;
}

/** The temperature band the PC usually sits in under load: hours-weighted p25–p75 of the hotter
 *  sensor across the non-idle sessions. Null with no sessions. */
export function usualLoad(list: PerfSession[]): { lo: number; hi: number } | null {
  const xs = list.filter((s) => s.kind !== 'idle' && s.hours > 0).map((s) => ({ t: Math.max(s.cpu_temp, s.gpu_temp), w: s.hours }));
  if (!xs.length) return null;
  xs.sort((a, b) => a.t - b.t);
  const total = xs.reduce((n, x) => n + x.w, 0);
  const at = (q: number) => {
    let acc = 0;
    for (const x of xs) if ((acc += x.w) >= total * q) return x.t;
    return xs[xs.length - 1].t;
  };
  return { lo: Math.round(at(0.25)), hi: Math.round(at(0.75)) };
}

/** "Based on 7 days of telemetry at your usual 64–71° load" — what a prediction stands on. */
export function basisLine(pred: Prediction | null, list: PerfSession[]): string | null {
  const load = usualLoad(list) ?? pred?.load ?? null;
  const days = pred && pred.spanH >= 23 ? Math.round(pred.spanH / 24) : list.length ? sessionDays() : 0;
  const span = days >= 1 ? `${days} day${days === 1 ? '' : 's'}` : pred ? `${Math.max(1, Math.round(pred.spanH))} h` : null;
  if (!span) return null;
  const band = load ? (load.hi - load.lo >= 2 ? ` at your usual ${load.lo}–${load.hi}° load` : ` at your usual ${load.hi}° load`) : '';
  return `Based on ${span} of telemetry${band}`;
}

/** Noise change during each of the user's real sessions (louder fan dominates what you hear). */
export function sessionNoise(
  list: PerfSession[],
  now: Record<FanId, CurvePoint[] | null>,
  next: Record<FanId, CurvePoint[] | null>,
  tables: Record<FanId, RpmTable>,
): SessionNoise[] {
  const FLOOR = 800; // below this a laptop fan is effectively inaudible
  return list
    .map((s) => {
      let a = 0;
      let b = 0;
      for (const fan of ['cpu', 'gpu'] as FanId[]) {
        const n = now[fan];
        const x = next[fan];
        if (!n || !x) continue;
        const t = fan === 'cpu' ? s.cpu_temp : s.gpu_temp;
        a = Math.max(a, rpmAt(tables[fan], curveAt(n, t)));
        b = Math.max(b, rpmAt(tables[fan], curveAt(x, t)));
      }
      const db = 50 * Math.log10(Math.max(FLOOR, b) / Math.max(FLOOR, a));
      return { session: s, rpmNow: a, rpm: b, db: Math.max(-20, Math.min(20, Math.round(db * 10) / 10)) };
    })
    .sort((x, y) => y.session.hours - x.session.hours);
}

export async function predict(
  now: Record<FanId, CurvePoint[] | null>,
  next: Record<FanId, CurvePoint[] | null>,
  tables: Record<FanId, RpmTable>,
): Promise<Prediction | null> {
  const pts = await dayHistory();
  if (pts.length < 6) return null;
  const span = pts[pts.length - 1].ts - pts[0].ts;
  const spanH = span / 3_600_000;
  const hours = Math.max(1, Math.round(spanH));
  const hot = pts.map((p) => Math.max(p.cpu_temp ?? 0, p.gpu_temp ?? 0)).filter((v) => v > 0);
  const lo = pct(hot, 0.75);
  const hi = pct(hot, 0.95);
  const one = (fan: FanId): FanPrediction | null => {
    const obs = p95(pts.map((p) => (fan === 'cpu' ? p.cpu_temp : p.gpu_temp)).filter((v): v is number => v != null));
    const a = now[fan];
    const b = next[fan];
    return obs == null || !a || !b ? null : predictFan(fan, obs, a, b, tables[fan]);
  };
  return { cpu: one('cpu'), gpu: one('gpu'), basis: hours >= 23 ? `last ${Math.round(hours / 24)} day${hours < 36 ? '' : 's'}` : `last ${hours} h`, spanH, load: lo != null && hi != null ? { lo: Math.round(lo), hi: Math.round(hi) } : null, samples: pts.length };
}
