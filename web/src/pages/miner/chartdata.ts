// Chart data shaping for the miner charts: bucket a series down to a fixed number of points while
// keeping "not mining" buckets as gaps (null) instead of averaging them into slopes, and turn the
// gaps into shaded x-regions. Shared by HashChart (home + History) and the History stacked charts
// so every chart in a stack has the same x grid and the same paused regions.

/** A shaded x-range on a MinerChart, as fractions (0..1) of the time domain. */
export interface XRegion {
  f0: number;
  f1: number;
  label?: string;
  /** a state transition: dashed edge at f0, caption kept visible even when the region is narrow */
  edge?: boolean;
  /** CSS colour for the hatch/edge/caption (default label-3), e.g. 'var(--warn)' for an app hold */
  tone?: string;
}

export interface Bucket {
  /** representative timestamp (middle sample) */
  t: number;
  /** raw index range [a, z) */
  a: number;
  z: number;
  /** at least half of the samples were mining */
  on: boolean;
}

/** Split `n` samples into at most `max` buckets; `on(i)` says whether sample i was mining. */
export function bucketize(times: number[], on: (i: number) => boolean, max: number): Bucket[] {
  const n = times.length;
  const out: Bucket[] = [];
  if (!n) return out;
  const count = Math.min(n, max);
  const size = n / count;
  for (let b = 0; b < count; b++) {
    const a = Math.floor(b * size);
    const z = Math.max(a + 1, Math.floor((b + 1) * size));
    let k = 0;
    for (let i = a; i < z; i++) if (on(i)) k++;
    out.push({ t: times[Math.floor((a + z - 1) / 2)], a, z, on: k * 2 >= z - a });
  }
  return out;
}

/**
 * Average `pick` per bucket. With `gapOff`, buckets that weren't mining become null (a gap) and
 * only mining samples are averaged in mining buckets (so a bucket straddling a pause doesn't sag).
 */
export function bucketValues(bs: Bucket[], pick: (i: number) => number | null | undefined, on: (i: number) => boolean, gapOff = true): (number | null)[] {
  return bs.map((b) => {
    if (gapOff && !b.on) return null;
    let s = 0;
    let k = 0;
    for (let i = b.a; i < b.z; i++) {
      if (gapOff && !on(i)) continue;
      const v = pick(i);
      if (v == null || !Number.isFinite(v)) continue;
      s += v;
      k++;
    }
    return k ? s / k : null;
  });
}

/** Fraction (0..1) of `t` within the domain of `times`. */
export function fracOf(times: number[], t: number): number {
  const t0 = times[0] ?? 0;
  const t1 = times[times.length - 1] ?? t0;
  return t1 > t0 ? Math.max(0, Math.min(1, (t - t0) / (t1 - t0))) : 0;
}

/** Runs of `true` in `mask` → x-regions (edges halfway between neighbouring points). */
export function regionsOf(mask: boolean[], times: number[], label?: string): XRegion[] {
  const out: XRegion[] = [];
  const n = mask.length;
  const mid = (i: number) => fracOf(times, (times[Math.max(0, Math.min(n - 1, i))] + times[Math.max(0, Math.min(n - 1, i + 1))]) / 2);
  for (let i = 0; i < n; i++) {
    if (!mask[i]) continue;
    let j = i;
    while (j + 1 < n && mask[j + 1]) j++;
    out.push({ f0: i === 0 ? 0 : mid(i - 1), f1: j === n - 1 ? 1 : mid(j), label });
    i = j;
  }
  return out;
}
