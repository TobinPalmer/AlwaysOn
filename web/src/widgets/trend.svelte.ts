// Shared rolling system trend for Home widgets (System large, Network). Seeded once from
// GET /system/history, then extended from the live `system` topic by whichever widget is mounted
// (pushes are de-duplicated by sample ts). Module-level, so trends survive page pushes and every
// widget draws the same line.

import { api } from '$lib/core/api';
import type { HistPoint, SystemSample } from '$lib/types/system';

/** ~4 minutes at the agent's 2 s cadence */
const MAX = 120;

class Trend {
  points = $state.raw<HistPoint[]>([]);
  #seeded = false;

  /** Fetch recent history once per app session (silently ignored on failure). */
  seed() {
    if (this.#seeded) return;
    this.#seeded = true;
    api
      .get<{ points?: HistPoint[] }>('/system/history', { query: { points: MAX } })
      .then((r) => {
        const hist = (r?.points ?? []).filter((p) => p && typeof p.ts === 'number');
        if (!hist.length) return;
        const lastHist = hist[hist.length - 1].ts;
        this.points = [...hist, ...this.points.filter((p) => p.ts > lastHist)].slice(-MAX);
      })
      .catch(() => {
        this.#seeded = false;
      });
  }

  push(s: SystemSample) {
    const last = this.points.at(-1);
    if (last && s.ts <= last.ts) return;
    const g = s.gpu[0];
    const p: HistPoint = {
      ts: s.ts,
      cpu: s.cpu.usage,
      mem: s.mem.percent,
      cpu_temp: s.cpu.temp_c,
      gpu: g?.usage ?? null,
      gpu_temp: g?.temp_c ?? null,
      gpu_power: g?.power_w ?? null,
      rx_bps: s.net.rx_bps,
      tx_bps: s.net.tx_bps,
      battery: s.battery?.percent ?? null,
      battery_w: s.battery?.power_w ?? null,
    };
    this.points = [...this.points.slice(-(MAX - 1)), p];
  }

  /** last `n` values of one field (nulls dropped) */
  series(key: 'cpu' | 'mem' | 'gpu' | 'rx_bps' | 'tx_bps', n = MAX): number[] {
    const out: number[] = [];
    for (const p of this.points.slice(-n)) {
      const v = p[key];
      if (v != null && Number.isFinite(v)) out.push(v);
    }
    return out;
  }
}

export const trend = new Trend();
