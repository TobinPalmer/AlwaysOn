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
