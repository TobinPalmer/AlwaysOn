// Steady-state prediction for a proposed fan curve, grounded in the last 24 h of telemetry
// (GET /system/history, per-minute averages). A small lumped thermal model:
//
//   T = A + Q / G(f),  G(f) = g0 + f   (f = airflow ∝ RPM / RPM_max, g0 = passive cooling)
//
// Q is calibrated so the *current* curve reproduces the observed sustained peak (p95 of the
// day), then the proposed curve is solved for its own fixed point (bisection: monotonic).
// Noise follows the fan affinity law: ΔdB ≈ 50·log10(rpm₁ / rpm₀).
import type { CurvePoint, FanId, HistPoint, SystemHistory } from '$lib/types/system';
import { api } from '$lib/core/api';
import { curveAt, rpmAt, type RpmTable } from '../curve';

export interface FanPrediction {
  fan: FanId;
  /** observed sustained peak today (p95), °C */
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
  /** how much telemetry it's based on, e.g. "last 24 h" / "last 3 h" */
  basis: string;
  samples: number;
}

const AMBIENT = 30; // °C at the heatsink with no load (laptop chassis, warm room)
const G0 = 0.22;

function p95(v: number[]): number | null {
  if (v.length < 6) return null;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))];
}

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

/** Last 24 h of per-minute telemetry (cached for 5 min). */
export async function dayHistory(): Promise<HistPoint[]> {
  if (cache && Date.now() - cache.at < 300_000) return cache.points;
  const r = await api.get<SystemHistory>('/system/history', { query: { window_ms: 86_400_000, points: 288 } });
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
  kind: 'video' | 'game' | 'mining' | 'work' | 'idle' | 'other';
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

let sessCache: { at: number; list: PerfSession[] } | null = null;
export async function sessions(): Promise<PerfSession[]> {
  if (sessCache && Date.now() - sessCache.at < 300_000) return sessCache.list;
  const r = await api.get<{ sessions: PerfSession[] }>('/perf/sessions');
  sessCache = { at: Date.now(), list: (r?.sessions ?? []).filter((s) => s.hours > 0) };
  return sessCache.list;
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
  const hours = Math.max(1, Math.round(span / 3_600_000));
  const one = (fan: FanId): FanPrediction | null => {
    const obs = p95(pts.map((p) => (fan === 'cpu' ? p.cpu_temp : p.gpu_temp)).filter((v): v is number => v != null));
    const a = now[fan];
    const b = next[fan];
    return obs == null || !a || !b ? null : predictFan(fan, obs, a, b, tables[fan]);
  };
  return { cpu: one('cpu'), gpu: one('gpu'), basis: hours >= 23 ? 'last 24 h' : `last ${hours} h`, samples: pts.length };
}
