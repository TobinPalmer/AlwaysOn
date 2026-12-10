// Mock: System page extras — downsampled long-range `/system/history` (the base mock only has the
// 2 s ring) — and the system AI answer.
// Helpers from $lib/mock/ext are only touched inside functions (ext.ts imports the monitor mock
// eagerly, so module-level use would hit the circular import).

import type { Body, MockRoute } from '$lib/mock/ext';
import type { HistPoint } from '$lib/types/system';
import { S } from '$lib/mock/sim';
import { round } from './shared';

type Pt = HistPoint & { disk_read: number; disk_write: number };

// Deterministic noise so the long-range chart doesn't reshuffle on every reload.
function noise(t: number, k: number) {
  const x = Math.sin(t * 12.9898 + k * 78.233) * 43758.5453;
  return x - Math.floor(x);
}
const smooth = (t: number, k: number, period: number) => {
  const a = Math.floor(t / period);
  const f = t / period - a;
  const e = f * f * (3 - 2 * f);
  return noise(a, k) * (1 - e) + noise(a + 1, k) * e;
};

/** A plausible minute-resolution sample for any time in the last week. */
function synth(ts: number): Pt {
  const d = new Date(ts);
  const h = d.getHours() + d.getMinutes() / 60;
  const m = ts / 60000;
  const night = h < 7.5 || h >= 23.5;
  const work = h >= 9 && h < 18.5;
  // The miner runs whenever the PC is idle (nights, and lunch) except a thermal pause around 04:10.
  const miner = (night || (h >= 12.5 && h < 13.4)) && !(h >= 4.1 && h < 4.17);
  const burst = smooth(m, 1, 9) > 0.78 ? 28 * smooth(m, 2, 3) : 0;
  const cpu = clamp((night ? 6 : work ? 18 : 11) + burst + smooth(m, 3, 4) * 8 + (miner ? 4 : 0), 2, 96);
  const gpu = miner ? 95 + smooth(m, 4, 3) * 4 : work ? 6 + smooth(m, 5, 6) * 14 : h >= 19 && h < 22 ? 30 + smooth(m, 6, 5) * 50 : 3;
  const cpuTemp = 44 + cpu * 0.42 + smooth(m, 7, 5) * 3;
  const gpuTemp = miner ? 66 + smooth(m, 8, 7) * 6 + (h >= 4 && h < 4.1 ? 11 : 0) : 42 + gpu * 0.32;
  const rx = (miner ? 0.25e6 : 0.6e6) + (smooth(m, 9, 2) > 0.85 ? 30e6 * smooth(m, 10, 1) : 0) + (work ? 1.2e6 : 0);
  const tx = (miner ? 0.06e6 : 0.12e6) + (smooth(m, 11, 3) > 0.9 ? 6e6 : 0);
  // Docked at the 80% limit; one unplugged stretch each evening.
  const unplugged = h >= 19.25 && h < 20.6;
  const battery = unplugged ? 80 - (h - 19.25) * 30 : h >= 20.6 && h < 21.6 ? Math.min(S.chargeLimit, 39.5 + (h - 20.6) * 45) : S.chargeLimit;
  return {
    ts,
    cpu: round(cpu),
    mem: round(44 + (work ? 12 : 4) + smooth(m, 12, 30) * 8),
    cpu_temp: round(cpuTemp),
    gpu: Math.round(gpu),
    gpu_temp: Math.round(gpuTemp),
    gpu_power: Math.round(miner ? 68 + smooth(m, 13, 4) * 6 : 6 + gpu * 0.8),
    rx_bps: Math.round(rx),
    tx_bps: Math.round(tx),
    battery: round(battery),
    battery_w: unplugged ? -round(18 + smooth(m, 14, 3) * 9) : battery < S.chargeLimit ? round(62 + smooth(m, 15, 2) * 8) : 0,
    disk_read: Math.round(smooth(m, 16, 2) > 0.8 ? 180e6 * smooth(m, 17, 1) : 0.4e6 + smooth(m, 18, 1) * 2e6),
    disk_write: Math.round(smooth(m, 19, 3) > 0.85 ? 90e6 * smooth(m, 20, 1) : 0.2e6 + smooth(m, 21, 1) * 1.2e6),
  };
}

function clamp(v: number, a: number, b: number) {
  return Math.max(a, Math.min(b, v));
}

/** GET /system/history?points=&since=&window_ms= — the agent's contract (window ≤ 24 h). The mock also
 *  serves up to 7 d so the Battery page can show its weekly view (backend gap, see the report). */
function history(q: URLSearchParams) {
  const points = clamp(Number(q.get('points') ?? 150) || 150, 1, 1500);
  const windowMs = clamp(Number(q.get('window_ms') ?? 600000) || 600000, 10000, 7 * 86400e3);
  const since = Number(q.get('since') ?? 0) || 0;
  const now = Date.now();
  const from = Math.max(now - windowMs, since);
  if (windowMs <= 600000) {
    const ring = (S.history as Pt[]).filter((p) => p.ts > from);
    const step = Math.max(1, Math.ceil(ring.length / points));
    const out: HistPoint[] = [];
    for (let i = 0; i < ring.length; i += step) {
      const g = ring.slice(i, i + step);
      const avg = (k: keyof Pt) => {
        const v = g.map((p) => p[k]).filter((x): x is number => typeof x === 'number');
        return v.length ? round(v.reduce((a, b) => a + b, 0) / v.length) : null;
      };
      out.push({ ...g.at(-1)!, cpu: avg('cpu') ?? 0, mem: avg('mem') ?? 0, gpu: avg('gpu'), cpu_temp: avg('cpu_temp'), gpu_temp: avg('gpu_temp') });
    }
    return { window_ms: windowMs, interval_ms: 2000 * step, points: out };
  }
  const interval = Math.max(60000, Math.ceil((now - from) / points / 60000) * 60000);
  const out: Pt[] = [];
  for (let t = from - (from % interval) + interval; t <= now - interval; t += interval) out.push(synth(t));
  // End on the live values so the chart meets the "now" sample.
  const live = S.history.at(-1);
  if (live) out.push({ ...synth(now), ...live, disk_read: out.at(-1)?.disk_read ?? 0, disk_write: out.at(-1)?.disk_write ?? 0, ts: now });
  return { window_ms: windowMs, interval_ms: interval, points: out };
}

export const routes: MockRoute[] = [['GET', /^\/system\/history$/, (_b, _m, q) => history(q)]];

export const ask: Record<string, (body: Body) => string> = {
  system: () =>
    `Your PC is **comfortably loaded**. CPU sits at ${Math.round(S.cpu)}% and ${Math.round(S.cpuTemp)}°C, well below the 95°C throttle point. The GPU is ${S.minerOn ? `pinned near ${Math.round(S.gpu)}% because the miner is running — that's expected` : 'idle'}, at ${Math.round(S.gpuTemp)}°C.\n\nMemory is ${Math.round(S.mem * 100)}% used with plenty available, and the C: drive has about 340 GB free. Nothing needs your attention.`,
};
