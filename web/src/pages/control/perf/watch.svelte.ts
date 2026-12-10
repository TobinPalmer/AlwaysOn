// Post-apply watch ("close the loop"): after a new fan curve is applied, keep an eye on the
// temperatures for 10 minutes while Performance is open. If a sensor runs hotter than the
// prediction allowed for (3 samples in a row), nudge the band around that temperature up 8 % and
// ask to keep it. The session survives reloads (sessionStorage) but not closing the tab.
import type { CurvePoint, FanId } from '$lib/types/system';
import { FAN_LABEL, nudgeRange, type Pair, toPairs, fromPairs } from '../curve';
import type { CurveLimits } from '$lib/types/system';

const KEY = 'ao.perf.watch';
export const WATCH_MS = 10 * 60_000;
const NUDGE = 8;

export interface WatchSample {
  cpu: number | null;
  gpu: number | null;
  hotspot: number | null;
}

interface Stored {
  start: number;
  mode: string;
  /** the curves that were applied */
  curves: Partial<Record<FanId, Pair[]>>;
  /** predicted steady-state peak °C per fan (null = no prediction) */
  predicted: Partial<Record<FanId, number | null>>;
  max: Record<FanId, number>;
  hotspotMax: number;
  nudge?: { fan: FanId; temp: number; sensor: string; t0: number; t1: number; before: Pair[]; after: Pair[]; decided?: boolean };
  finished?: boolean;
}

export type WatchApply = (fan: FanId, pts: CurvePoint[]) => Promise<boolean>;

export class PerfWatch {
  s = $state<Stored | null>(null);
  now = $state(Date.now());
  busy = $state(false);
  #streak: Record<string, number> = {};
  #apply: WatchApply;
  #limits: () => CurveLimits;
  #timer: ReturnType<typeof setInterval> | null = null;

  constructor(apply: WatchApply, limits: () => CurveLimits) {
    this.#apply = apply;
    this.#limits = limits;
    try {
      const raw = sessionStorage.getItem(KEY);
      const v = raw ? (JSON.parse(raw) as Stored) : null;
      // drop finished sessions that nobody looked at for a while
      if (v && Date.now() - v.start < WATCH_MS + 30 * 60_000) this.s = v;
    } catch {
      /* private mode */
    }
    if (this.s && !this.s.finished) this.#tick();
  }

  get active() {
    return !!this.s && !this.s.finished;
  }
  get left() {
    return this.s ? Math.max(0, WATCH_MS - (this.now - this.s.start)) : 0;
  }
  /** the nudge waiting for Keep / Revert */
  get ask() {
    const n = this.s?.nudge;
    return n && !n.decided ? n : null;
  }
  get message() {
    const n = this.ask;
    return n ? `${n.sensor} reached ${n.temp}°, so I nudged ${n.t0}–${n.t1}° up ${NUDGE}%. Keep?` : '';
  }

  start(mode: string, curves: Partial<Record<FanId, CurvePoint[]>>, predicted: Partial<Record<FanId, number | null>>) {
    const c: Partial<Record<FanId, Pair[]>> = {};
    for (const k of Object.keys(curves) as FanId[]) if (curves[k]) c[k] = toPairs(curves[k]!);
    this.s = { start: Date.now(), mode, curves: c, predicted, max: { cpu: 0, gpu: 0 }, hotspotMax: 0 };
    this.#streak = {};
    this.#save();
    this.#tick();
  }

  stop() {
    this.s = null;
    this.#save();
    this.#clear();
  }

  dismiss() {
    if (this.s?.finished) this.stop();
  }

  /** Feed one telemetry sample (called on every system tick while the page is open). */
  async feed(x: WatchSample, mode: string | null) {
    const s = this.s;
    if (!s || s.finished || this.busy) return;
    if (mode && mode !== s.mode) return this.stop(); // mode changed → the watched curve isn't active
    this.now = Date.now();
    if (x.cpu != null) s.max.cpu = Math.max(s.max.cpu, Math.round(x.cpu));
    if (x.gpu != null) s.max.gpu = Math.max(s.max.gpu, Math.round(x.gpu));
    if (x.hotspot != null) s.hotspotMax = Math.max(s.hotspotMax, Math.round(x.hotspot));
    if (this.now - s.start >= WATCH_MS) {
      s.finished = true;
      this.#save();
      this.#clear();
      return;
    }
    if (!s.nudge) {
      const hot = this.#check(x, s);
      if (hot) await this.#nudge(hot.fan, hot.temp, hot.sensor, hot.curveTemp);
    }
    this.#save();
  }

  #check(x: WatchSample, s: Stored) {
    const over = (key: string, cond: boolean) => (this.#streak[key] = cond ? (this.#streak[key] ?? 0) + 1 : 0) >= 3;
    for (const fan of ['gpu', 'cpu'] as FanId[]) {
      if (!s.curves[fan]) continue;
      const t = x[fan];
      if (t == null) continue;
      const pred = s.predicted[fan] ?? null;
      const limit = Math.min(fan === 'cpu' ? 92 : 86, Math.max(pred != null ? pred + 4 : 0, fan === 'cpu' ? 88 : 82));
      if (fan === 'gpu' && x.hotspot != null && over('hotspot', x.hotspot >= 92)) return { fan, temp: Math.round(x.hotspot), sensor: 'Hotspot', curveTemp: t };
      if (over(fan, t >= limit)) return { fan, temp: Math.round(t), sensor: `${FAN_LABEL[fan]}`, curveTemp: t };
    }
    return null;
  }

  async #nudge(fan: FanId, temp: number, sensor: string, curveTemp: number) {
    const s = this.s!;
    const before = fromPairs(s.curves[fan]!);
    // the 10° band just below where it's running hot (e.g. 81° → 70–80°)
    const t1 = Math.max(50, Math.min(100, Math.floor(curveTemp / 10) * 10));
    const t0 = t1 - 10;
    let after = nudgeRange(before, t0, t1, NUDGE, this.#limits());
    if (toPairs(after).every(([, p], i) => p === before[i].pct)) after = nudgeRange(before, t0 - 5, t1 + 5, NUDGE, this.#limits());
    this.busy = true;
    try {
      if (!(await this.#apply(fan, after))) return;
      s.nudge = { fan, temp, sensor, t0, t1, before: toPairs(before), after: toPairs(after) };
      s.curves[fan] = toPairs(after);
    } finally {
      this.busy = false;
    }
  }

  keep() {
    if (!this.s?.nudge) return;
    this.s.nudge.decided = true;
    this.#save();
  }

  async revert() {
    const n = this.s?.nudge;
    if (!n || this.busy) return;
    this.busy = true;
    try {
      if (await this.#apply(n.fan, fromPairs(n.before))) {
        n.decided = true;
        this.s!.curves[n.fan] = n.before;
        this.#save();
      }
    } finally {
      this.busy = false;
    }
  }

  #tick() {
    this.#clear();
    this.#timer = setInterval(() => (this.now = Date.now()), 1000);
  }
  #clear() {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
  destroy() {
    this.#clear();
  }
  #save() {
    try {
      if (this.s) sessionStorage.setItem(KEY, JSON.stringify(this.s));
      else sessionStorage.removeItem(KEY);
    } catch {
      /* ignore */
    }
  }
}
