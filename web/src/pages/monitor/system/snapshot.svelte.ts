// The System page's single source of truth. One `system` topic subscription feeds the hero rings,
// the Processor/Graphics/Memory cards, the history chart and every sheet, so all numbers on the page
// tick together (no card reads its own poll). Values are rounded once here so the hero and the cards
// can never disagree by a rounding step.
//
//   snap.s            latest SysX sample (undefined until the first frame)
//   snap.cpu/gpu/...  rounded headline numbers
//   snap.hist         LiveHistory for the chosen range (5 min / 1 h / 24 h)
//   snap.local(id)    per-thread / per-sensor ring buffers since the page opened (≤ 5 min)
//   snap.attach()     call from a page $effect: subscribes, records, returns the cleanup

import { untrack } from 'svelte';
import { on, topic } from '$lib/core/live.svelte.js';
import type { MinerStatus } from '$lib/types/miner';
import type { NetworkStatus, PerfState } from '$lib/types/system';
import { LiveHistory, RANGES, type RangeKey } from '../history.svelte.js';
import { pref } from '../util';
import { sensorsOf } from './sensors';
import type { SysX } from './types';

const LOCAL_MAX = 150; // 5 min at 2 s

class SystemSnapshot {
  readonly #sys = topic<SysX>('system');
  readonly #perf = topic<PerfState>('perf');
  readonly #net = topic<NetworkStatus>('network');
  readonly #miner = topic<MinerStatus>('miner');
  readonly #rangePref = pref<RangeKey>('system.range', '5m');

  readonly hist = new LiveHistory(RANGES[this.#rangePref.get()]?.ms ?? RANGES['5m'].ms, 150);
  range = $state<RangeKey>(RANGES[this.#rangePref.get()] ? this.#rangePref.get() : '5m');

  /** ring buffers keyed `core:<i>`, `npu`, `sensor:<id>` */
  #local = $state.raw<Record<string, number[]>>({});
  #refs = 0;
  #off: (() => void) | null = null;

  get s(): SysX | undefined {
    return this.#sys.value;
  }
  get stale(): boolean {
    return this.#sys.stale;
  }
  get perf(): PerfState | undefined {
    return this.#perf.value;
  }
  get net(): NetworkStatus | undefined {
    return this.#net.value;
  }
  get miner(): MinerStatus | undefined {
    return this.#miner.value;
  }

  // ---------------------------------------------------------------- headline numbers (rounded once)
  get cpu(): number | null {
    const v = this.s?.cpu.usage;
    return v == null ? null : Math.round(v);
  }
  get gpu(): number | null {
    const v = this.s?.gpu[0]?.usage;
    return v == null ? null : Math.round(v);
  }
  get mem(): number | null {
    const v = this.s?.mem.percent;
    return v == null ? null : Math.round(v);
  }
  get npu(): number | null {
    const v = this.s?.npu?.usage;
    return v == null ? null : Math.round(v);
  }
  get cpuTemp(): number | null {
    const v = this.s?.cpu.temp_c;
    return v == null ? null : Math.round(v);
  }
  get gpuTemp(): number | null {
    const v = this.s?.gpu[0]?.temp_c;
    return v == null ? null : Math.round(v);
  }

  local(key: string): number[] {
    return this.#local[key] ?? [];
  }

  // ---------------------------------------------------------------- range
  async setRange(r: RangeKey) {
    this.range = r;
    this.#rangePref.set(r);
    await this.hist.setWindow(RANGES[r].ms);
  }

  // ---------------------------------------------------------------- lifecycle
  #record = (v: SysX) => {
    if (!v?.cpu) return;
    this.hist.push(v as never);
    const next: Record<string, number[]> = { ...this.#local };
    const add = (k: string, x: number | null | undefined) => {
      if (x == null || !Number.isFinite(x)) return;
      const a = next[k] ? next[k].slice(-(LOCAL_MAX - 1)) : [];
      a.push(x);
      next[k] = a;
    };
    v.cpu.per_core.forEach((c, i) => add(`core:${i}`, c));
    v.cpu.per_core_mhz?.forEach((c, i) => add(`mhz:${i}`, c));
    add('npu', v.npu?.usage);
    for (const x of sensorsOf(v)) add(`sensor:${x.id}`, x.value);
    this.#local = next;
  };

  attach(): () => void {
    if (this.#refs++ === 0) {
      this.#off = on<SysX>('system', (d, _ts, t) => {
        if (t === 'system') this.#record(d);
      });
      // untracked: called from a page $effect, and #record both reads and writes #local / history
      untrack(() => {
        const v = this.#sys.value;
        if (v) this.#record(v);
        this.hist.load();
      });
    }
    return () => {
      if (--this.#refs === 0) {
        this.#off?.();
        this.#off = null;
      }
    };
  }
}

export const snap = new SystemSnapshot();
