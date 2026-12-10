// Demo states for the Optimize page against the mock agent (`?demo=results|bench|watch|intro|driver`),
// so every state can be seen and screenshotted without waiting minutes. Only used when the transport
// is the mock; real agents always show real measurements.

import type { MinerStatus } from '$lib/types/miner';
import type { Goal } from './prefs.svelte.js';
import { STOCK, sweepFor, type BenchPoint, type BenchResult, type Tune, type WatchState } from './tune.svelte.js';

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** The mock agent's model (lib/mock/ext/miner.ts: gpuFactor / gpuPowerRaw / ocFactors) for one
 *  configuration → [power factor (× 118 W), hashrate factor]. */
function physics(t: Tune, mode: string | null): [number, number] {
  const x = t.intensity <= 0 ? 1 : clamp(t.intensity / 24, 0.1, 1.4);
  let h = (x <= 1 ? 1 - 0.9 * Math.pow(1 - x, 1.8) : 1 + 0.06 * (1 - Math.exp(-(x - 1) * 4))) * (mode === 'turbo' ? 1.04 : mode === 'silent' ? 0.93 : 1);
  let p = (0.35 + 0.65 * Math.pow(x, 1.3)) * (mode === 'turbo' ? 1.12 : mode === 'silent' ? 0.88 : 1);
  if (t.core) {
    const r = clamp(t.core / 2100, 0.5, 1.1);
    p *= 0.55 + 0.45 * r * r;
    h *= 0.7 + 0.3 * r;
  }
  if (t.mem) {
    p *= 1 + t.mem / 40000;
    h *= 1 + t.mem / 60000;
  }
  const cap = t.pl ? clamp(t.pl, 60, 175) / 118 : Infinity;
  if (p > cap) {
    h *= Math.pow(cap / p, 0.35);
    p = cap;
  }
  return [p, h];
}

/** round to a step that keeps ~2–3 significant digits, so the demo reads the same in every shot */
const tidy = (v: number) => {
  const step = 0.5 * Math.pow(10, Math.floor(Math.log10(Math.max(1, v))) - 1);
  return Math.round(v / step) * step;
};

/** A plausible sweep around the live reading, using the mock's own physics (hashrate falls much
 *  slower than watts under a power cap). Base values are rounded so the chart is stable. */
export function demoResult(m: MinerStatus, coin: string, unit: string, base: Tune, perfMode: string | null): BenchResult {
  const c = m.coins.find((x) => x.id === coin);
  const [pNow, hNow] = physics(base, perfMode);
  const [pStock] = physics(STOCK, perfMode);
  const h1 = tidy((c?.hashrate ?? 28.4e6 * hNow) / hNow);
  const t1 = Math.round(((m.gpu.temp_c ?? 66) + (1 - pNow) * 40 - (1 - pStock) * 40) / 2) * 2;
  const extra = Math.max(0, Math.round(((m.power_w ?? 0) - (m.gpu.power_w ?? m.power_w ?? 0)) / 2) * 2);
  const jitter = [0.4, -0.6, 0.3, -0.2, 0.5, -0.3, 0.2, -0.4];
  const points: BenchPoint[] = sweepFor(base).map((t, k) => {
    const [p, h] = physics(t, perfMode);
    const temp = Math.round((t1 + (1 - pStock) * 40 - (1 - p) * 40 + jitter[k % 8]) * 10) / 10;
    return {
      ...t,
      hash: h1 * h * (1 + jitter[(k + 3) % 8] / 300),
      temp,
      power: Math.round(118 * p + extra),
      fan: Math.round(clamp((temp - 40) * 1.6, 0, 100)),
      hotspot: Math.round(temp + 11),
      throttled: false,
      samples: 13,
    };
  });
  const y = new Date();
  y.setDate(y.getDate() - 1);
  y.setHours(21, 14, 0, 0);
  return { coin, unit, at: y.getTime(), baseline: base.intensity, base, perfMode, powerLimit: m.gpu.power_limit_w, points, quick: false, driver: (m.gpu as { driver_version?: string | null }).driver_version ?? null };
}

/** A watch that started 6½ minutes ago and is tracking slightly warmer than projected. */
export function demoWatch(r: BenchResult, coin: string, unit: string, goal: Goal, from: BenchPoint, to: BenchPoint): WatchState {
  const at = Date.now() - 390e3;
  const n = 52;
  const tune = (p: BenchPoint): Tune => ({ intensity: p.intensity, pl: p.pl, core: p.core, mem: p.mem });
  return {
    coin,
    unit,
    goal,
    at,
    until: at + 600e3,
    settleUntil: at + 90e3,
    from: tune(from),
    to: tune(to),
    projected: { hash: to.hash, temp: to.temp, power: to.power },
    before: { hash: from.hash, temp: from.temp, power: from.power },
    sum: { hash: to.hash * 1.006 * n, temp: (to.temp + 1.4) * n, power: (to.power + 2) * n, n },
    outcome: 'watching',
  };
}
