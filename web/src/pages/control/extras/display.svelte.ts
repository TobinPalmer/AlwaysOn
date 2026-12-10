// Display state shared by the Display page and the Performance entry rows: the `display` topic
// (live) merged with GET /display (first paint / agents whose topic only carries `brightness`),
// optimistic mutations with rollback, and the MUX state from the `perf` topic.
import { topic } from '$lib/core/live.svelte.js';
import { api } from '$lib/core/api';
import { caps } from '$lib/core/session.svelte.js';
import type { GpuMode } from '$lib/types/system';
import type { DisplayConfig, DisplayMonitor, PerfLite } from './types';

export type MuxPos = 'hybrid' | 'direct';
export const MUX_LABEL: Record<MuxPos, string> = { hybrid: 'Hybrid', direct: 'dGPU Direct' };
export const RESTART_DELAY = 30;

/** Unknown caps (session not loaded yet) count as present so nothing flickers away. */
export const has = (c: string) => !caps.known || caps.has(c);

export const hzLabel = (hz: number) => `${hz} Hz`;
export const pctLabel = (v: number) => `${Math.round(v * 100)}%`;

/** Internal panel id used when the agent only reports a single `brightness`. */
export const BASIC_ID = 'internal';

export class DisplayCtl {
  live = topic<DisplayConfig>('display');
  perf = topic<PerfLite>('perf');
  fetched = $state.raw<DisplayConfig | null>(null);
  error = $state<string | null>(null);
  loading = $state(false);

  /** merged config (null while loading) */
  cfg = $derived.by<DisplayConfig | null>(() => {
    const l = this.live.value;
    const f = this.fetched;
    if (!l) return f;
    if (!f || l.monitors) return l;
    // topic only carries brightness (shipping agents): take monitors from GET, brightness from live
    return {
      ...f,
      brightness: l.brightness,
      monitors: f.monitors?.map((m) => (m.internal && m.brightness_via === 'wmi' ? { ...m, brightness: l.brightness } : m)),
    };
  });

  /** true when the agent only knows the single WMI brightness (no per-monitor data) */
  basic = $derived(!!this.cfg && !this.cfg.monitors);

  monitors = $derived.by<DisplayMonitor[]>(() => {
    const c = this.cfg;
    if (!c) return [];
    if (c.monitors) return [...c.monitors].sort((a, b) => Number(b.internal) - Number(a.internal) || Number(b.primary) - Number(a.primary));
    if (c.brightness == null) return [];
    return [
      { id: BASIC_ID, name: 'Built-in Display', internal: true, primary: true, width: 0, height: 0, size_in: null, panel: null, brightness: c.brightness, brightness_via: 'wmi', hz: 0, modes: [], vrr: null, hdr_supported: false, hdr: false, auto_hz: null },
    ];
  });

  internal = $derived(this.monitors.find((m) => m.internal) ?? null);
  stale = $derived(this.live.value ? this.live.stale : false);

  async load() {
    this.loading = true;
    try {
      this.fetched = await api.get<DisplayConfig>('/display', { timeoutMs: 8000 });
      this.error = null;
    } catch (e) {
      this.error = (e as Error).message || 'Couldn’t reach the PC';
    } finally {
      this.loading = false;
    }
  }

  /** Apply a change to both the live frame and the fetched copy (optimistic UI / server replies). */
  mutate(fn: (c: DisplayConfig) => DisplayConfig) {
    this.live.patch(fn);
    if (this.fetched) this.fetched = fn(this.fetched);
  }
  /** Replace the stored config with a full server reply (keeps whichever side had monitors). */
  accept(r: DisplayConfig | null | undefined) {
    if (!r || typeof r !== 'object' || !('brightness' in r)) return;
    this.live.patch(() => r);
    this.fetched = r;
  }
  patchMonitor(id: string, p: Partial<DisplayMonitor>) {
    this.mutate((c) => ({
      ...c,
      brightness: p.brightness !== undefined && (id === BASIC_ID || c.monitors?.find((m) => m.id === id)?.internal) ? p.brightness : c.brightness,
      monitors: c.monitors?.map((m) => (m.id === id ? { ...m, ...p } : m)),
    }));
  }

  monitor(id: string) {
    return this.monitors.find((m) => m.id === id) ?? null;
  }

  // ---------------------------------------------------------------- mutations (optimistic; throw after rollback)

  async setBrightness(m: DisplayMonitor, value: number) {
    const prev = m.brightness;
    this.patchMonitor(m.id, { brightness: value });
    try {
      await this.postBrightness(m, value);
    } catch (e) {
      this.patchMonitor(m.id, { brightness: prev });
      throw e;
    }
  }
  async setRefresh(m: DisplayMonitor, hz: number) {
    const prev = m.hz;
    if (hz === prev) return;
    this.patchMonitor(m.id, { hz });
    try {
      this.accept(await api.post<DisplayConfig>('/display/refresh', { monitor: m.id, hz }, { timeoutMs: 15000 }));
    } catch (e) {
      this.patchMonitor(m.id, { hz: prev });
      throw e;
    }
  }
  async setHdr(m: DisplayMonitor, on: boolean) {
    const prev = m.hdr;
    if (on === prev) return;
    this.patchMonitor(m.id, { hdr: on });
    try {
      this.accept(await api.post<DisplayConfig>('/display/hdr', { monitor: m.id, on }, { timeoutMs: 15000 }));
    } catch (e) {
      this.patchMonitor(m.id, { hdr: prev });
      throw e;
    }
  }
  async setAutoHz(m: DisplayMonitor, enabled: boolean) {
    const prev = m.auto_hz;
    if (enabled === prev) return;
    this.patchMonitor(m.id, { auto_hz: enabled });
    try {
      this.accept(await api.post<DisplayConfig>('/display/auto-refresh', { monitor: m.id, enabled }));
    } catch (e) {
      this.patchMonitor(m.id, { auto_hz: prev });
      throw e;
    }
  }
  async setOptimus(enabled: boolean) {
    const prev = this.cfg?.advanced_optimus ?? null;
    if (!prev) return;
    this.mutate((c) => ({ ...c, advanced_optimus: { supported: true, enabled } }));
    try {
      this.accept(await api.post<DisplayConfig>('/display/advanced-optimus', { enabled }));
    } catch (e) {
      this.mutate((c) => ({ ...c, advanced_optimus: prev }));
      throw e;
    }
  }

  // ---------------------------------------------------------------- MUX (Ultimate = dGPU direct; via /perf/gpu-mode)

  gpu = $derived(this.perf.value?.gpu_mode ?? null);
  pending = $derived(this.perf.value?.gpu_mode_pending ?? null);
  muxSupported = $derived(has('gpu_mux') && !!this.perf.value?.gpu_mode_supported);
  /** what the panel is wired to now */
  muxNow = $derived<MuxPos | null>(this.gpu == null ? null : this.gpu === 'ultimate' ? 'direct' : 'hybrid');
  /** what it will be after the next restart */
  muxNext = $derived<MuxPos | null>(this.pending ? (this.pending === 'ultimate' ? 'direct' : 'hybrid') : this.muxNow);

  /** Queue a MUX flip for the next restart (or cancel a queued one by picking the current side). */
  async setMux(pos: MuxPos) {
    const mode = this.gpu;
    if (!mode || pos === this.muxNext) return;
    const prevPending = this.pending;
    const cancel = pos === this.muxNow;
    const to: GpuMode = cancel ? mode : pos === 'direct' ? 'ultimate' : 'standard';
    this.perf.patch((p) => ({ ...p, gpu_mode_pending: cancel ? null : to }));
    try {
      const r = await api.post<PerfLite>('/perf/gpu-mode', cancel ? { mode } : { mode: to, on_restart: true }, { timeoutMs: 30000 });
      if (r?.modes) this.perf.patch(() => r);
      return cancel ? 'cancelled' : 'queued';
    } catch (e) {
      this.perf.patch((p) => ({ ...p, gpu_mode_pending: prevPending }));
      throw e;
    }
  }

  /** brightness: the shipping endpoint for the internal panel; `monitor` (DDC/CI) for externals */
  postBrightness(m: DisplayMonitor, value: number) {
    const body: Record<string, unknown> = { value: Math.round(value * 100) / 100 };
    if (!this.basic) body.monitor = m.id;
    return api.post<{ ok: boolean; brightness: number }>('/display/brightness', body);
  }
}
