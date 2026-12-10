// Fan-curve helpers shared by the Performance page and its sheets.
import type { CurveLimits, CurvePoint, FanId, PerfMode } from '$lib/types/system';
import type { IconName } from '$lib/ui/icons';

export type Pair = [number, number];

export const DEFAULT_LIMITS: CurveLimits = { points: 8, min_temp: 20, max_temp: 100, min_last_pct: 50, hot_temp: 80, hot_min_pct: 40 };

export const toPairs = (pts: CurvePoint[]): Pair[] => pts.map((p) => [p.temp, p.pct]);
export const fromPairs = (pairs: Pair[]): CurvePoint[] => pairs.map(([temp, pct]) => ({ temp, pct }));
export const same = (a: CurvePoint[] | null | undefined, b: CurvePoint[] | null | undefined) =>
  !!a && !!b && a.length === b.length && a.every((p, i) => p.temp === b[i].temp && p.pct === b[i].pct);

/** fan % at temperature t (linear between points, flat outside) */
export function curveAt(pts: CurvePoint[] | null | undefined, t: number): number {
  if (!pts?.length) return 0;
  if (t <= pts[0].temp) return pts[0].pct;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (t <= b.temp) return a.pct + ((b.pct - a.pct) * (t - a.temp)) / (b.temp - a.temp);
  }
  return pts[pts.length - 1].pct;
}

/** First rule the curve breaks, or null when it's valid. */
export function validate(pts: CurvePoint[], l: CurveLimits = DEFAULT_LIMITS): string | null {
  if (pts.length !== l.points) return `A curve needs ${l.points} points`;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.temp < l.min_temp || p.temp > l.max_temp) return `Temperatures must stay between ${l.min_temp}° and ${l.max_temp}°`;
    if (i && p.temp <= pts[i - 1].temp) return 'Each point must be hotter than the one before';
    if (i && p.pct < pts[i - 1].pct) return 'Fan speed can’t drop as it gets hotter';
    if (p.temp >= l.hot_temp && p.pct < l.hot_min_pct) return `Fans must run at least ${l.hot_min_pct}% from ${l.hot_temp}°`;
  }
  if (pts[pts.length - 1].pct < l.min_last_pct) return `The hottest point must be at least ${l.min_last_pct}%`;
  return null;
}

export interface Preset {
  id: string;
  label: string;
  icon: IconName;
  hint: string;
  cpu: Pair[];
  gpu: Pair[];
}
export const PRESETS: Preset[] = [
  {
    id: 'quiet',
    label: 'Quiet',
    icon: 'moon',
    hint: 'Off until 50°, gentle ramp',
    cpu: [[35, 0], [50, 0], [60, 12], [68, 22], [75, 32], [80, 40], [88, 58], [95, 80]],
    gpu: [[35, 0], [50, 0], [60, 14], [67, 24], [74, 34], [80, 42], [87, 60], [94, 82]],
  },
  {
    id: 'balanced',
    label: 'Balanced',
    icon: 'activity',
    hint: 'Everyday, steady climb',
    cpu: [[30, 0], [45, 10], [55, 22], [62, 33], [70, 45], [78, 58], [86, 72], [95, 90]],
    gpu: [[30, 0], [44, 12], [54, 24], [61, 35], [68, 47], [76, 60], [84, 75], [93, 92]],
  },
  {
    id: 'cool',
    label: 'Cool',
    icon: 'thermometer',
    hint: 'Early ramp, cooler chips',
    cpu: [[30, 15], [40, 25], [50, 38], [58, 50], [65, 62], [72, 75], [80, 90], [88, 100]],
    gpu: [[30, 18], [40, 28], [50, 40], [57, 52], [64, 64], [71, 77], [79, 92], [87, 100]],
  },
  {
    id: 'max',
    label: 'Full Speed',
    icon: 'fan',
    hint: 'Maximum cooling, loud',
    cpu: [[20, 60], [30, 70], [40, 80], [50, 90], [60, 100], [70, 100], [80, 100], [90, 100]],
    gpu: [[20, 60], [30, 70], [40, 80], [50, 90], [60, 100], [70, 100], [80, 100], [90, 100]],
  },
];

export const MODE_META: Record<PerfMode, { label: string; icon: IconName; tint: 'cool' | 'accent' | 'bad'; blurb: string }> = {
  silent: { label: 'Silent', icon: 'moon', tint: 'cool', blurb: 'Quiet & cool' },
  balanced: { label: 'Balanced', icon: 'activity', tint: 'accent', blurb: 'Everyday' },
  turbo: { label: 'Turbo', icon: 'trending-up', tint: 'bad', blurb: 'Full power' },
};

export const FAN_LABEL: Record<FanId, string> = { cpu: 'CPU', gpu: 'GPU' };

// ------------------------------------------------------------------ pct → RPM (BIOS fan table)

/** `[pct, rpm]` pairs, ascending. `GET /perf/curves` → `rpm.{cpu,gpu}` (backend gap; see report). */
export type RpmTable = [number, number][];
/** Fallback when the agent doesn't report a table: a typical ROG laptop blower (≈ 6 400 RPM max). */
export const FALLBACK_RPM: Record<FanId, RpmTable> = {
  cpu: [[0, 0], [10, 1700], [20, 2200], [40, 3100], [60, 4100], [80, 5200], [100, 6400]],
  gpu: [[0, 0], [10, 1800], [20, 2300], [40, 3300], [60, 4300], [80, 5500], [100, 6800]],
};
/** RPM the fan spins at for a duty %, by linear interpolation of the BIOS table. */
export function rpmAt(table: RpmTable | null | undefined, pct: number): number {
  const t = table?.length ? table : FALLBACK_RPM.cpu;
  if (pct <= 0) return 0;
  if (pct <= t[0][0]) return t[0][1];
  for (let i = 1; i < t.length; i++) {
    const [p0, r0] = t[i - 1];
    const [p1, r1] = t[i];
    if (pct <= p1) return Math.round(r0 + ((r1 - r0) * (pct - p0)) / Math.max(1, p1 - p0));
  }
  return t[t.length - 1][1];
}

// ------------------------------------------------------------------ curve transforms

/** Shift every point by `d` % (clamped 0-100), keeping the curve monotonic and safe. */
export function shiftCurve(pts: CurvePoint[], d: number, l: CurveLimits = DEFAULT_LIMITS): CurvePoint[] {
  const out = pts.map((p) => ({ temp: p.temp, pct: Math.max(0, Math.min(100, Math.round(p.pct + d))) }));
  return enforce(out, l);
}

/** Raise points in [t0, t1] by `d` % (the post-apply nudge), keeping the curve monotonic. */
export function nudgeRange(pts: CurvePoint[], t0: number, t1: number, d: number, l: CurveLimits = DEFAULT_LIMITS): CurvePoint[] {
  return enforce(
    pts.map((p) => ({ temp: p.temp, pct: p.temp >= t0 && p.temp <= t1 ? Math.min(100, p.pct + d) : p.pct })),
    l,
  );
}

/** Repair a curve to the agent's safety rules (non-decreasing, hot floor, last-point floor). */
export function enforce(pts: CurvePoint[], l: CurveLimits = DEFAULT_LIMITS): CurvePoint[] {
  const out = pts.map((p) => ({ ...p }));
  for (let i = 0; i < out.length; i++) {
    if (out[i].temp >= l.hot_temp) out[i].pct = Math.max(out[i].pct, l.hot_min_pct);
    if (i === out.length - 1) out[i].pct = Math.max(out[i].pct, l.min_last_pct);
    if (i) out[i].pct = Math.max(out[i].pct, out[i - 1].pct);
  }
  return out;
}

/** Interpolate two 8-point curves (same length) — drives the AI ghost morph. */
export function lerpCurve(a: CurvePoint[], b: CurvePoint[], k: number): CurvePoint[] {
  return b.map((p, i) => {
    const q = a[i] ?? p;
    return { temp: q.temp + (p.temp - q.temp) * k, pct: q.pct + (p.pct - q.pct) * k };
  });
}

/** An AI note pinned to one point of a proposed curve. */
export interface CurveNote {
  fan: FanId;
  temp: number;
  pct: number;
  text: string;
}

export const AI_IDEAS = [
  'Silent for video calls, but safe under load',
  'Keep it cool while gaming',
  'Quiet at night, the miner can run warm',
  'As quiet as possible below 70°',
];

// ------------------------------------------------------------------ goal constraints (AI designer)

export type CurveGoal = 'quiet' | 'cool';
const QUIET_RX = /\b(quiet\w*|silent\w*|silence|calm\w*|nois\w*|loud\w*|hush|whisper\w*|sleep\w*|night\w*|calls?|meetings?|library|zoom)\b/i;
const COOL_RX = /\b(cool\w*|cold\w*|chill\w*|thermal\w*|throttl\w*|headroom|max(imum)? cooling)\b/i;

/** What a free-text goal asks for, when it clearly asks for one thing ("quiet at night" → quiet). */
export function goalKind(goal: string): CurveGoal | null {
  const q = QUIET_RX.test(goal);
  const c = COOL_RX.test(goal);
  return q === c ? null : q ? 'quiet' : 'cool';
}

/**
 * Hold a proposal to its goal against the current curve, pointwise at every temperature:
 * quiet ⇒ never faster than now; cool ⇒ never slower. Clamps at the proposal's own points
 * first; if the straight segments between them would still cross the current curve (convex /
 * concave stretches), resamples at the current curve's temperatures instead, which can't.
 * The agent's safety floors (`enforce`) always win.
 */
export function constrainCurve(goal: CurveGoal, prop: CurvePoint[], cur: CurvePoint[], l: CurveLimits = DEFAULT_LIMITS): CurvePoint[] {
  const quiet = goal === 'quiet';
  const pick = (a: number, b: number) => Math.max(0, Math.min(100, quiet ? Math.floor(Math.min(a, b)) : Math.ceil(Math.max(a, b))));
  const holds = (pts: CurvePoint[]) => {
    for (let t = l.min_temp; t <= l.max_temp; t++) {
      const d = curveAt(pts, t) - curveAt(cur, t);
      if (quiet ? d > 0.5 : d < -0.5) return false;
    }
    return true;
  };
  const a = enforce(prop.map((p) => ({ temp: p.temp, pct: pick(p.pct, curveAt(cur, p.temp)) })), l);
  if (holds(a)) return a;
  return enforce(cur.map((p) => ({ temp: p.temp, pct: pick(curveAt(prop, p.temp), p.pct) })), l);
}

/** Largest change a curve makes across a temperature band vs another: dB quieter (≥ 0) and
 *  % faster (≥ 0). Below ~800 RPM a laptop fan is effectively inaudible. */
export function bandGain(next: CurvePoint[], cur: CurvePoint[], table: RpmTable, lo: number, hi: number): { quieter: number; faster: number } {
  let quieter = 0;
  let faster = 0;
  for (let t = Math.round(lo); t <= Math.round(hi); t++) {
    const a = curveAt(cur, t);
    const b = curveAt(next, t);
    faster = Math.max(faster, b - a);
    quieter = Math.max(quieter, 50 * Math.log10(Math.max(800, rpmAt(table, a)) / Math.max(800, rpmAt(table, b))));
  }
  return { quieter: Math.round(quieter * 10) / 10, faster: Math.round(faster) };
}
