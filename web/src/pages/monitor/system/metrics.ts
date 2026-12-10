// One colour, threshold and unit vocabulary for the System page (and anything that wants to match it).
//   CPU = accent · GPU = teal · Memory = green · NPU = magenta · disk read = violet · disk write = orange
// The teal/magenta/violet tokens are defined on :root by System.svelte (shared tokens requested in the
// report); each falls back to an existing token so nothing renders colourless elsewhere.

export type Res = 'cpu' | 'gpu' | 'mem' | 'npu';

export const COLOR: Record<Res | 'disk' | 'diskw', string> = {
  cpu: 'var(--accent)',
  gpu: 'var(--sys-gpu, var(--cool))',
  mem: 'var(--good)',
  npu: 'var(--sys-npu, var(--warn))',
  disk: 'var(--sys-disk, var(--accent))',
  // write needs its own hue: the old neutral grey read as "disabled" next to violet Read
  diskw: 'var(--sys-diskw, var(--warn))',
};

export const RES_LABEL: Record<Res, string> = { cpu: 'CPU', gpu: 'GPU', mem: 'Memory', npu: 'NPU' };

/** Temperature thresholds shared by the chart bands, sensor tiles and stats. */
export const TEMP_WARN = 80;
export const TEMP_HOT = 90;

export type Tone = 'normal' | 'warm' | 'hot';

export function tone(v: number | null | undefined, warn = TEMP_WARN, hot = TEMP_HOT): Tone {
  if (v == null || !Number.isFinite(v)) return 'normal';
  return v >= hot ? 'hot' : v >= warn ? 'warm' : 'normal';
}

/** Colour for a value's tone; `normal` returns the given colour (default: inherit). */
export function toneColor(t: Tone, normal = ''): string {
  return t === 'hot' ? 'var(--bad)' : t === 'warm' ? 'var(--warn)' : normal;
}

/** Thresholds per sensor kind (battery cells run cooler). */
export const LIMITS = {
  cpu: [TEMP_WARN, TEMP_HOT],
  gpu: [TEMP_WARN, TEMP_HOT],
  battery: [40, 45],
  ssd: [60, 70],
} as const;

const HAIR = '\u2009'; // thin space: a hairline read as "23w" next to the smaller unit

/**
 * Split "61°" / "42%" / "4.21 GHz" into number + unit. Symbol units (% °) hug the number at full
 * size; word units (GHz, W, GB, rpm) keep a hairline space and render a size smaller.
 */
export function splitUnit(v: string): { n: string; unit: string; word: boolean } | null {
  const m = /^(−?-?[\d.,]+)\s*(.*)$/.exec(v);
  if (!m) return null;
  const unit = m[2];
  return { n: m[1], unit, word: !!unit && !/^[%°]/.test(unit) };
}
export const hairline = HAIR;

/** Bytes per second → "1.2 MB/s" (disk throughput reads in bytes, unlike network bits). */
export function bps(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '–';
  const u = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  let i = 0;
  let v = n;
  while (v >= 1000 && i < u.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
}

/** Axis label for bytes/s (short). */
export function axisBps(n: number): string {
  if (n >= 1e9) return `${Math.round(n / 1e9)}G`;
  if (n >= 1e6) return `${Math.round(n / 1e6)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}K`;
  return `${Math.round(n)}`;
}

export const avg = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
export const finite = (v: (number | null | undefined)[]) => v.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));

/** x-axis label for the page-local 2 s buffers (snap.local). */
export function localLabel(i: number, n: number): string {
  const s = (n - 1 - i) * 2;
  return s === 0 ? 'now' : s < 60 ? `−${s} s` : `−${Math.round(s / 60)} min`;
}

/** Period caption for a local buffer of n samples. */
export function localPeriod(n: number): string {
  const s = Math.max(0, n - 1) * 2;
  return s < 60 ? `Last ${Math.max(2, s)} s` : `Last ${Math.round(s / 60)} min`;
}

/** "°C" for chart/stat temps. */
export const deg = (c: number | null | undefined) => (c == null ? '–' : `${Math.round(c)}°`);
