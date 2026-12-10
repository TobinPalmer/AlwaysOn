// Deterministic "When to Mine" suggestion from the last 30 days of miner history: find the time of day
// the miner keeps stopping inside its allowed windows (usually a game), and offer to carve that out
// of the schedule. No AI needed — the pattern is right there in the hashrate history.

import type { MinerHistory, MinerScheduleWindow } from '$lib/types/miner';
import { hmToMin, minToHm, totalHash } from './shared';

export interface RuleSuggestion {
  /** HH:MM, 30-min aligned */
  from: string;
  to: string;
  /** days (of `total`) the miner was off for most of that span */
  days: number;
  total: number;
  /** schedule after applying */
  windows: MinerScheduleWindow[];
  /** per 30-min slot (48, from midnight): share of days the miner was off there, 0–1 */
  profile: number[];
}

export const SLOTS = 1440 / 30;

/** Per-slot "mining allowed" mask (48 slots) for a schedule — any day, for the timeline preview. */
export function allowedMask(windows: MinerScheduleWindow[]): boolean[] {
  return Array.from({ length: SLOTS }, (_, s) => inWindows(windows, s * 30 + 15));
}

const SLOT = 30; // minutes
const N = 1440 / SLOT;
const DOW = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function inWindows(windows: MinerScheduleWindow[], min: number, day?: string): boolean {
  if (!windows.length) return true;
  return windows.some((w) => {
    if (day && w.days.length && !w.days.includes(day)) return false;
    const a = hmToMin(w.start);
    const b = hmToMin(w.end);
    return a <= b ? min >= a && min < b : min >= a || min < b;
  });
}

/** Remove [from, to) from every window (or from "any time" when there are none). */
export function carve(windows: MinerScheduleWindow[], from: string, to: string): MinerScheduleWindow[] {
  if (!windows.length) return [{ days: [], start: to, end: from }];
  const a = hmToMin(from);
  const b = hmToMin(to);
  const out: MinerScheduleWindow[] = [];
  for (const w of windows) {
    const s = hmToMin(w.start);
    let e = hmToMin(w.end);
    if (e <= s) e += 1440;
    let ga = a;
    let gb = b <= a ? b + 1440 : b;
    if (ga < s) {
      ga += 1440;
      gb += 1440;
    }
    if (ga >= s && gb <= e) {
      if (ga > s) out.push({ days: [...w.days], start: w.start, end: minToHm(ga) });
      if (gb < e) out.push({ days: [...w.days], start: minToHm(gb), end: w.end });
    } else out.push({ ...w, days: [...w.days] });
  }
  return out;
}

export function suggestWindow(h: MinerHistory, windows: MinerScheduleWindow[], now = Date.now()): RuleSuggestion | null {
  const today = new Date(now).toDateString();
  const days = new Map<string, { seen: boolean[]; on: boolean[]; dow: string; any: boolean }>();
  for (const p of h.points) {
    const d = new Date(p.ts);
    const key = d.toDateString();
    if (key === today) continue; // only complete days
    let r = days.get(key);
    if (!r) days.set(key, (r = { seen: Array(N).fill(false), on: Array(N).fill(false), dow: DOW[d.getDay()], any: false }));
    const s = Math.floor((d.getHours() * 60 + d.getMinutes()) / SLOT);
    r.seen[s] = true;
    if (totalHash(p) > 0) {
      r.on[s] = true;
      r.any = true;
    }
  }
  // days the PC was away entirely say nothing about habits
  const mined = [...days.values()].filter((d) => d.on.filter(Boolean).length >= 8);
  if (mined.length < 7) return null;

  const frac: number[] = [];
  const off: number[] = [];
  for (let s = 0; s < N; s++) {
    let n = 0;
    let o = 0;
    for (const d of mined) {
      if (!d.seen[s] || !inWindows(windows, s * SLOT + SLOT / 2, d.dow)) continue;
      n++;
      if (!d.on[s]) o++;
    }
    frac[s] = n >= 5 ? o / n : 0;
    off[s] = o;
  }
  // best run of ≥ 1 h where the miner was off on ≥ 30 % of days
  let best: { a: number; b: number; score: number } | null = null;
  for (let a = 0; a < N; a++) {
    if (frac[a] < 0.3) continue;
    let b = a;
    let score = 0;
    while (b < N && frac[b] >= 0.3) score += frac[b++];
    if (b - a >= 2 && (!best || score > best.score)) best = { a, b, score };
    a = b;
  }
  if (!best) return null;
  const mid = best.a + Math.floor((best.b - best.a) / 2);
  const from = minToHm(best.a * SLOT);
  const to = minToHm(best.b * SLOT);
  return { from, to, days: off[mid], total: mined.length, windows: carve(windows, from, to), profile: frac.map((f) => Math.round(f * 100) / 100) };
}
