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
    icon: 'gauge',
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
  balanced: { label: 'Balanced', icon: 'gauge', tint: 'accent', blurb: 'Everyday' },
  turbo: { label: 'Turbo', icon: 'bolt', tint: 'bad', blurb: 'Full power' },
};

export const FAN_LABEL: Record<FanId, string> = { cpu: 'CPU', gpu: 'GPU' };

export const AI_IDEAS = [
  'Silent for video calls, but safe under load',
  'Keep it cool while gaming',
  'Quiet at night, the miner can run warm',
  'As quiet as possible below 70°',
];
