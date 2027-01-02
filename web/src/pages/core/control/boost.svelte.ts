// Fan Boost: run the fans on the "Full Speed" curve for a few minutes, then put the user's own curve
// back. Boost only ever ADDS cooling, so it is always within the fan-curve safety rules (8 points,
// rising temps, non-decreasing duty, ≥40 % from 80 °C, last point ≥50 %).
//
// Preferred path (macOS): POST /perf/fan-boost {minutes} → {active, until_ms, minutes},
// POST /perf/fan-boost/stop, GET /perf/fan-boost. The agent applies the curve to hardware only (not saved)
// and restores the stored/BIOS curve on expiry, on a mode change or on restart — so the phone can go away.
//
// Fallback for agents without it: write the curve with POST /perf/curves and restore it ourselves
// (POST /perf/curves with the old points, or /perf/curves/reset when the mode had no custom curve).
// The fallback ends early whenever the app is opened after the deadline.
import { api, ApiError } from '$lib/core/api';
import type { CurvePoint, PerfMode, PerfState } from '$lib/types/system';

type Pair = [number, number];
/** Same points as the Performance page's "Full Speed" preset. */
export const MAX_CURVE: Pair[] = [[20, 60], [30, 70], [40, 80], [50, 90], [60, 100], [70, 100], [80, 100], [90, 100]];

export interface BoostState {
  active: boolean;
  until_ms: number | null;
  minutes: number | null;
}

interface Fallback {
  until_ms: number;
  minutes: number;
  mode: PerfMode;
  cpu: CurvePoint[] | null;
  gpu: CurvePoint[] | null;
}

const KEY = 'ao.control.boost';
const toPairs = (p: CurvePoint[]) => p.map((x) => [x.temp, x.pct] as Pair);

class Boost {
  state = $state<BoostState>({ active: false, until_ms: null, minutes: null });
  busy = $state(false);
  /** agent lacks /perf/fan-boost → use the curve fallback */
  #legacy = false;
  #timer: ReturnType<typeof setTimeout> | undefined;

  get active() {
    return this.state.active && (!this.state.until_ms || this.state.until_ms > Date.now());
  }

  async refresh() {
    this.#legacy = false;
    this.#set({ active: false, until_ms: null, minutes: null });
    try {
      this.#set(await api.get<BoostState>('/perf/fan-boost', { retries: 0 }));
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 405)) {
        this.#legacy = true;
        const fb = this.#fallback();
        if (fb && fb.until_ms <= Date.now()) await this.#restore(fb).catch(() => {});
        else if (fb) this.#set({ active: true, until_ms: fb.until_ms, minutes: fb.minutes });
      }
    }
  }

  async start(minutes: number, perf: PerfState | undefined) {
    if (this.busy) return;
    this.busy = true;
    const prev = $state.snapshot(this.state);
    this.#set({ active: true, until_ms: Date.now() + minutes * 60_000, minutes });
    try {
      if (!this.#legacy) {
        try {
          this.#set(await api.post<BoostState>('/perf/fan-boost', { minutes }, { retries: 0 }));
          return;
        } catch (e) {
          if (!(e instanceof ApiError && (e.status === 404 || e.status === 405))) throw e;
          this.#legacy = true;
        }
      }
      const mode = perf?.curves?.mode ?? perf?.mode ?? 'balanced';
      const old = this.#fallback();
      const fb: Fallback = old ?? {
        until_ms: 0,
        minutes,
        mode,
        cpu: perf?.curves?.cpu.custom ? perf.curves.cpu.points : null,
        gpu: perf?.curves?.gpu.custom ? perf.curves.gpu.points : null,
      };
      fb.until_ms = Date.now() + minutes * 60_000;
      fb.minutes = minutes;
      await api.post('/perf/curves', { mode, cpu: MAX_CURVE, gpu: MAX_CURVE });
      localStorage.setItem(KEY, JSON.stringify(fb));
      this.#set({ active: true, until_ms: fb.until_ms, minutes });
    } catch (e) {
      this.#set(prev);
      throw e;
    } finally {
      this.busy = false;
    }
  }

  async stop() {
    if (this.busy) return;
    this.busy = true;
    const prev = $state.snapshot(this.state);
    this.#set({ active: false, until_ms: null, minutes: null });
    try {
      if (!this.#legacy) {
        try {
          this.#set(await api.post<BoostState>('/perf/fan-boost/stop', {}, { retries: 0 }));
          return;
        } catch (e) {
          if (!(e instanceof ApiError && (e.status === 404 || e.status === 405))) throw e;
          this.#legacy = true;
        }
      }
      const fb = this.#fallback();
      if (fb) await this.#restore(fb);
    } catch (e) {
      this.#set(prev);
      throw e;
    } finally {
      this.busy = false;
    }
  }

  #fallback(): Fallback | null {
    try {
      return JSON.parse(localStorage.getItem(KEY) || 'null') as Fallback | null;
    } catch {
      return null;
    }
  }
  async #restore(fb: Fallback) {
    if (fb.cpu || fb.gpu) {
      await api.post('/perf/curves', { mode: fb.mode, ...(fb.cpu ? { cpu: toPairs(fb.cpu) } : {}), ...(fb.gpu ? { gpu: toPairs(fb.gpu) } : {}) });
      if (!fb.cpu || !fb.gpu) await api.post('/perf/curves/reset', { mode: fb.mode, fan: fb.cpu ? 'gpu' : 'cpu' });
    } else {
      await api.post('/perf/curves/reset', { mode: fb.mode, fan: 'all' });
    }
    localStorage.removeItem(KEY);
    this.#set({ active: false, until_ms: null, minutes: null });
  }
  #set(s: BoostState) {
    this.state = { active: !!s.active, until_ms: s.until_ms ?? null, minutes: s.minutes ?? null };
    clearTimeout(this.#timer);
    if (this.state.active && this.state.until_ms) {
      const ms = this.state.until_ms - Date.now();
      this.#timer = setTimeout(() => (this.#legacy ? void this.stop().catch(() => {}) : void this.refresh()), Math.max(0, ms) + 500);
    }
  }
}

export const boost = new Boost();
