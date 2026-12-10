// Deterministic "When to Mine" suggestion from the last 30 days of miner history (no AI — so the card
// carries a neutral glyph, never the Gemini sparkle). It looks only at *unexplained* stops inside the
// allowed windows: buckets where a rule was already holding the miner (an app in Pause For These Apps,
// thermal, battery, schedule — the point's `hold`) are left out, since those are handled. Then it
// suggests the right lever: when one foreground app accounts for the stops (`fg_app`), add it to
// Pause For These Apps (pauses only while it runs); otherwise carve the span out of the schedule.
// Either way the cost — the mining it would have given up over those 30 days — is part of the result.
//
// `hold` / `fg_app` on history points are proposed agent fields (backend gap); without them every
// stop counts as unexplained and no app is detected (the old behaviour).

import type { MinerHistory, MinerHistoryPoint, MinerScheduleWindow } from '$lib/types/miner';
import { hmToMin, minToHm, totalHash } from './shared';

export type RulePoint = MinerHistoryPoint & { hold?: string | null; fg_app?: string | null };

export interface RuleSuggestion {
  /** 'app': add `exe` to Pause For These Apps; 'window': carve from–to out of the schedule */
  kind: 'app' | 'window';
  exe?: string;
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
  /** net $ given up per affected day (days it would have cut into mining) */
  costDay: number;
  /** days the change would have cut into mining */
  costDays: number;
  /** off-days in the span a rule already explained (held for an app, thermal …) */
  explained: number;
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

export function suggestWindow(h: MinerHistory, windows: MinerScheduleWindow[], pauseApps: string[] = [], now = Date.now()): RuleSuggestion | null {
  const today = new Date(now).toDateString();
  type Day = { seen: boolean[]; on: boolean[]; held: boolean[]; fg: (string | null)[]; fgOn: (string | null)[]; net: number[]; dow: string };
  const days = new Map<string, Day>();
  const paused = new Set(pauseApps.map((x) => x.toLowerCase()));
  for (const p of h.points as RulePoint[]) {
    const d = new Date(p.ts);
    const key = d.toDateString();
    if (key === today) continue; // only complete days
    let r = days.get(key);
    if (!r) days.set(key, (r = { seen: Array(N).fill(false), on: Array(N).fill(false), held: Array(N).fill(false), fg: Array(N).fill(null), fgOn: Array(N).fill(null), net: Array(N).fill(0), dow: DOW[d.getDay()] }));
    const s = Math.floor((d.getHours() * 60 + d.getMinutes()) / SLOT);
    r.seen[s] = true;
    const fg = p.fg_app?.toLowerCase() ?? null;
    if (totalHash(p) > 0) {
      r.on[s] = true;
      r.net[s] = Math.max(r.net[s], p.net_daily_usd ?? p.est_daily_usd ?? 0);
      if (fg) r.fgOn[s] = fg;
    } else {
      if (p.hold) r.held[s] = true;
      if (fg) r.fg[s] = fg;
    }
  }
  // days the PC was away entirely say nothing about habits
  const mined = [...days.values()].filter((d) => d.on.filter(Boolean).length >= 8);
  if (mined.length < 7) return null;

  // a slot is an unexplained stop only when the miner was off and no rule was holding it
  const unexplained = (d: Day, s: number) => !d.on[s] && !d.held[s];
  const frac: number[] = [];
  const off: number[] = [];
  const held: number[] = [];
  for (let s = 0; s < N; s++) {
    let n = 0;
    let o = 0;
    let x = 0;
    for (const d of mined) {
      if (!d.seen[s] || !inWindows(windows, s * SLOT + SLOT / 2, d.dow)) continue;
      if (!d.on[s] && d.held[s]) {
        x++;
        continue; // handled by a rule: neither a stop nor evidence of mining
      }
      n++;
      if (unexplained(d, s)) o++;
    }
    frac[s] = n >= 5 ? o / n : 0;
    off[s] = o;
    held[s] = x;
  }
  // best run of ≥ 1 h where the miner stopped (unexplained) on ≥ 30 % of days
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
  const { a, b } = best;
  const mid = a + Math.floor((b - a) / 2);
  const from = minToHm(a * SLOT);
  const to = minToHm(b * SLOT);

  // the lever: one foreground app behind ≥ 60 % of the stopped slots (and not already paused for)
  const apps = new Map<string, number>();
  let stops = 0;
  for (const d of mined)
    for (let s = a; s < b; s++) {
      if (!d.seen[s] || !unexplained(d, s)) continue;
      stops++;
      const f = d.fg[s];
      if (f && !paused.has(f)) apps.set(f, (apps.get(f) ?? 0) + 1);
    }
  const top = [...apps.entries()].sort((x, y) => y[1] - x[1])[0];
  const exe = top && stops && top[1] / stops >= 0.6 ? top[0] : undefined;

  // cost over the sample: the mining the change would have stopped (slots that were mining and the
  // rule would have blocked), per day it cut into
  const slotUsd = (d: Day, s: number) => (d.net[s] * SLOT) / 1440;
  let cost = 0;
  let costDays = 0;
  for (const d of mined) {
    let c = 0;
    let hit = false;
    for (let s = 0; s < N; s++) {
      if (!d.on[s]) continue;
      const blocked = exe ? d.fgOn[s] === exe : s >= a && s < b && inWindows(windows, s * SLOT + SLOT / 2, d.dow);
      if (!blocked) continue;
      c += slotUsd(d, s);
      hit = true;
    }
    if (hit) {
      cost += c;
      costDays++;
    }
  }
  return {
    kind: exe ? 'app' : 'window',
    exe,
    from,
    to,
    days: off[mid],
    total: mined.length,
    windows: exe ? windows.map((w) => ({ ...w, days: [...w.days] })) : carve(windows, from, to),
    profile: frac.map((f) => Math.round(f * 100) / 100),
    costDay: costDays ? cost / costDays : 0,
    costDays,
    explained: held[mid],
  };
}
