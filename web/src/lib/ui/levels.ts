// One colour scale for every metric in the app. Widgets, tiles and pages must use these helpers
// instead of inventing their own thresholds, so "amber" always means the same thing.
//
//   import { level, levelColor, levelBg } from '$lib/ui/levels';
//   const c = levelColor('cpu', s.cpu.usage);          // 'var(--good)' | 'var(--warn)' | 'var(--bad)'
//   const lv = level('gpu_temp', gpu.temp_c);          // 'good' | 'warn' | 'bad' | 'none'
//
// Thresholds are "warn at ≥ warn, bad at ≥ bad" for high-is-bad metrics, and the reverse for
// low-is-bad metrics (battery, signal, free space) where `invert: true`.

export type Level = 'good' | 'warn' | 'bad' | 'none';

export interface Scale {
  warn: number;
  bad: number;
  /** Lower values are worse (battery %, signal %, free %). */
  invert?: boolean;
}

export const SCALES = {
  /** Generic load % (CPU, GPU, memory, disk used). green < 70 ≤ amber < 90 ≤ red. */
  load: { warn: 70, bad: 90 },
  cpu: { warn: 70, bad: 90 },
  gpu: { warn: 70, bad: 90 },
  mem: { warn: 70, bad: 90 },
  disk: { warn: 85, bad: 95 },
  cpu_temp: { warn: 80, bad: 90 },
  gpu_temp: { warn: 80, bad: 88 },
  mem_temp: { warn: 90, bad: 100 },
  battery: { warn: 30, bad: 15, invert: true },
  signal: { warn: 50, bad: 25, invert: true },
  /** Round-trip ms. */
  latency: { warn: 80, bad: 200 },
  /** Hashrate as % of the 24 h average. */
  hashrate: { warn: 85, bad: 60, invert: true },
} satisfies Record<string, Scale>;

export type Metric = keyof typeof SCALES;

export function level(metric: Metric | Scale, value: number | null | undefined): Level {
  if (value == null || !Number.isFinite(value)) return 'none';
  const s: Scale = typeof metric === 'string' ? SCALES[metric] : metric;
  if (s.invert) return value <= s.bad ? 'bad' : value <= s.warn ? 'warn' : 'good';
  return value >= s.bad ? 'bad' : value >= s.warn ? 'warn' : 'good';
}

const COLOR: Record<Level, string> = {
  good: 'var(--good)',
  warn: 'var(--warn)',
  bad: 'var(--bad)',
  none: 'var(--label-3)',
};
const BG: Record<Level, string> = {
  good: 'var(--good-bg)',
  warn: 'var(--warn-bg)',
  bad: 'var(--bad-bg)',
  none: 'var(--fill-2, var(--bg-2))',
};

export const levelColor = (metric: Metric | Scale, value: number | null | undefined) => COLOR[level(metric, value)];
export const levelBg = (metric: Metric | Scale, value: number | null | undefined) => BG[level(metric, value)];
export const colorOf = (l: Level) => COLOR[l];
export const bgOf = (l: Level) => BG[l];

/** Worst of several levels (for a card's status dot). */
export function worst(...ls: Level[]): Level {
  return ls.includes('bad') ? 'bad' : ls.includes('warn') ? 'warn' : ls.includes('good') ? 'good' : 'none';
}

/** Short words for VoiceOver / captions. */
export const LEVEL_WORD: Record<Level, string> = { good: 'Normal', warn: 'High', bad: 'Critical', none: '' };
