// Rolling system history for charts: seeded from GET /system/history, then extended live from the
// `system` topic so charts move every 2 s without polling.
//
// The agent keeps a 2 s ring for the last 10 min and per-minute averages for 24 h; `window_ms` picks
// which (≤ 600000 → ring). For long windows live samples are only appended once a full
// `interval_ms` has passed since the last point, so the chart keeps the server's spacing.

import { api } from '$lib/core/api';
import type { HistPoint, SystemSample } from '$lib/types/system';

/** HistPoint plus the disk throughput fields the agent sends (not yet in the shared type). */
export type HistPointX = HistPoint & { disk_read?: number | null; disk_write?: number | null; npu?: number | null };

export const RANGES = {
  '5m': { ms: 5 * 60e3, label: '5 min', title: 'Last 5 minutes' },
  '1h': { ms: 3600e3, label: '1 h', title: 'Last hour' },
  '24h': { ms: 86400e3, label: '24 h', title: 'Last 24 hours' },
} as const;
export type RangeKey = keyof typeof RANGES;

export class LiveHistory {
  points = $state.raw<HistPointX[]>([]);
  loaded = $state(false);
  failed = $state(false);
  loading = $state(false);
  /** Window shown, ms. */
  windowMs = $state(5 * 60e3);
  /** Mean spacing of points as reported by the agent (2 s for the ring). */
  intervalMs = $state(2000);
  readonly maxPoints: number;
  #seq = 0;

  constructor(windowMs = 5 * 60e3, maxPoints = 150) {
    this.windowMs = windowMs;
    this.maxPoints = maxPoints;
  }

  /** Switch the window (reloads from the agent). */
  async setWindow(ms: number) {
    if (ms === this.windowMs && this.loaded) return;
    this.windowMs = ms;
    await this.load();
  }

  async load() {
    const seq = ++this.#seq;
    this.loading = true;
    try {
      const r = await api.get<{ points?: HistPointX[]; interval_ms?: number }>('/system/history', {
        query: { points: this.maxPoints, window_ms: this.windowMs },
      });
      if (seq !== this.#seq) return;
      const pts = (r?.points ?? []).filter((p) => p && typeof p.ts === 'number');
      const cutoff = Date.now() - this.windowMs;
      this.intervalMs = r?.interval_ms ?? (this.windowMs <= 600e3 ? 2000 : this.windowMs / this.maxPoints);
      this.points = pts.filter((p) => p.ts >= cutoff);
      this.failed = false;
    } catch {
      if (seq === this.#seq) this.failed = true;
    } finally {
      if (seq === this.#seq) {
        this.loaded = true;
        this.loading = false;
      }
    }
  }

  push(s: SystemSample) {
    const last = this.points.at(-1);
    if (last && s.ts <= last.ts) return;
    // Long windows: keep the server's spacing (a 2 s sample would squash a 24 h chart's right edge).
    if (last && this.windowMs > 600e3 && s.ts - last.ts < this.intervalMs * 0.9) return;
    const g = s.gpu?.[0];
    const x = s as SystemSample & { disk_io?: { read_bytes_s?: number; write_bytes_s?: number } | null; npu?: { usage?: number | null } | null };
    const io = x.disk_io;
    const p: HistPointX = {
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
      disk_read: io?.read_bytes_s ?? null,
      disk_write: io?.write_bytes_s ?? null,
      npu: x.npu?.usage ?? null,
    };
    const cutoff = s.ts - this.windowMs;
    this.points = [...this.points, p].filter((x) => x.ts >= cutoff).slice(-Math.max(this.maxPoints, 160));
  }

  /** x-axis label for point i: "now" at the right edge, "−8 min" / "−6 h" elsewhere. */
  label = (i: number, n: number) => {
    const pts = this.points;
    if (i >= n - 1) return 'now';
    const p = pts[i];
    const last = pts.at(-1);
    if (!p || !last) return '';
    const s = Math.round((last.ts - p.ts) / 1000);
    if (s < 60) return `−${s} s`;
    if (s < 3600) return `−${Math.round(s / 60)} min`;
    return `−${Math.round(s / 3600)} h`;
  };
}
