// Rolling system history for charts: seeded from GET /system/history (10 min ring on the agent),
// then extended live from the `system` topic so charts move every 2 s without polling.

import { api } from '$lib/core/api';
import type { HistPoint, SystemSample } from '$lib/types/system';

export class LiveHistory {
  points = $state.raw<HistPoint[]>([]);
  loaded = $state(false);
  failed = $state(false);
  readonly max: number;

  constructor(max = 180) {
    this.max = max;
  }

  async load() {
    try {
      const r = await api.get<{ points?: HistPoint[] }>('/system/history', { query: { points: 150 } });
      const pts = (r?.points ?? []).filter((p) => p && typeof p.ts === 'number');
      const lastTs = pts.at(-1)?.ts ?? 0;
      this.points = [...pts, ...this.points.filter((p) => p.ts > lastTs)].slice(-this.max);
      this.failed = false;
    } catch {
      this.failed = true;
    } finally {
      this.loaded = true;
    }
  }

  push(s: SystemSample) {
    const last = this.points.at(-1);
    if (last && s.ts <= last.ts) return;
    const g = s.gpu?.[0];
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
    this.points = [...this.points, p].slice(-this.max);
  }

  /** x-axis label for point i: "now" at the right edge, "−8 min" elsewhere. */
  label = (i: number, n: number) => {
    const pts = this.points;
    if (i >= n - 1) return 'now';
    const p = pts[i];
    const last = pts.at(-1);
    if (!p || !last) return '';
    const s = Math.round((last.ts - p.ts) / 1000);
    return s < 60 ? `−${s} s` : `−${Math.round(s / 60)} min`;
  };
}
