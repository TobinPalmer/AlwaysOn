// Monthly-goal planner: what the current mining schedule really earns per day (the miner only runs
// inside its "When to Mine" windows), and the smallest schedule extension that closes a shortfall —
// preferring the cheapest (off-peak, overnight) hours next to an existing window.

import type { MinerScheduleWindow } from '$lib/types/miner';
import { touRateAt, type Tou } from './data';
import { hmToMin, minToHm } from '../shared';

const SLOT = 30; // minutes
const N = 1440 / SLOT;
const DOW = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

export interface Economics {
  /** gross USD per 24 h of mining at the current hashrate */
  grossDay: number;
  /** miner's electrical draw (kW) */
  kw: number;
  standard: number;
  tou: Tou[];
}

const inWin = (w: MinerScheduleWindow, m: number) => {
  const a = hmToMin(w.start);
  const b = hmToMin(w.end);
  return a === b ? false : a < b ? m >= a && m < b : m >= a || m < b;
};
const dayShare = (w: MinerScheduleWindow) => (w.days.length ? w.days.filter((d) => DOW.includes(d)).length / 7 : 1);

/** Per 30-min slot: share of the week mining is allowed there (0–1). No rules → always. */
export function allowedShare(windows: MinerScheduleWindow[] | null): number[] {
  if (!windows?.length) return Array(N).fill(1);
  return Array.from({ length: N }, (_, s) => {
    const m = s * SLOT + SLOT / 2;
    let share = 0;
    for (const w of windows) if (inWin(w, m)) share = Math.max(share, dayShare(w));
    return share;
  });
}

/** Net USD earned by mining through slot `s` (half an hour). */
export const slotNet = (e: Economics, s: number) => e.grossDay / N - e.kw * (SLOT / 60) * touRateAt(e.tou, e.standard, s * SLOT + SLOT / 2);

/** Net USD per day the schedule allows, and the hours it covers. */
export function scheduledDay(e: Economics, windows: MinerScheduleWindow[] | null): { net: number; hours: number } {
  const share = allowedShare(windows);
  let net = 0;
  let hours = 0;
  for (let s = 0; s < N; s++) {
    net += share[s] * slotNet(e, s);
    hours += (share[s] * SLOT) / 60;
  }
  return { net, hours };
}

export interface Extension {
  index: number;
  before: MinerScheduleWindow;
  after: MinerScheduleWindow;
  /** added mining hours per day */
  hours: number;
  /** added net USD per day */
  perDay: number;
  /** most of the added time is between 10 PM and 7 AM */
  overnight: boolean;
  /** every added slot is at the cheapest rate (only meaningful with time-of-use rates) */
  offPeak: boolean;
  /** closes the whole shortfall */
  enough: boolean;
}

/**
 * Smallest extension of one window (later end or earlier start, 30-min steps) whose extra net per
 * day × `days` covers `shortfall`. When nothing covers it, the extension that earns the most.
 * Rules off (always mining) → null.
 */
export function planExtension(e: Economics, windows: MinerScheduleWindow[], shortfall: number, days: number): Extension | null {
  if (!windows.length || shortfall <= 0 || days <= 0) return null;
  const share = allowedShare(windows);
  const minRate = Math.min(e.standard, ...e.tou.map((r) => r.price));
  type Cand = Extension & { cost: number };
  const cands: Cand[] = [];
  windows.forEach((w, index) => {
    const a = hmToMin(w.start);
    const b = hmToMin(w.end);
    const len = ((b - a + 1440) % 1440) || 1440;
    const k = dayShare(w);
    for (const dir of ['end', 'start'] as const) {
      let perDay = 0;
      let night = 0;
      let cheap = true;
      for (let n = 1; n * SLOT + len < 1440; n++) {
        const m = dir === 'end' ? b + (n - 1) * SLOT : a - n * SLOT;
        const s = Math.floor((((m % 1440) + 1440) % 1440) / SLOT);
        if (share[s] >= k) break; // ran into time that's already mined
        const v = slotNet(e, s);
        if (v <= 0) break; // power costs more than it earns here
        perDay += v * (k - share[s]);
        const h = Math.floor(s / 2);
        if (h >= 22 || h < 7) night++;
        if (touRateAt(e.tou, e.standard, s * SLOT + SLOT / 2) > minRate + 1e-9) cheap = false;
        const after = { ...w, ...(dir === 'end' ? { end: minToHm(b + n * SLOT) } : { start: minToHm(a - n * SLOT) }) };
        const enough = perDay * days >= shortfall;
        cands.push({ index, before: w, after, hours: (n * SLOT) / 60, perDay, overnight: night * 2 > n, offPeak: cheap && e.tou.length > 0, enough, cost: n });
        if (enough) break;
      }
    }
  });
  if (!cands.length) return null;
  const ok = cands.filter((c) => c.enough);
  const best = ok.length
    ? ok.reduce((x, y) => (y.cost < x.cost || (y.cost === x.cost && y.perDay > x.perDay) ? y : x))
    : cands.reduce((x, y) => (y.perDay > x.perDay ? y : x));
  return best;
}

/** "2 h", "1½ h", "30 min" */
export function hoursText(h: number): string {
  if (h < 1) return `${Math.round(h * 60)} min`;
  const whole = Math.floor(h);
  return `${whole}${h - whole >= 0.5 ? '½' : ''} h`;
}
