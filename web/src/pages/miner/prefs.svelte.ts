// Per-device preferences for the Miner pages (localStorage `ao.miner.prefs`).

import type { MinerHistoryRange } from '$lib/types/miner';

/** The one chart range set shared by the home hashrate chart and the History page. */
export type ChartRange = 'live' | '1h' | '24h' | '7d' | '30d';
export type Goal = 'profit' | 'balanced' | 'quiet';

/** Segment options for every miner chart range picker (home chart + History). */
export const CHART_RANGES: { value: ChartRange; label: string }[] = [
  { value: 'live', label: 'Live' },
  { value: '1h', label: '1H' },
  { value: '24h', label: '24H' },
  { value: '7d', label: '7D' },
  { value: '30d', label: '30D' },
];

/** `GET /miner/history?range=` for a chart range ('live' = the last hour, with the live tail appended). */
export const historyRangeOf = (r: ChartRange): MinerHistoryRange => (r === 'live' ? '1h' : r);

/**
 * Deep-link `range` param → the nearest covering ChartRange (accepts the API's '6h' and loose
 * spellings like '1d', '90m', 'week', 'month'); null when it's not recognisable.
 */
export function chartRangeOf(p: string | undefined | null): ChartRange | null {
  const s = (p ?? '').trim().toLowerCase();
  if (!s) return null;
  if (CHART_RANGES.some((r) => r.value === s)) return s as ChartRange;
  const m = /^(\d+(?:\.\d+)?)\s*(m|min|h|hr|d|w|mo)?$/.exec(s);
  const word: Record<string, number> = { now: 0, hour: 1, day: 24, today: 24, week: 168, month: 720 };
  let hours: number | null = s in word ? word[s] : null;
  if (m) {
    const n = parseFloat(m[1]);
    const u = m[2] ?? 'h';
    hours = u === 'm' || u === 'min' ? n / 60 : u === 'd' ? n * 24 : u === 'w' ? n * 168 : u === 'mo' ? n * 720 : n;
  }
  if (hours == null) return null;
  if (hours <= 0.25) return 'live';
  // the nearest range that still covers the whole requested span ('6h' → '24h', '3d' → '7d')
  return hours <= 1 ? '1h' : hours <= 24 ? '24h' : hours <= 168 ? '7d' : '30d';
}

interface Shape {
  range: ChartRange;
  logCoin: string;
  logErrorsOnly: boolean;
  goal: Goal;
}
const KEY = 'ao.miner.prefs';
const DEFAULTS: Shape = { range: '1h', logCoin: 'all', logErrorsOnly: false, goal: 'balanced' };

function load(): Shape {
  try {
    // drop the retired per-page `historyRange` (History now shares `range` with the home chart)
    const { historyRange: _old, ...saved } = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Shape> & { historyRange?: unknown };
    const v = { ...DEFAULTS, ...saved };
    if (!CHART_RANGES.some((r) => r.value === v.range)) v.range = DEFAULTS.range;
    return v;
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
