// Per-device preferences for the Miner pages (localStorage `ao.miner.prefs`).

import type { MinerHistoryRange } from '$lib/types/miner';

export type ChartRange = 'live' | '1h' | '24h' | '7d' | '30d';
export type Goal = 'profit' | 'balanced' | 'quiet';

interface Shape {
  range: ChartRange;
  historyRange: MinerHistoryRange;
  logCoin: string;
  logErrorsOnly: boolean;
  goal: Goal;
}
const KEY = 'ao.miner.prefs';
const DEFAULTS: Shape = { range: '1h', historyRange: '24h', logCoin: 'all', logErrorsOnly: false, goal: 'balanced' };

function load(): Shape {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

class MinerPrefs {
  #v = $state<Shape>(load());
  #save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.#v));
    } catch {
      /* private mode */
    }
  }
  #set<K extends keyof Shape>(k: K, v: Shape[K]) {
    this.#v = { ...this.#v, [k]: v };
    this.#save();
  }
  get range() {
    return this.#v.range;
  }
  set range(v) {
    this.#set('range', v);
  }
  get historyRange() {
    return this.#v.historyRange;
  }
  set historyRange(v) {
    this.#set('historyRange', v);
  }
  get logCoin() {
    return this.#v.logCoin;
  }
  set logCoin(v) {
    this.#set('logCoin', v);
  }
  get logErrorsOnly() {
    return this.#v.logErrorsOnly;
  }
  set logErrorsOnly(v) {
    this.#set('logErrorsOnly', v);
  }
  get goal() {
    return this.#v.goal;
  }
  set goal(v) {
    this.#set('goal', v);
  }
}

export const prefs = new MinerPrefs();

/** Last legacy-import result (the status API doesn't expose it; see report). */
const LEGACY_KEY = 'ao.miner.legacy';
export function legacyResult(): { mining_seconds: number | null; history_points: number; fields: number; at: number } | null {
  try {
    return JSON.parse(localStorage.getItem(LEGACY_KEY) ?? 'null');
  } catch {
    return null;
  }
}
export function saveLegacyResult(r: { mining_seconds: number | null; history_points: number; fields: number }) {
  try {
    localStorage.setItem(LEGACY_KEY, JSON.stringify({ ...r, at: Date.now() }));
  } catch {
    /* ignore */
  }
}
