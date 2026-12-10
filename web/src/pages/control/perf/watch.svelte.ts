// Post-apply thermal watch ("close the loop"): after a new fan curve is applied, keep an eye on the
// temperatures for 10 minutes while Performance is open. If a sensor runs hotter than the
// prediction allowed for (3 samples in a row), put the curves that were active before the change
// back automatically and say so: a warning toast with "Apply Again", plus a system notification
// when the page is hidden and notifications are permitted. The session survives reloads
// (sessionStorage) but not closing the tab.
//
// Backend gap: a watch that keeps running with the app closed (and an iOS Live Activity for it)
// needs the agent to own the watch and push updates; see the Performance report.
import type { CurvePoint, FanId } from '$lib/types/system';
import { FAN_LABEL, type Pair, toPairs, fromPairs } from '../curve';

const KEY = 'ao.perf.watch';
export const WATCH_MS = 10 * 60_000;

export interface WatchSample {
  cpu: number | null;
  gpu: number | null;
  hotspot: number | null;
  /** live fan speeds (for the actual-vs-predicted noise readout) */
  cpu_rpm?: number | null;
  gpu_rpm?: number | null;
}

export interface Stored {
  start: number;
  mode: string;
  /** the curves that were applied */
  curves: Partial<Record<FanId, Pair[]>>;
  /** the curves active before the change (what an auto-revert puts back) */
  before: Partial<Record<FanId, Pair[]>>;
  /** predicted steady-state peak °C per fan (null = no prediction) */
  predicted: Partial<Record<FanId, number | null>>;
  max: Record<FanId, number>;
  hotspotMax: number;
  last?: WatchSample;
  reverted?: { sensor: string; temp: number; limit: number; at: number };
  finished?: boolean;
  /** predicted noise change in dB per fan at steady state (from the designer) */
  noise?: Partial<Record<FanId, number | null>>;
  /** temperature trace: [seconds since start, cpu °C, gpu °C] every sample (≤ ~300) */
  trace?: [number, number | null, number | null][];
}

/** Writes curves for the watched mode; resolves false on failure. */
export type WatchApply = (curves: Partial<Record<FanId, CurvePoint[]>>) => Promise<boolean>;
export type WatchNotify = (title: string, body: string) => void;

export class PerfWatch {
  s = $state<Stored | null>(null);
  now = $state(Date.now());
  busy = $state(false);
  #streak: Record<string, number> = {};
  #apply: WatchApply;
  #notify: WatchNotify;
  #timer: ReturnType<typeof setInterval> | null = null;

  constructor(apply: WatchApply, notify: WatchNotify) {
    this.#apply = apply;
    this.#notify = notify;
    try {
      const raw = sessionStorage.getItem(KEY);
      const v = raw ? (JSON.parse(raw) as Stored) : null;
      // drop finished sessions that nobody looked at for a while
      if (v && v.before && Date.now() - v.start < WATCH_MS + 30 * 60_000) this.s = v;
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
  get progress() {
    return this.s ? Math.min(1, (this.now - this.s.start) / WATCH_MS) : 0;
  }

  start(mode: string, curves: Partial<Record<FanId, CurvePoint[]>>, before: Partial<Record<FanId, CurvePoint[] | null>>, predicted: Partial<Record<FanId, number | null>>, noise?: Partial<Record<FanId, number | null>>) {
    const c: Partial<Record<FanId, Pair[]>> = {};
    const b: Partial<Record<FanId, Pair[]>> = {};
    for (const k of Object.keys(curves) as FanId[]) {
      if (!curves[k]) continue;
      c[k] = toPairs(curves[k]!);
      if (before[k]) b[k] = toPairs(before[k]!);
    }
    this.s = { start: Date.now(), mode, curves: c, before: b, predicted, noise, max: { cpu: 0, gpu: 0 }, hotspotMax: 0, trace: [] };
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
    s.last = x;
    const r1 = (v: number | null) => (v == null ? null : Math.round(v * 10) / 10);
    s.trace = [...(s.trace ?? []), [Math.round((this.now - s.start) / 1000), r1(x.cpu), r1(x.gpu)] as [number, number | null, number | null]].slice(-320);
    if (x.cpu != null) s.max.cpu = Math.max(s.max.cpu, Math.round(x.cpu));
    if (x.gpu != null) s.max.gpu = Math.max(s.max.gpu, Math.round(x.gpu));
    if (x.hotspot != null) s.hotspotMax = Math.max(s.hotspotMax, Math.round(x.hotspot));
    if (this.now - s.start >= WATCH_MS) {
      s.finished = true;
      this.#save();
      this.#clear();
      return;
    }
    const hot = this.#check(x, s);
    if (hot) await this.#revert(hot.sensor, hot.temp, hot.limit);
    this.#save();
  }

  /** the temperature a sensor may reach before the watch steps in */
  limitFor(fan: FanId): number {
    const pred = this.s?.predicted[fan] ?? null;
    return Math.min(fan === 'cpu' ? 92 : 86, Math.max(pred != null ? pred + 4 : 0, fan === 'cpu' ? 88 : 82));
  }

  #check(x: WatchSample, s: Stored) {
    const over = (key: string, cond: boolean) => (this.#streak[key] = cond ? (this.#streak[key] ?? 0) + 1 : 0) >= 3;
    for (const fan of ['gpu', 'cpu'] as FanId[]) {
      if (!s.curves[fan]) continue;
      const t = x[fan];
      if (t == null) continue;
      if (fan === 'gpu' && x.hotspot != null && over('hotspot', x.hotspot >= 92)) return { temp: Math.round(x.hotspot), sensor: 'GPU hotspot', limit: 92 };
      const limit = this.limitFor(fan);
      if (over(fan, t >= limit)) return { temp: Math.round(t), sensor: FAN_LABEL[fan], limit };
    }
    return null;
  }

  async #revert(sensor: string, temp: number, limit: number) {
    const s = this.s!;
    const back: Partial<Record<FanId, CurvePoint[]>> = {};
    for (const k of Object.keys(s.before) as FanId[]) if (s.before[k]) back[k] = fromPairs(s.before[k]!);
    this.busy = true;
    try {
      if (Object.keys(back).length && !(await this.#apply(back))) return;
      s.reverted = { sensor, temp, limit, at: Date.now() };
      s.finished = true;
      this.#clear();
      this.#save();
      this.#notify('Fan curve reverted', `${sensor} reached ${temp}°, above the ${limit}° the new curve was predicted to hold. Your previous curve is back.`);
    } finally {
      this.busy = false;
    }
  }

  /** One-tap revert by the user: put the curves from before the change back and end the watch. */
  async revertNow() {
    const s = this.s;
    if (!s || this.busy) return false;
    const back: Partial<Record<FanId, CurvePoint[]>> = {};
    for (const k of Object.keys(s.before) as FanId[]) if (s.before[k]) back[k] = fromPairs(s.before[k]!);
    this.busy = true;
    try {
      if (Object.keys(back).length && !(await this.#apply(back))) return false;
    } finally {
      this.busy = false;
    }
    this.stop();
    return true;
  }

  /** Re-apply the curve the watch reverted (user override) and watch again. */
  async reapply() {
    const s = this.s;
    if (!s?.reverted || this.busy) return false;
    const c: Partial<Record<FanId, CurvePoint[]>> = {};
    for (const k of Object.keys(s.curves) as FanId[]) if (s.curves[k]) c[k] = fromPairs(s.curves[k]!);
    this.busy = true;
    try {
      if (!(await this.#apply(c))) return false;
    } finally {
      this.busy = false;
    }
    const before: Partial<Record<FanId, CurvePoint[]>> = {};
    for (const k of Object.keys(s.before) as FanId[]) if (s.before[k]) before[k] = fromPairs(s.before[k]!);
    // allow 4° more this time: the user chose to keep it
    const pred = Object.fromEntries(Object.entries(s.predicted).map(([k, v]) => [k, v != null ? v + 4 : v]));
    this.start(s.mode, c, before, pred, s.noise);
    return true;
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

/** Toast-independent system notification (only when permitted; never prompts here). */
export async function systemNotify(title: string, body: string) {
  try {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const reg = await navigator.serviceWorker?.getRegistration?.();
    if (reg) await reg.showNotification(title, { body, tag: 'ao-perf-watch', icon: '/icons/icon-192.png' });
    else new Notification(title, { body, tag: 'ao-perf-watch' });
  } catch {
    /* not supported */
  }
}
