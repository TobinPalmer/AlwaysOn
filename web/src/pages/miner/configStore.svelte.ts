// One shared `[miner]` config for Miner Settings and its Advanced sub-page, so a change made on one
// page is never overwritten by the other's stale copy (both PUT the full config). Changes apply
// immediately: mutate → coalesced PUT → rolled back on error.

import { api } from '$lib/core/api';
import { toast } from '$lib/core/toast.svelte.js';
import { haptic } from '$lib/core/haptics';
import type { MinerCoinConfig, MinerConfig, MinerConfigSaved, MinerRestartConfig } from '$lib/types/miner';

/** Time-of-use electricity rate (backend gap: `[miner] tou_rates = [{from, to, price}]`). */
export interface TouRate {
  from: string; // HH:MM
  to: string; // HH:MM (may wrap past midnight)
  price: number; // USD per kWh
}

/**
 * `MinerConfig` plus fields the UI already offers but the agent doesn't store yet (they round-trip
 * through the mock; a real agent ignores them — see the backend gaps in the report).
 */
export type MinerCoinConfigX = MinerCoinConfig & {
  /** Backup pool: switched to automatically when the main pool stays silent past
   *  `restart.disconnect_seconds`, with a push notification (backend gap: `coins.<id>.backup_pool`). */
  backup_pool?: string;
};

export type MinerConfigX = Omit<MinerConfig, 'restart' | 'coins' | 'rules'> & {
  coins: Record<string, MinerCoinConfigX>;
  rules: MinerConfig['rules'] & {
    /** Backend gap `[miner.rules.profit_floor]`: hold (hold_reason "not profitable: …") while the
     *  projected net $/day — gross at current prices minus power at the current TOU rate (tou.rs) —
     *  is below `min_usd_day`; resume once it's back above. */
    profit_floor?: { enabled: boolean; min_usd_day: number };
  };
  restart: MinerRestartConfig & {
    /** After giving up, retry once at lower intensity before stopping. */
    safe_fallback?: boolean;
    /** Push a notification with the Log Doctor diagnosis when the miner gives up. */
    notify_diagnosis?: boolean;
  };
  tou_rates?: TouRate[];
  /** GPU tuning applied live on the Windows host (backend gap: `[miner] gpu_oc`). null = driver default. */
  gpu_oc?: GpuOc;
};

/** Backend gap `[miner.gpu_oc]`: nvidia-smi -pl / --lock-gpu-clocks and an NVAPI memory offset, applied
 *  by the agent on the host (NVML writes fail inside WSL). Live — no miner restart. */
export interface GpuOc {
  power_limit_w: number | null;
  core_lock_mhz: number | null;
  mem_offset_mhz: number | null;
}

/** Laptop RTX 5080 limits used by the power-limit controls when the agent doesn't report a range. */
export const GPU_PL = { min: 60, max: 175, step: 5 } as const;

/** Set the GPU power limit (W, or null for the driver default) through the shared config store. */
export function setPowerLimit(w: number | null, delay = 500) {
  minerCfg.save((c) => {
    c.gpu_oc = { power_limit_w: null, core_lock_mhz: null, mem_offset_mhz: null, ...c.gpu_oc };
    c.gpu_oc.power_limit_w = w == null || w >= GPU_PL.max ? null : Math.round(w / GPU_PL.step) * GPU_PL.step;
  }, delay);
}

const NAMES: Record<string, string> = { prl: 'Pearl' };

class MinerConfigStore {
  cfg = $state<MinerConfigX | null>(null);
  err = $state<string | null>(null);
  saving = $state(false);
  justSaved = $state(false);
  #saved: MinerConfigX | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #pending = false;
  #loading: Promise<void> | null = null;

  get pending() {
    return this.#pending;
  }

  /** (Re)load from the agent unless an edit is still waiting to be saved. */
  load(): Promise<void> {
    if (this.#pending) return Promise.resolve();
    this.err = null;
    return (this.#loading ??= api
      .get<MinerConfigX>('/miner/config')
      .then((c) => {
        this.#saved = structuredClone(c);
        if (!this.#pending) this.cfg = c;
      })
      .catch((e) => {
        this.err = (e as Error).message;
      })
      .finally(() => (this.#loading = null)));
  }

  /** Mutate now; persist after `delay` ms (coalesces stepper bursts / typing). */
  save(mut: (c: MinerConfigX) => void, delay = 0) {
    if (!this.cfg) return;
    mut(this.cfg);
    this.#pending = true;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.flush(), delay);
  }

  async flush() {
    if (!this.cfg) return;
    this.#pending = false;
    const body = $state.snapshot(this.cfg) as MinerConfigX;
    this.saving = true;
    try {
      const r = await api.put<MinerConfigSaved>('/miner/config', body, { timeoutMs: body.cyberghost_on_start ? 95000 : 15000 });
      const next = r.config as MinerConfigX;
      this.#saved = structuredClone(next);
      if (!this.#pending) this.cfg = next;
      this.justSaved = true;
      setTimeout(() => (this.justSaved = false), 1400);
      if (r.restarted?.length) {
        toast.show(`Restarted ${r.restarted.map((id) => NAMES[id] ?? id.toUpperCase()).join(' and ')} with the new settings`, { icon: 'restart' });
      }
    } catch (e) {
      if (this.#saved) this.cfg = structuredClone(this.#saved);
      haptic('error');
      toast.error(e);
    } finally {
      this.saving = false;
    }
  }
}

export const minerCfg = new MinerConfigStore();
