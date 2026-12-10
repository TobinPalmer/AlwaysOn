// Auto-tune for the Optimize page: a guided benchmark that sweeps BzMiner `gpu_intensity` through the
// real `PUT /miner/config` (the agent restarts the coin with the new launch args), measures hashrate,
// GPU temperature, power and fan speed from the live `miner` topic / `GET /miner`, and keeps the
// result on this device. Plus a "Watching results" check after applying a point, and a compact
// history digest for the AI.
//
//   bench.start(cfg, coin, unit)   agent-side sweep (POST /miner/benchmark, polled — the phone can lock);
//                                  falls back to a sweep driven from this page on older agents
//   bench.resume()                 re-attach to a sweep the agent is running (page open)
//   bench.cancel()                 stop and put the original intensity back
//   recommend(result, goal, econ)  pick the measured point for a goal
//   watch.begin({...})             compare projection vs actual over 10 min (30 s on the mock)
//
// The benchmark endpoints and power-limit sweeps need agent support — see the report (backend gaps).

import { api, ApiError } from '$lib/core/api';
import { on } from '$lib/core/live.svelte';
import { transport } from '$lib/core/transport';
import type { MinerConfig, MinerConfigSaved, MinerHistory, MinerStatus } from '$lib/types/miner';
import type { Goal } from './prefs.svelte';

// ------------------------------------------------------------------------------------------ types

export interface BenchPoint {
  intensity: number; // 0 = BzMiner default
  hash: number; // H/s (mean of samples)
  temp: number; // °C
  power: number; // W (miner + extra watts, as `MinerStatus.power_w`)
  fan: number | null; // %
  hotspot: number | null;
  throttled: boolean; // thermal guard stepped in during the measurement
  samples: number;
}

export interface BenchResult {
  coin: string;
  unit: string;
  at: number;
  baseline: number; // intensity before the run
  perfMode: string | null;
  powerLimit: number | null;
  points: BenchPoint[];
  quick: boolean;
  /** GPU driver the sweep ran on (agent field `gpu.driver_version`, backend gap) */
  driver?: string | null;
  /** measured by the agent (POST /miner/benchmark) rather than driven from this phone */
  agent?: boolean;
}

/** `MinerStatus.gpu.driver_version` — not in the typed API yet (backend gap), so read it loosely. */
export const driverOf = (m: MinerStatus | null | undefined): string | null => (m?.gpu as { driver_version?: string | null } | undefined)?.driver_version ?? null;

export interface Econ {
  /** USD/day per H/s at today's price */
  usdPerHash: number | null;
  /** USD per kWh */
  rate: number;
  /** thermal guard reduce threshold */
  reduceC: number;
}

// ------------------------------------------------------------------------------------------ storage

const BENCH_KEY = 'ao.miner.bench';
const WATCH_KEY = 'ao.miner.watch';

function read<T>(k: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(k) ?? 'null');
  } catch {
    return null;
  }
}
function write(k: string, v: unknown) {
  try {
    if (v == null) localStorage.removeItem(k);
    else localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* private mode */
  }
}

/** Mock agent → short steps so the whole flow can be tried (and screenshotted) in seconds. */
export const isQuick = () => transport().kind === 'mock';

// ------------------------------------------------------------------------------------------ helpers

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    const t = setTimeout(res, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      rej(new DOMException('Aborted', 'AbortError'));
    });
  });

const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);

/** Steps: BzMiner default first, then progressively lighter; always include the current setting. */
export function sweepFor(baseline: number): number[] {
  const s = [0, 22, 18, 14, 10];
  if (!s.includes(baseline)) s.push(baseline);
  return s.sort((a, b) => (a === 0 ? -1 : b === 0 ? 1 : b - a));
}

export function stepTiming(quick = isQuick()) {
  return quick ? { settle: 1500, measure: 4000, poll: 1000 } : { settle: 20000, measure: 40000, poll: 3000 };
}

/** Put one coin's intensity (re-reads the config so concurrent edits elsewhere aren't lost). */
export async function setIntensity(coin: string, intensity: number): Promise<MinerConfig> {
  const cfg = await api.get<MinerConfig>('/miner/config');
  if (!cfg.coins[coin]) throw new Error(`Unknown coin “${coin}”`);
  if (cfg.coins[coin].gpu_intensity === intensity) return cfg;
  cfg.coins[coin].gpu_intensity = intensity;
  return (await api.put<MinerConfigSaved>('/miner/config', cfg)).config;
}

interface Sample {
  ts: number;
  hash: number;
  temp: number;
  power: number;
  fan: number | null;
  hotspot: number | null;
  throttled: boolean;
}
function sampleOf(d: MinerStatus | undefined | null, coin: string): Sample | null {
  const c = d?.coins.find((x) => x.id === coin);
  if (!d || !c || c.state !== 'mining' || c.hashrate == null || d.gpu.temp_c == null) return null;
  const power = d.power_w ?? d.gpu.power_w ?? c.power_w;
  if (power == null) return null;
  return {
    ts: d.updated_ms || Date.now(),
    hash: c.hashrate,
    temp: d.gpu.temp_c,
    power,
    fan: d.gpu.fan_pct,
    hotspot: d.gpu.hotspot_c,
    throttled: (d.thermal_gpu?.level ?? 0) > 0 || d.thermal_gpu?.state === 'cooling',
  };
}

// ------------------------------------------------------------------------------------------ benchmark

export type BenchPhase = 'idle' | 'running' | 'done' | 'error' | 'cancelled';
export type BenchStage = 'applying' | 'settling' | 'measuring' | 'restoring';

/** GET /miner/benchmark (backend gap — see the report for the full shape). */
interface AgentJob {
  id?: string;
  state: 'idle' | 'running' | 'done' | 'error' | 'cancelled';
  coin?: string;
  unit?: string;
  steps?: number[];
  idx?: number;
  stage?: BenchStage;
  stage_started_ms?: number;
  stage_ends_ms?: number;
  started_ms?: number;
  finished_ms?: number | null;
  baseline?: number;
  perf_mode?: string | null;
  power_limit_w?: number | null;
  driver_version?: string | null;
  points?: { intensity: number; hashrate: number; temp_c: number; power_w: number; fan_pct: number | null; hotspot_c: number | null; throttled: boolean; samples: number }[];
  error?: string | null;
}

/** The agent doesn't have the endpoint (older build) → drive the sweep from the phone instead. */
const missing = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 405 || e.status === 501 || e.code === 'not_found' || e.code === 'unsupported');

const toPoints = (j: AgentJob): BenchPoint[] =>
  (j.points ?? []).map((p) => ({ intensity: p.intensity, hash: p.hashrate, temp: p.temp_c, power: p.power_w, fan: p.fan_pct, hotspot: p.hotspot_c, throttled: p.throttled, samples: p.samples }));

class Bench {
  phase = $state<BenchPhase>('idle');
  steps = $state<number[]>([]);
  idx = $state(0);
  stage = $state<BenchStage>('applying');
  stageStart = $state(0);
  stageEnd = $state(0);
  startedAt = $state(0);
  points = $state<BenchPoint[]>([]);
  live = $state.raw<MinerStatus | null>(null);
  error = $state<string | null>(null);
  coin = $state('');
  /** the sweep runs on the PC — safe to lock the phone or leave the page */
  agent = $state(false);
  result = $state<BenchResult | null>(read<BenchResult>(BENCH_KEY));
  #ctl: AbortController | null = null;
  #follow: ReturnType<typeof setTimeout> | undefined;
  #unit = '';
  #listeners = new Set<(r: BenchResult | null, phase: BenchPhase) => void>();

  get running() {
    return this.phase === 'running';
  }

  /** Called once when a run ends (done / error / cancelled) — for the toast + haptic. */
  onFinish(fn: (r: BenchResult | null, phase: BenchPhase) => void) {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }
  #finished(phase: BenchPhase) {
    for (const fn of this.#listeners) fn(this.result, phase);
  }

  /** Total expected duration (ms) — used for the "≈ 6 min" label and the ETA. */
  estimate(steps = this.steps.length || 5, quick = isQuick()) {
    const t = stepTiming(quick);
    return steps * (t.settle + t.measure + (quick ? 2500 : 15000));
  }

  save(r: BenchResult | null) {
    this.result = r;
    write(BENCH_KEY, r);
  }

  cancel() {
    if (this.agent && this.running) {
      clearTimeout(this.#follow);
      this.stage = 'restoring';
      api
        .del('/miner/benchmark')
        .catch(() => {})
        .finally(() => {
          this.phase = 'cancelled';
          this.#finished('cancelled');
        });
      return;
    }
    this.#ctl?.abort();
  }

  /** Re-attach to a sweep the agent is (or was) running — call when the page opens. */
  async resume() {
    if (this.running) return;
    try {
      const j = await api.get<AgentJob>('/miner/benchmark', { retries: 0 });
      if (j.state === 'running') {
        this.agent = true;
        this.#apply(j);
        this.phase = 'running';
        this.#poll();
      } else if (j.state === 'done' && j.finished_ms && j.points?.length && (!this.result || this.result.at < j.finished_ms)) {
        // finished while the app was closed
        this.#apply(j);
        this.#store(j);
        this.phase = 'done';
      }
    } catch {
      /* older agent or offline — nothing to resume */
    }
  }

  async start(cfg: MinerConfig, coin: string, unit: string, opts: { perfMode?: string | null; powerLimit?: number | null; seed?: BenchPoint[]; goal?: string; demoSkip?: number } = {}) {
    if (this.running) return;
    this.#unit = unit;
    Object.assign(this, { phase: 'running', steps: sweepFor(cfg.coins[coin]?.gpu_intensity ?? 0), idx: 0, points: [], error: null, coin, startedAt: Date.now(), stage: 'applying', stageStart: Date.now(), stageEnd: Date.now() + 2500 });
    try {
      await api.post<{ id: string }>('/miner/benchmark', { coin, goal: opts.goal, ...(opts.demoSkip ? { _demo_skip: opts.demoSkip } : {}) }, { retries: 0 });
      this.agent = true;
      await this.#pollOnce();
      this.#poll();
    } catch (e) {
      if (missing(e)) {
        this.agent = false;
        this.phase = 'idle';
        return this.#client(cfg, coin, unit, opts);
      }
      this.phase = 'error';
      this.error = (e as Error).message;
      this.#finished('error');
    }
  }

  #apply(j: AgentJob) {
    if (j.coin) this.coin = j.coin;
    if (j.unit) this.#unit = j.unit;
    if (j.steps) this.steps = j.steps;
    this.idx = Math.max(0, j.idx ?? 0);
    if (j.stage) this.stage = j.stage;
    if (j.stage_started_ms) this.stageStart = j.stage_started_ms;
    if (j.stage_ends_ms) this.stageEnd = j.stage_ends_ms;
    if (j.started_ms) this.startedAt = j.started_ms;
    this.points = toPoints(j);
  }

  #store(j: AgentJob) {
    this.save({ coin: j.coin ?? this.coin, unit: j.unit ?? this.#unit, at: j.finished_ms ?? Date.now(), baseline: j.baseline ?? 0, perfMode: j.perf_mode ?? null, powerLimit: j.power_limit_w ?? null, points: toPoints(j), quick: isQuick(), driver: j.driver_version ?? null, agent: true });
  }

  #fails = 0;
  async #pollOnce() {
    const j = await api.get<AgentJob>('/miner/benchmark', { retries: 0 });
    this.#fails = 0;
    if (!this.running) return;
    // live readout for the card while the PC sweeps (non-blocking)
    api.get<MinerStatus>('/miner', { retries: 0 }).then((d) => this.running && (this.live = d)).catch(() => {});
    this.#apply(j);
    if (j.state === 'running') return;
    clearTimeout(this.#follow);
    if (j.state === 'done') {
      this.#store(j);
      this.phase = 'done';
    } else if (j.state === 'cancelled' || j.state === 'idle') {
      this.phase = 'cancelled';
    } else {
      this.phase = 'error';
      this.error = j.error ?? 'The benchmark stopped on the PC';
    }
    this.#finished(this.phase);
  }

  /** Follow the agent's job. Timers pause while the phone is locked; the sweep doesn't — we catch up. */
  #poll() {
    clearTimeout(this.#follow);
    const every = isQuick() ? 1000 : 3000;
    const loop = () => {
      this.#follow = setTimeout(async () => {
        try {
          await this.#pollOnce();
        } catch {
          if (++this.#fails >= 20) {
            this.phase = 'error';
            this.error = 'Lost touch with the PC — the benchmark may still finish there. Open this page again to check.';
            this.#finished('error');
            return;
          }
        }
        if (this.running) loop();
      }, every);
    };
    loop();
    if (typeof document !== 'undefined' && !this.#vis) {
      this.#vis = true;
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && this.running && this.agent) this.#pollOnce().catch(() => {});
      });
    }
  }
  #vis = false;

  /** Fallback for agents without POST /miner/benchmark: drive the sweep from this page. */
  async #client(cfg: MinerConfig, coin: string, unit: string, opts: { perfMode?: string | null; powerLimit?: number | null; seed?: BenchPoint[] } = {}) {
    if (this.running) return;
    const ctl = (this.#ctl = new AbortController());
    const { signal } = ctl;
    const quick = isQuick();
    const t = stepTiming(quick);
    const baseline = cfg.coins[coin]?.gpu_intensity ?? 0;
    const steps = sweepFor(baseline);
    Object.assign(this, { phase: 'running', steps, idx: 0, points: [], error: null, coin, startedAt: Date.now() });
    const seed = opts.seed ?? [];
    this.points = seed.slice(0, steps.length - 1);

    let current = baseline;
    let samples: Sample[] = [];
    let measuring = false;
    const take = (d: MinerStatus | undefined) => {
      if (!d) return;
      this.live = d;
      if (!measuring) return;
      const s = sampleOf(d, coin);
      if (s && !samples.some((x) => x.ts === s.ts)) samples.push(s);
    };
    const off = on<MinerStatus>('miner', (d) => take(d));
    const poll = async () => take(await api.get<MinerStatus>('/miner', { signal }).catch(() => undefined));
    let lock: { release(): Promise<void> } | null = null;
    try {
      lock = (await (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen').catch(() => null)) ?? null;
    } catch {
      lock = null;
    }
    const stage = (s: BenchStage, ms: number) => {
      this.stage = s;
      this.stageStart = Date.now();
      this.stageEnd = Date.now() + ms;
    };

    try {
      for (let i = this.points.length; i < steps.length; i++) {
        this.idx = i;
        const target = steps[i];
        // 1. apply (the agent restarts the coin with the new --intensity)
        stage('applying', quick ? 2500 : 15000);
        if (target !== current) {
          await setIntensity(coin, target);
          current = target;
          await sleep(quick ? 400 : 1500, signal);
        }
        const deadline = Date.now() + (quick ? 20000 : 90000);
        for (;;) {
          await poll();
          const c = this.live?.coins.find((x) => x.id === coin);
          if (c?.state === 'mining' && c.hashrate != null) break;
          if (c && (c.state === 'failed' || c.state === 'stopped')) throw new Error(`${c.name} ${c.state === 'failed' ? 'failed' : 'stopped'} during the benchmark${c.error ? ` — ${c.error}` : ''}`);
          if (Date.now() > deadline) throw new Error('The miner didn’t come back after the restart');
          await sleep(t.poll, signal);
        }
        // 2. settle (clocks and temperature catch up)
        stage('settling', t.settle);
        await sleep(t.settle, signal);
        // 3. measure
        stage('measuring', t.measure);
        samples = [];
        measuring = true;
        const end = Date.now() + t.measure;
        while (Date.now() < end) {
          await poll();
          await sleep(Math.min(t.poll, Math.max(0, end - Date.now())), signal);
        }
        await poll();
        measuring = false;
        if (!samples.length) throw new Error('No readings came in — is the miner still running?');
        const pick = (f: (s: Sample) => number | null) => {
          const xs = samples.map(f).filter((v): v is number => v != null);
          return xs.length ? mean(xs) : null;
        };
        this.points = [
          ...this.points,
          {
            intensity: target,
            hash: pick((s) => s.hash)!,
            temp: Math.round(pick((s) => s.temp)! * 10) / 10,
            power: Math.round(pick((s) => s.power)!),
            fan: pick((s) => s.fan) != null ? Math.round(pick((s) => s.fan)!) : null,
            hotspot: pick((s) => s.hotspot) != null ? Math.round(pick((s) => s.hotspot)!) : null,
            throttled: samples.some((s) => s.throttled),
            samples: samples.length,
          },
        ];
      }
      this.save({ coin, unit, at: Date.now(), baseline, perfMode: opts.perfMode ?? null, powerLimit: opts.powerLimit ?? null, points: this.points, quick, driver: driverOf(this.live), agent: false });
      this.phase = 'done';
    } catch (e) {
      measuring = false;
      if (signal.aborted) this.phase = 'cancelled';
      else {
        this.phase = 'error';
        this.error = (e as Error).message;
      }
    } finally {
      off();
      lock?.release().catch(() => {});
      if (current !== baseline) {
        this.stage = 'restoring';
        try {
          await setIntensity(coin, baseline);
        } catch (e) {
          this.phase = 'error';
          this.error = `Couldn’t restore your previous setting: ${(e as Error).message}`;
        }
      }
      if (this.#ctl === ctl) this.#ctl = null;
      if (this.phase !== 'running') this.#finished(this.phase);
    }
  }
}

export const bench = new Bench();

// ------------------------------------------------------------------------------------------ analysis

export const netOf = (p: { hash: number; power: number }, e: Econ) => (e.usdPerHash ?? 0) * p.hash - (p.power * 24 * e.rate) / 1000;

/** Points nobody would pick (another is both cooler and faster) are dropped. Sorted coolest first. */
export function frontier(points: BenchPoint[]): BenchPoint[] {
  const s = [...points].sort((a, b) => a.temp - b.temp || b.hash - a.hash);
  const out: BenchPoint[] = [];
  for (const p of s) if (!out.length || p.hash > out[out.length - 1].hash) out.push(p);
  return out;
}

export function recommend(r: BenchResult, goal: Goal, e: Econ): BenchPoint | null {
  const all = r.points.filter((p) => p.hash > 0);
  if (!all.length) return null;
  const clean = all.filter((p) => !p.throttled);
  const pts = clean.length ? clean : all;
  const safe = pts.filter((p) => p.temp <= e.reduceC - 3);
  const pool = safe.length ? safe : pts;
  const best = (xs: BenchPoint[], score: (p: BenchPoint) => number) => xs.reduce((a, b) => (score(b) > score(a) + 1e-9 ? b : a));
  const maxH = Math.max(...pts.map((p) => p.hash));
  if (goal === 'profit') return best(pool, (p) => (e.usdPerHash ? netOf(p, e) : p.hash));
  if (goal === 'quiet') {
    const ok = pts.filter((p) => p.hash >= 0.7 * maxH);
    return best(ok.length ? ok : pts, (p) => -p.temp + p.hash / maxH / 100);
  }
  // balanced: the knee — furthest above the straight line from coolest to fastest
  const hs = pool.map((p) => p.hash);
  const ts = pool.map((p) => p.temp);
  const [h0, h1, t0, t1] = [Math.min(...hs), Math.max(...hs), Math.min(...ts), Math.max(...ts)];
  if (h1 - h0 < 1e-9 || t1 - t0 < 0.5) return best(pool, (p) => p.hash);
  return best(pool, (p) => (p.hash - h0) / (h1 - h0) - (p.temp - t0) / (t1 - t0) + p.hash / h1 / 1000);
}

/** The measured point at a given intensity (falls back to the nearest). */
export function pointAt(r: BenchResult, intensity: number): BenchPoint | null {
  if (!r.points.length) return null;
  return r.points.find((p) => p.intensity === intensity) ?? [...r.points].sort((a, b) => Math.abs((a.intensity || 24) - (intensity || 24)) - Math.abs((b.intensity || 24) - (intensity || 24)))[0];
}

/** "GPU load" in outcome terms: hashrate relative to BzMiner's default (100%). */
export function loadPct(r: BenchResult, p: BenchPoint): number {
  const ref = r.points.find((x) => x.intensity === 0)?.hash ?? Math.max(...r.points.map((x) => x.hash));
  return ref ? Math.round((p.hash / ref) * 100) : 100;
}
export const roundLoad = (v: number) => (v >= 99 ? 100 : Math.round(v / 5) * 5);

// ------------------------------------------------------------------------------------------ watching results

export interface Reading {
  hash: number;
  temp: number;
  power: number;
}
export interface WatchState {
  coin: string;
  unit: string;
  goal: Goal;
  at: number;
  until: number;
  settleUntil: number;
  from: number; // intensity before
  to: number;
  projected: Reading;
  before: Reading;
  sum: Reading & { n: number };
  outcome: 'watching' | 'kept' | 'reverted';
}

const DONE_TOL = { hash: 0.05, temp: 3, power: 0.08 };

class Watch {
  s = $state<WatchState | null>(read<WatchState>(WATCH_KEY));
  now = $state(Date.now());
  #off: (() => void) | null = null;
  #tick: ReturnType<typeof setInterval> | undefined;

  constructor() {
    if (this.s?.outcome === 'watching') queueMicrotask(() => this.#arm());
  }

  get active() {
    return !!this.s && this.s.outcome === 'watching';
  }
  get done() {
    return !!this.s && this.now >= this.s.until;
  }
  get progress() {
    if (!this.s) return 0;
    return Math.min(1, Math.max(0, (this.now - this.s.at) / (this.s.until - this.s.at)));
  }
  get actual(): Reading | null {
    const s = this.s;
    if (!s || !s.sum.n) return null;
    return { hash: s.sum.hash / s.sum.n, temp: s.sum.temp / s.sum.n, power: s.sum.power / s.sum.n };
  }
  /** per-metric verdict: within tolerance of the projection, better, or worse */
  verdict(k: keyof Reading): 'match' | 'better' | 'worse' | null {
    const a = this.actual;
    const s = this.s;
    if (!a || !s) return null;
    const d = a[k] - s.projected[k];
    const tol = k === 'temp' ? DONE_TOL.temp : DONE_TOL[k] * s.projected[k];
    if (Math.abs(d) <= tol) return 'match';
    const better = k === 'hash' ? d > 0 : d < 0;
    return better ? 'better' : 'worse';
  }

  begin(w: Omit<WatchState, 'at' | 'until' | 'settleUntil' | 'sum' | 'outcome'>) {
    const quick = isQuick();
    const at = Date.now();
    this.s = { ...w, at, until: at + (quick ? 30e3 : 10 * 60e3), settleUntil: at + (quick ? 4e3 : 90e3), sum: { hash: 0, temp: 0, power: 0, n: 0 }, outcome: 'watching' };
    this.#persist();
    this.#arm();
  }

  /** demo/screenshot helper: a watch that's already part-way through */
  seed(w: WatchState) {
    this.s = w;
    this.#persist();
    this.#arm();
  }

  finish(outcome: 'kept' | 'reverted') {
    if (!this.s) return;
    this.s = { ...this.s, outcome };
    this.#disarm();
    this.s = null;
    write(WATCH_KEY, null);
  }

  #persist() {
    write(WATCH_KEY, this.s);
  }

  #arm() {
    this.#disarm();
    const s = this.s;
    if (!s) return;
    this.now = Date.now();
    this.#tick = setInterval(() => {
      this.now = Date.now();
      if (this.done) {
        clearInterval(this.#tick);
        this.#off?.();
        this.#off = null;
        if (!this.s?.sum.n) this.#backfill();
      }
    }, 1000);
    if (Date.now() >= s.until) {
      if (!s.sum.n) this.#backfill();
      return;
    }
    let last = 0;
    this.#off = on<MinerStatus>('miner', (d) => {
      const cur = this.s;
      if (!cur || Date.now() < cur.settleUntil || Date.now() > cur.until) return;
      const x = sampleOf(d, cur.coin);
      if (!x || x.ts === last) return;
      last = x.ts;
      this.s = { ...cur, sum: { hash: cur.sum.hash + x.hash, temp: cur.sum.temp + x.temp, power: cur.sum.power + x.power, n: cur.sum.n + 1 } };
      this.#persist();
    });
  }

  #disarm() {
    clearInterval(this.#tick);
    this.#off?.();
    this.#off = null;
  }

  /** The page was closed during the window: read the actuals from /miner/history (30 s points). */
  async #backfill() {
    const s = this.s;
    if (!s) return;
    try {
      const h = await api.get<MinerHistory>('/miner/history', { query: { range: '1h' } });
      const pts = h.points.filter((p) => p.ts >= s.settleUntil && p.ts <= s.until && (p.hashrate?.[s.coin] ?? 0) > 0 && p.gpu_temp_c != null && p.power_w != null);
      if (!pts.length || this.s !== s) return;
      const sum = pts.reduce((a, p) => ({ hash: a.hash + (p.hashrate?.[s.coin] ?? 0), temp: a.temp + p.gpu_temp_c!, power: a.power + p.power_w!, n: a.n + 1 }), { hash: 0, temp: 0, power: 0, n: 0 });
      this.s = { ...s, sum };
      this.#persist();
    } catch {
      /* stays "no readings" */
    }
  }
}

export const watch = new Watch();

// ------------------------------------------------------------------------------------------ history digest (for the AI)

export interface HistoryDigest {
  days: number;
  mining_hours: number;
  avg_hashrate: number | null; // H/s
  avg_gpu_temp_c: number | null;
  peak_gpu_temp_c: number | null;
  peak_at: string | null;
  minutes_near_guard: number; // ≥ reduce_c − 2
  thermal_dips: number;
  hottest_hours: string | null; // e.g. "2–5 PM"
  avg_power_w: number | null;
  avg_net_daily_usd: number | null;
}

export function digestHistory(h: MinerHistory, coin: string, reduceC: number): HistoryDigest {
  const mined = h.points.filter((p) => (p.hashrate?.[coin] ?? 0) > 0);
  const step = h.step_s || 300;
  const temps = mined.map((p) => p.gpu_temp_c).filter((v): v is number => v != null);
  const near = mined.filter((p) => (p.gpu_temp_c ?? 0) >= reduceC - 2);
  let dips = 0;
  let inDip = false;
  for (const p of h.points) {
    const hot = (p.gpu_temp_c ?? 0) >= reduceC - 1;
    if (hot && !inDip) dips++;
    inDip = hot;
  }
  const byHour = new Map<number, number[]>();
  for (const p of mined) if (p.gpu_temp_c != null) byHour.set(new Date(p.ts).getHours(), [...(byHour.get(new Date(p.ts).getHours()) ?? []), p.gpu_temp_c]);
  const hourAvg = [...byHour.entries()].map(([hr, xs]) => [hr, mean(xs)] as const).sort((a, b) => b[1] - a[1]);
  let hottest: string | null = null;
  if (hourAvg.length >= 6) {
    const top = hourAvg[0][0];
    const fmt = (hr: number) => new Date(2000, 0, 1, hr).toLocaleTimeString([], { hour: 'numeric' });
    hottest = `${fmt(top)}–${fmt((top + 3) % 24)}`;
  }
  const peak = mined.reduce<(typeof mined)[number] | null>((a, p) => ((p.gpu_temp_c ?? -1) > (a?.gpu_temp_c ?? -1) ? p : a), null);
  const nz = (xs: (number | undefined)[]) => {
    const v = xs.filter((x): x is number => x != null);
    return v.length ? mean(v) : null;
  };
  return {
    days: Math.max(1, Math.round((h.to_ms - h.from_ms) / 86400e3)),
    mining_hours: Math.round((mined.length * step) / 360) / 10,
    avg_hashrate: nz(mined.map((p) => p.hashrate?.[coin])),
    avg_gpu_temp_c: temps.length ? Math.round(mean(temps)) : null,
    peak_gpu_temp_c: peak?.gpu_temp_c != null ? Math.round(peak.gpu_temp_c) : null,
    peak_at: peak ? new Date(peak.ts).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : null,
    minutes_near_guard: Math.round((near.length * step) / 60),
    thermal_dips: dips,
    hottest_hours: hottest,
    avg_power_w: nz(mined.map((p) => p.power_w)) != null ? Math.round(nz(mined.map((p) => p.power_w))!) : null,
    avg_net_daily_usd: nz(mined.map((p) => p.net_daily_usd)) != null ? Math.round(nz(mined.map((p) => p.net_daily_usd))! * 100) / 100 : null,
  };
}
