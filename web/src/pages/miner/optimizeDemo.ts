// Demo states for the Optimize page against the mock agent (`?demo=results|bench|watch|intro`), so
// every state can be seen and screenshotted without waiting minutes. Only used when the transport is
// the mock; real agents always show real measurements.

import type { MinerStatus } from '$lib/types/miner';
import type { Goal } from './prefs.svelte';
import { sweepFor, type BenchPoint, type BenchResult, type WatchState } from './tune.svelte';

/** A plausible sweep around the live reading (hashrate saturates; power and heat fall off faster). */
export function demoResult(m: MinerStatus, coin: string, unit: string, baseline: number): BenchResult {
  const c = m.coins.find((x) => x.id === coin);
  const x0 = baseline <= 0 ? 1 : baseline / 24;
  const hf = (x: number) => (x <= 1 ? 1 - 0.9 * Math.pow(1 - x, 1.8) : 1 + 0.06 * (1 - Math.exp(-(x - 1) * 4)));
  const pf = (x: number) => 0.35 + 0.65 * Math.pow(x, 1.3);
  const h1 = (c?.hashrate ?? 28.4e6) / hf(x0);
  const p1 = (m.gpu.power_w ?? 118) / pf(x0);
  const extra = Math.max(0, (m.power_w ?? p1) - (m.gpu.power_w ?? p1));
  const t1 = (m.gpu.temp_c ?? 66) + (1 - pf(x0)) * 40;
  const jitter = [0.4, -0.6, 0.3, -0.2, 0.5, -0.3];
  const points: BenchPoint[] = sweepFor(baseline).map((i, k) => {
    const x = i <= 0 ? 1 : i / 24;
    const temp = Math.round((t1 - (1 - pf(x)) * 40 + jitter[k % 6]) * 10) / 10;
    return {
      intensity: i,
      hash: h1 * hf(x) * (1 + jitter[(k + 2) % 6] / 200),
      temp,
      power: Math.round(p1 * pf(x) + extra),
      fan: Math.round(Math.min(100, Math.max(0, (temp - 40) * 1.6))),
      hotspot: Math.round(temp + 11),
      throttled: false,
      samples: 13,
    };
  });
  const y = new Date();
  y.setDate(y.getDate() - 1);
  y.setHours(21, 14, 0, 0);
  return { coin, unit, at: y.getTime(), baseline, perfMode: 'balanced', powerLimit: m.gpu.power_limit_w, points, quick: false };
}

/** A watch that started 6½ minutes ago and is tracking slightly warmer than projected. */
export function demoWatch(r: BenchResult, coin: string, unit: string, goal: Goal, from: BenchPoint, to: BenchPoint): WatchState {
  const at = Date.now() - 390e3;
  const n = 52;
  return {
    coin,
    unit,
    goal,
    at,
    until: at + 600e3,
    settleUntil: at + 90e3,
    from: from.intensity,
    to: to.intensity,
    projected: { hash: to.hash, temp: to.temp, power: to.power },
    before: { hash: from.hash, temp: from.temp, power: from.power },
    sum: { hash: to.hash * 1.006 * n, temp: (to.temp + 1.4) * n, power: (to.power + 2) * n, n },
    outcome: 'watching',
  };
}
