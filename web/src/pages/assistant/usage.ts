// Helpers for the AI Usage page: friendly feature names, quota reset text, aggregate stats.

import type { AiModelStats, AiRecentCall } from '$lib/types/ai';
import type { IconName } from '$lib/ui/icons';

type Tint = 'accent' | 'good' | 'warn' | 'bad' | 'cool' | 'neutral';

const FEATURES: Record<string, { label: string; icon: IconName; tint: Tint }> = {
  chat: { label: 'Chat', icon: 'assistant', tint: 'accent' },
  command: { label: 'Commands', icon: 'command', tint: 'accent' },
  ask: { label: 'Explain cards', icon: 'sparkle', tint: 'accent' },
  briefing: { label: 'Home briefing', icon: 'home', tint: 'cool' },
  anomalies: { label: 'Anomaly watch', icon: 'activity', tint: 'warn' },
  vision: { label: 'Vision', icon: 'camera', tint: 'cool' },
  'process-insight': { label: 'Process insights', icon: 'cpu', tint: 'neutral' },
  'summarize-timeline': { label: 'Timeline digest', icon: 'timeline', tint: 'neutral' },
  'fan-curve': { label: 'Fan curve designer', icon: 'fan', tint: 'neutral' },
  automation: { label: 'Automation drafts', icon: 'automation', tint: 'neutral' },
  'log-doctor': { label: 'Log doctor', icon: 'package', tint: 'neutral' },
};

export function feature(id: string): { label: string; icon: IconName; tint: Tint } {
  return FEATURES[id] ?? { label: id ? id[0].toUpperCase() + id.slice(1).replace(/[-_]/g, ' ') : 'Other', icon: 'sparkle', tint: 'neutral' };
}

/** Background features (not started by you). */
export const isBackground = (f: string) => f === 'briefing' || f === 'anomalies';

/**
 * agy reports `reset` loosely: "in 3h 12m", an ISO date, epoch seconds/ms, or nothing.
 * → "Resets in 3h 12m" / "Resets Tue 9:00" / ''.
 */
export function resetText(reset: unknown, now = Date.now()): string {
  if (reset == null || reset === '') return '';
  let ms: number | null = null;
  if (typeof reset === 'number' && Number.isFinite(reset)) ms = reset > 1e12 ? reset : reset > 1e9 ? reset * 1000 : now + reset * 1000;
  else if (typeof reset === 'string') {
    const s = reset.trim();
    if (/^in\s/i.test(s)) return `Resets ${s.toLowerCase()}`;
    if (/^\d+$/.test(s)) return resetText(Number(s), now);
    const t = Date.parse(s);
    if (Number.isFinite(t)) ms = t;
    else return /^resets?\b/i.test(s) ? s : `Resets ${s}`;
  } else return '';
  if (ms == null) return '';
  return `Resets ${until(ms, now)}`;
}

/** future ms → "in 2h 24m" / "in 3d 4h" / "Tue 9:00 AM" when > 6 days */
export function until(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((ms - now) / 1000));
  if (s < 60) return 'in under a minute';
  if (s > 6 * 86400) return new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(ms);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const parts = d ? [`${d}d`, h ? `${h}h` : ''] : h ? [`${h}h`, m ? `${m}m` : ''] : [`${m}m`];
  return `in ${parts.filter(Boolean).join(' ')}`;
}

export interface Totals {
  calls: number;
  errors: number;
  cold: number;
  input: number;
  output: number;
  avgLatency: number | null;
  avgFirst: number | null;
  warmRate: number | null; // 0..1
}

export function totals(stats: Record<string, AiModelStats> | undefined): Totals | null {
  if (!stats) return null;
  const all = Object.values(stats);
  const t: Totals = { calls: 0, errors: 0, cold: 0, input: 0, output: 0, avgLatency: null, avgFirst: null, warmRate: null };
  let lat = 0;
  let latN = 0;
  let first = 0;
  let firstN = 0;
  for (const s of all) {
    t.calls += s.calls;
    t.errors += s.errors;
    t.cold += s.cold_starts;
    t.input += s.input_tokens;
    t.output += s.output_tokens;
    const ok = Math.max(0, s.calls - s.errors);
    if (ok && s.avg_latency_ms) {
      lat += s.avg_latency_ms * ok;
      latN += ok;
    }
    if (ok && s.avg_first_delta_ms) {
      first += s.avg_first_delta_ms * ok;
      firstN += ok;
    }
  }
  t.avgLatency = latN ? lat / latN : null;
  t.avgFirst = firstN ? first / firstN : null;
  t.warmRate = t.calls ? (t.calls - t.cold) / t.calls : null;
  return t;
}

/** Count recent calls by feature, biggest first. */
export function byFeature(recent: AiRecentCall[]): { id: string; calls: number; tokens: number; errors: number }[] {
  const m = new Map<string, { id: string; calls: number; tokens: number; errors: number }>();
  for (const c of recent) {
    const e = m.get(c.feature) ?? { id: c.feature, calls: 0, tokens: 0, errors: 0 };
    e.calls++;
    e.tokens += c.input_tokens + c.output_tokens;
    if (!c.ok) e.errors++;
    m.set(c.feature, e);
  }
  return [...m.values()].sort((a, b) => b.calls - a.calls || b.tokens - a.tokens);
}

/** Colour for "how much is left" (0..100). */
export const leftTone = (pct: number | null | undefined) => (pct == null ? 'var(--label-3)' : pct < 15 ? 'var(--bad)' : pct < 35 ? 'var(--warn)' : 'var(--good)');
/** Colour for "how much is used" (0..100). */
export const usedTone = (pct: number | null | undefined) => leftTone(pct == null ? null : 100 - pct);

// ------------------------------------------------------------------------------------------ pools

export type PoolKey = 'gemini_pro' | 'gemini_flash' | 'claude_gpt';
export const POOLS: { key: PoolKey; label: string; group: string }[] = [
  { key: 'gemini_pro', label: 'Gemini Pro', group: 'Gemini Pro' },
  { key: 'gemini_flash', label: 'Gemini Flash', group: 'Gemini Flash' },
  { key: 'claude_gpt', label: 'Claude & GPT', group: 'Claude & GPT' },
];
export const poolLabel = (k: PoolKey) => POOLS.find((p) => p.key === k)?.label ?? k;

/** Which agy quota pool a model draws from (same rule the agent uses). */
export const poolOfModel = (model: string): PoolKey => (/flash/i.test(model) ? 'gemini_flash' : /^gemini/i.test(model) ? 'gemini_pro' : 'claude_gpt');

/** Tone name for "how much is left": green > 35 %, amber 15–35 %, red < 15 %. */
export const leftTint = (pct: number | null | undefined): 'good' | 'warn' | 'bad' | 'neutral' => (pct == null ? 'neutral' : pct < 15 ? 'bad' : pct < 35 ? 'warn' : 'good');

/** Epoch ms of the next reset: `reset_ms` when the agent sends it, else parsed from agy's "in 3h 12m" text. */
export function resetAt(p: { reset?: unknown; reset_ms?: number | null } | null | undefined, now = Date.now()): number | null {
  if (!p) return null;
  if (typeof p.reset_ms === 'number' && p.reset_ms > 0) return p.reset_ms;
  const r = p.reset;
  if (typeof r === 'number' && Number.isFinite(r)) return r > 1e12 ? r : r > 1e9 ? r * 1000 : now + r * 1000;
  if (typeof r !== 'string') return null;
  const s = r.trim().toLowerCase();
  if (/^in\s/.test(s)) {
    const n = (u: string) => Number(s.match(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*${u}`))?.[1] ?? 0);
    const ms = n('d') * 86400e3 + n('h') * 3600e3 + n('m(?!s)') * 60e3;
    return ms > 0 ? now + ms : null;
  }
  const t = Date.parse(r);
  return Number.isFinite(t) ? t : null;
}

// ------------------------------------------------------------------------------------------ history

export interface Tally {
  calls: number;
  errors: number;
  input_tokens: number;
  output_tokens: number;
}
/** One day (GET /ai/usage/history?days=N) or one hour (`?hours=N`, backend gap) of usage. */
export interface HistBucket extends Tally {
  start_ms: number;
  date?: string;
  features?: Record<string, number>;
  models?: Record<string, Tally>;
}

/** Bucket recent calls by hour: the fallback when the agent has no per-hour history. */
export function hoursFromCalls(calls: AiRecentCall[], n = 24, now = Date.now()): HistBucket[] {
  const H = 3600e3;
  const cur = Math.floor(now / H) * H;
  const out: HistBucket[] = Array.from({ length: n }, (_, i) => ({ start_ms: cur - (n - 1 - i) * H, calls: 0, errors: 0, input_tokens: 0, output_tokens: 0, features: {}, models: {} }));
  for (const c of calls) {
    const i = n - 1 - Math.floor((cur - Math.floor(c.ts / H) * H) / H);
    if (i < 0 || i >= n) continue;
    const b = out[i];
    const m = (b.models![c.model] ??= { calls: 0, errors: 0, input_tokens: 0, output_tokens: 0 });
    for (const t of [b, m]) {
      t.calls++;
      if (!c.ok) t.errors++;
      t.input_tokens += c.input_tokens;
      t.output_tokens += c.output_tokens;
    }
    b.features![c.feature] = (b.features![c.feature] ?? 0) + 1;
  }
  return out;
}

/** Chart series: the four busiest named features, everything else in "Other". */
export const SERIES = ['chat', 'briefing', 'anomalies', 'command', 'ask', 'other'] as const;
export type Series = (typeof SERIES)[number];
export const seriesOf = (f: string): Series => ((SERIES as readonly string[]).includes(f) ? (f as Series) : 'other');
export const seriesLabel = (s: Series) => (s === 'other' ? 'Other' : feature(s).label);
/**
 * Fixed categorical colours (not the accent, which the user can change), tuned per theme with
 * `light-dark()` so they also work inside sheets portaled out of the page.
 */
export const SERIES_COLOR: Record<Series, string> = {
  chat: 'light-dark(oklch(0.58 0.17 255), oklch(0.68 0.15 255))',
  briefing: 'light-dark(oklch(0.64 0.11 192), oklch(0.76 0.11 192))',
  anomalies: 'light-dark(oklch(0.72 0.15 70), oklch(0.8 0.14 75))',
  command: 'light-dark(oklch(0.6 0.18 350), oklch(0.7 0.16 350))',
  ask: 'light-dark(oklch(0.56 0.15 295), oklch(0.68 0.13 295))',
  other: 'light-dark(oklch(0.7 0.01 260), oklch(0.56 0.01 260))',
};

export function seriesOfBucket(b: HistBucket): Record<Series, number> {
  const out = { chat: 0, briefing: 0, anomalies: 0, command: 0, ask: 0, other: 0 } as Record<Series, number>;
  let named = 0;
  for (const [f, n] of Object.entries(b.features ?? {})) {
    out[seriesOf(f)] += n;
    named += n;
  }
  if (b.calls > named) out.other += b.calls - named;
  return out;
}

export const sumTally = (bs: HistBucket[]): Tally => bs.reduce((t, b) => ({ calls: t.calls + b.calls, errors: t.errors + b.errors, input_tokens: t.input_tokens + b.input_tokens, output_tokens: t.output_tokens + b.output_tokens }), { calls: 0, errors: 0, input_tokens: 0, output_tokens: 0 });

/** Requests per day for each feature, averaged over the days the agent was running. */
export function featurePerDay(days: HistBucket[], now = Date.now()): Record<string, number> {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const full = days.filter((d) => d.start_ms < today.getTime()).slice(-7);
  const use = full.some((d) => d.calls) ? full : days.slice(-1);
  const active = Math.max(1, use.filter((d) => d.calls > 0).length);
  const out: Record<string, number> = {};
  for (const d of use) for (const [f, n] of Object.entries(d.features ?? {})) out[f] = (out[f] ?? 0) + n / active;
  return out;
}

// ------------------------------------------------------------------------------------------ forecast

export interface Forecast {
  key: PoolKey;
  label: string;
  remaining: number;
  resetMs: number | null;
  /** hours until it runs out at the current pace (Infinity when idle) */
  hoursLeft: number;
  runsOut: boolean;
  /** quota % per request (null when there were no requests this window) */
  pctPerCall: number | null;
  /** requests per day the pool allows at that cost */
  dailyCapacity: number | null;
  /** requests in the last 3 hours */
  recent: number;
}

/** Length of a pool's window, guessed from how far away the reset is (agy: Gemini 5 h, Claude/GPT weekly). */
export const windowHours = (key: PoolKey, resetIn: number | null) => (resetIn == null ? (key === 'claude_gpt' ? 168 : 5) : resetIn <= 5 ? 5 : resetIn <= 24 ? 24 : 168);

/**
 * "At today's pace": burn rate = quota used since the window started, scaled by how busy the last
 * three hours were compared with the window average. Uses the hourly history (with per-model counts)
 * when the agent has it, else the recent calls.
 */
export function forecast(key: PoolKey, remaining: number, resetMs: number | null, hours: HistBucket[], recent: AiRecentCall[], now = Date.now()): Forecast {
  const H = 3600e3;
  const resetIn = resetMs ? Math.max(0, (resetMs - now) / H) : null;
  const win = windowHours(key, resetIn);
  const elapsed = Math.max(0.25, win - (resetIn ?? win / 2));
  const start = now - elapsed * H;
  const inPool = (m: string) => poolOfModel(m) === key;
  const countSince = (from: number) => {
    let n = 0;
    const withModels = hours.some((h) => h.models && Object.keys(h.models).length);
    if (withModels) {
      for (const h of hours) {
        const overlap = Math.max(0, Math.min(h.start_ms + H, now) - Math.max(h.start_ms, from)) / Math.max(1, Math.min(H, now - h.start_ms));
        if (overlap <= 0) continue;
        for (const [m, t] of Object.entries(h.models ?? {})) if (inPool(m)) n += t.calls * Math.min(1, overlap);
      }
      return n;
    }
    return recent.filter((c) => c.ts >= from && inPool(c.model)).length;
  };
  const inWindow = countSince(start);
  const last3 = countSince(now - 3 * H);
  const used = Math.max(0, 100 - remaining);
  const avgRate = inWindow / elapsed;
  const recentRate = last3 / Math.min(3, elapsed);
  const pace = avgRate > 0 ? Math.min(3, recentRate / avgRate) : inWindow === 0 && used > 0 ? 1 : 0;
  const burn = (used / elapsed) * pace;
  const hoursLeft = burn > 0 ? remaining / burn : Infinity;
  const pctPerCall = inWindow >= 1 ? used / inWindow : null;
  return {
    key,
    label: poolLabel(key),
    remaining,
    resetMs,
    hoursLeft,
    runsOut: resetIn != null ? hoursLeft < resetIn : hoursLeft < 24,
    pctPerCall,
    dailyCapacity: pctPerCall ? (100 / pctPerCall) * (24 / win) : null,
    recent: Math.round(last3),
  };
}

/** hours → "~1h 10m" / "~45m" / "~2d 4h" */
export function approx(h: number): string {
  if (!Number.isFinite(h)) return '';
  const m = Math.max(5, Math.round((h * 60) / 5) * 5);
  if (m < 60) return `~${m}m`;
  if (m < 48 * 60) return `~${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`;
  const d = Math.floor(m / 1440);
  const hh = Math.round((m % 1440) / 60);
  return `~${d}d${hh ? ` ${hh}h` : ''}`;
}

/** A share of a daily pool: "<1%", "4%", "45%". */
export const poolPct = (perDay: number, capacity: number | null | undefined) => (capacity ? (perDay / capacity) * 100 : null);
export const fmtPoolPct = (pct: number | null) => (pct == null ? '' : pct > 0 && pct < 1 ? '<1%' : `${Math.round(pct)}%`);
