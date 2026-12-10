// "Test 30 s" for an unsaved fan-curve draft: write the draft to the active mode, sample the live
// temperatures and fan speeds for 30 seconds, then put the saved curve back (custom curves are
// re-posted, BIOS defaults are restored with /perf/curves/reset) and report the peak temperature
// and the noise change versus the saved curve (fan affinity law: ΔdB ≈ 50·log10(rpm₁ / rpm₀)).
//
// Backend gap: the agent has no dedicated test endpoint, so if the page is closed mid-test the
// revert relies on `destroy()` firing. A `POST /perf/curves/test {cpu?, gpu?, mode, duration_s}`
// with agent-side auto-revert (and the sampled peaks in its response) would make this airtight.
import { api } from '$lib/core/api';
import { haptic } from '$lib/core/haptics';
import type { CurvePoint, FanId, PerfMode } from '$lib/types/system';
import { curveAt, rpmAt, toPairs, type RpmTable } from '../curve';
import type { WatchSample } from './watch.svelte.js';
import type { PerfStateX } from './types';

export const TEST_MS = 30_000;
const FLOOR = 300;

export type TestPhase = 'idle' | 'applying' | 'running' | 'reverting' | 'done';

export interface FanResult {
  fan: FanId;
  /** hottest reading during the test */
  peak: number | null;
  /** noise vs the saved curve at the same temperatures (negative = quieter) */
  db: number | null;
  /** true when the fan reported RPM (otherwise the BIOS table was used) */
  measured: boolean;
}
export interface TestResult {
  fans: FanResult[];
  stopped: boolean;
  /** false when putting the saved curve back failed */
  reverted: boolean;
}

interface Ctx {
  mode: PerfMode;
  fans: FanId[];
  draft: Partial<Record<FanId, CurvePoint[]>>;
  saved: Record<FanId, CurvePoint[] | null>;
  custom: Record<FanId, boolean>;
  rpm: Record<FanId, RpmTable>;
}

export class CurveTest {
  phase = $state<TestPhase>('idle');
  /** ms left in the running phase */
  left = $state(TEST_MS);
  live = $state<Partial<Record<FanId, number | null>>>({});
  result = $state<TestResult | null>(null);
  /** the fans under test */
  fans = $state<FanId[]>([]);
  #ctx: Ctx | null = null;
  #samples: WatchSample[] = [];
  #timer: ReturnType<typeof setInterval> | null = null;
  #end = 0;
  #stopped = false;

  #onState: (s: PerfStateX) => void;
  /** `onState` receives the PerfState returned by the agent after the revert */
  constructor(onState: (s: PerfStateX) => void) {
    this.#onState = onState;
  }

  get busy() {
    return this.phase === 'applying' || this.phase === 'running' || this.phase === 'reverting';
  }
  get progress() {
    return this.phase === 'running' ? 1 - this.left / TEST_MS : this.phase === 'reverting' ? 1 : 0;
  }

  async start(ctx: Ctx) {
    if (this.busy || !ctx.fans.length) return;
    this.#ctx = ctx;
    this.fans = [...ctx.fans];
    this.#samples = [];
    this.#stopped = false;
    this.result = null;
    this.live = {};
    this.left = TEST_MS;
    this.phase = 'applying';
    const body: Record<string, unknown> = { mode: ctx.mode };
    for (const f of ctx.fans) if (ctx.draft[f]) body[f] = toPairs(ctx.draft[f]!);
    try {
      await api.post<PerfStateX>('/perf/curves', body);
    } catch (e) {
      this.phase = 'idle';
      throw e;
    }
    // a destroy() while applying wins
    if (this.phase !== 'applying') return;
    this.phase = 'running';
    this.#end = Date.now() + TEST_MS;
    this.#timer = setInterval(() => {
      this.left = Math.max(0, this.#end - Date.now());
      if (this.left <= 0) void this.#finish();
    }, 250);
  }

  feed(s: WatchSample) {
    if (this.phase !== 'running') return;
    this.#samples.push(s);
    this.live = { cpu: s.cpu, gpu: s.gpu };
  }

  /** end early: revert now and report what was seen */
  stop() {
    if (this.phase !== 'running') return;
    this.#stopped = true;
    void this.#finish();
  }

  dismiss() {
    if (!this.busy) {
      this.phase = 'idle';
      this.result = null;
    }
  }

  /** page closing: put the saved curve back without waiting */
  destroy() {
    this.#clear();
    if (this.phase === 'applying' || this.phase === 'running') {
      this.phase = 'reverting';
      void this.#revert();
    }
  }

  #clear() {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  async #finish() {
    this.#clear();
    if (this.phase !== 'running') return;
    this.phase = 'reverting';
    const ok = await this.#revert();
    this.result = { fans: this.#summarise(), stopped: this.#stopped, reverted: ok };
    this.phase = 'done';
    haptic(ok ? 'success' : 'error');
  }

  async #revert(): Promise<boolean> {
    const c = this.#ctx;
    if (!c) return true;
    try {
      const body: Record<string, unknown> = { mode: c.mode };
      const reset: FanId[] = [];
      for (const f of c.fans) {
        if (c.custom[f] && c.saved[f]) body[f] = toPairs(c.saved[f]!);
        else reset.push(f);
      }
      let last: PerfStateX | null = null;
      if (Object.keys(body).length > 1) last = await api.post<PerfStateX>('/perf/curves', body);
      for (const f of reset) last = await api.post<PerfStateX>('/perf/curves/reset', { fan: f, mode: c.mode });
      if (last?.modes) this.#onState(last);
      return true;
    } catch {
      return false;
    }
  }

  #summarise(): FanResult[] {
    const c = this.#ctx!;
    // the fans need a few seconds to spin to the new duty: judge noise on the second half
    const tail = this.#samples.slice(Math.floor(this.#samples.length / 2));
    return c.fans.map((fan) => {
      const temps = this.#samples.map((s) => s[fan]).filter((t): t is number => t != null);
      const peak = temps.length ? Math.max(...temps) : null;
      const key = fan === 'cpu' ? 'cpu_rpm' : 'gpu_rpm';
      let db: number | null = null;
      let measured = false;
      const pairs = tail.filter((s) => s[fan] != null);
      if (pairs.length) {
        const avgT = pairs.reduce((a, s) => a + s[fan]!, 0) / pairs.length;
        const was = rpmAt(c.rpm[fan], curveAt(c.saved[fan], avgT));
        const rpms = pairs.map((s) => s[key]).filter((r): r is number => r != null && r > 0);
        const now = rpms.length ? rpms.reduce((a, r) => a + r, 0) / rpms.length : rpmAt(c.rpm[fan], curveAt(c.draft[fan], avgT));
        measured = rpms.length > 0;
        db = Math.round(50 * Math.log10(Math.max(FLOOR, now) / Math.max(FLOOR, was)) * 10) / 10;
      }
      return { fan, peak, db, measured };
    });
  }
}
