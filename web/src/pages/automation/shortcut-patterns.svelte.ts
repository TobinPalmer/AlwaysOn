// "You often…" routines, summarised by Gemini from the real timeline.
//
//   findPatterns(existing, {onItem, signal})   reads the last 14 days of manual changes (GET /timeline), finds candidate
//                                              routines locally, then asks Gemini (POST /ai/ask, topic
//                                              `shortcuts.patterns`) to describe the real ones as JSON lines, one per
//                                              routine, streamed so cards appear as they're written. Falls back to
//                                              the local candidates when AI is off or the answer can't be parsed.
//   patterns.dismissed / dismiss(key)          "Not useful" is permanent (localStorage).
//
// Each Pattern carries its evidence ("Seen 9 times in 2 weeks") and ready prompts for Make Shortcut (POST
// /ai/shortcut) and Make Automation (nav.push('automations', { ai })).

import type { Shortcut } from '$lib/types/extras';
import { ask } from '$lib/core/ai';
import { cap } from './catalog';
import { coveredBy, findRoutines, hourWord, manualHistory, type Manual, type PatternSuggestion, type Routine } from './shortcutRun';

export interface Pattern {
  key: string;
  /** short name, also the new shortcut's name ("Wind down") */
  title: string;
  /** one sentence: "Every weeknight around 11 PM you switch to Silent, …" */
  summary: string;
  count: number;
  span_days: number;
  /** when it happens, as an automation trigger would say it ("weeknights at 11 PM", "when Steam closes") */
  when: string | null;
  /** plain-English steps */
  steps: string[];
  icon?: string;
  color?: string;
}

const DISMISS_KEY = 'ao.shortcuts.patterns.dismissed';
const CACHE_KEY = 'ao.shortcuts.patterns.v2';
const CACHE_MS = 6 * 3600e3;

const read = <T>(k: string, d: T): T => {
  try {
    return (JSON.parse(localStorage.getItem(k) ?? 'null') as T) ?? d;
  } catch {
    return d;
  }
};

class Patterns {
  dismissed = $state<string[]>(read<string[]>(DISMISS_KEY, []));
  dismiss(key: string) {
    if (this.dismissed.includes(key)) return;
    this.dismissed = [...this.dismissed, key];
    localStorage.setItem(DISMISS_KEY, JSON.stringify(this.dismissed));
  }
  undismiss(key: string) {
    this.dismissed = this.dismissed.filter((k) => k !== key);
    localStorage.setItem(DISMISS_KEY, JSON.stringify(this.dismissed));
  }
}
export const patterns = new Patterns();

// ---------------------------------------------------------------- wording

const join = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const lower = (s: string) => s.replace(/^[A-Z](?![A-Z])/, (c) => c.toLowerCase());

/** "Seen 9 times in 2 weeks" */
export function evidence(p: Pick<Pattern, 'count' | 'span_days'>): string {
  const d = Math.max(1, Math.round(p.span_days));
  const span = d >= 12 && d <= 16 ? '2 weeks' : d >= 6 && d <= 8 ? 'a week' : d >= 19 && d <= 23 ? '3 weeks' : d === 1 ? 'a day' : `${d} days`;
  return `Seen ${p.count} ${p.count === 1 ? 'time' : 'times'} in ${span}`;
}
export const shortcutPrompt = (p: Pattern) => `${p.title}: ${join(p.steps.map(lower))}`;
export const automationPrompt = (p: Pattern) => (p.when ? `${cap(p.when)}, ${join(p.steps.map(lower))}` : cap(join(p.steps.map(lower))));
/** For the composer's chips. */
export const asSuggestion = (p: Pattern): PatternSuggestion => ({ text: `You often ${join(p.steps.map(lower))}${p.when ? ` ${p.when.replace(/^(weeknights|weekdays|every day|most days|nights)\b/, 'on $1')}` : ''}.`, prompt: shortcutPrompt(p) });

const slug = (steps: string[]) =>
  steps
    .map((s) => s.toLowerCase().replace(/[^a-z0-9%]+/g, ' ').trim())
    .sort()
    .join('|');

function fromRoutine(r: Routine): Pattern {
  const when = `${r.weekdays ? 'weekdays' : 'every day'} at ${hourWord(r.hour)}`;
  return {
    key: slug(r.steps),
    title: r.hour >= 21 || r.hour < 4 ? 'Wind down' : r.hour < 11 ? 'Morning routine' : 'Routine',
    summary: `${r.weekdays ? 'Most weekdays' : 'Most days'} around ${hourWord(r.hour)} you ${join(r.steps.map(lower))}.`,
    count: r.count,
    span_days: r.span_days,
    when,
    steps: r.steps,
  };
}

function normalize(v: unknown): Pattern | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const steps = Array.isArray(o.steps) ? o.steps.map(String).filter(Boolean).slice(0, 6) : [];
  const summary = typeof o.summary === 'string' ? o.summary.trim() : '';
  if (!steps.length || !summary) return null;
  return {
    key: slug(steps),
    title: (typeof o.title === 'string' && o.title.trim()) || 'Routine',
    summary,
    count: Math.max(1, Math.round(Number(o.count) || 1)),
    span_days: Math.max(1, Math.round(Number(o.span_days ?? o.days) || 14)),
    when: typeof o.when === 'string' && o.when.trim() ? o.when.trim() : null,
    steps: steps.map(cap),
    icon: typeof o.icon === 'string' ? o.icon : undefined,
    color: typeof o.color === 'string' ? o.color : undefined,
  };
}

const QUESTION = [
  'These are manual changes made on this PC over the last 14 days, plus candidate routines found by counting.',
  'Find up to 4 real routines: the same changes made together at a similar time or after the same event, on several days.',
  'Skip anything an existing shortcut already does. Be specific about times and values.',
  'Answer with one JSON object per line and nothing else:',
  '{"title":"2-3 word name","summary":"one sentence, e.g. Every weeknight around 11 PM you switch to Silent, turn the volume down to 20% and stop the miner.","count":9,"span_days":14,"when":"weeknights at 11 PM" or "when Steam closes" or null,"steps":["Switch to Silent mode","Set the volume to 20%","Stop the miner"],"icon":"lucide icon name","color":"#hex"}',
].join('\n');

const fmt = (ts: number) => new Date(ts).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' });

/** Routines worth suggesting, newest analysis first; `onItem` fires as each one streams in. */
export async function findPatterns(existing: Shortcut[], o: { ai: boolean; signal?: AbortSignal; onItem?: (p: Pattern) => void } = { ai: true }): Promise<Pattern[]> {
  const sig = existing.map((s) => s.id + s.updated_ms).join();
  const keep = (p: Pattern) => !patterns.dismissed.includes(p.key) && !coveredBy(existing, p.steps.join(', '));
  const cached = read<{ at: number; sig: string; items: Pattern[] } | null>(CACHE_KEY, null);
  if (cached && cached.sig === sig && Date.now() - cached.at < CACHE_MS) {
    const items = cached.items.filter(keep);
    items.forEach((p) => o.onItem?.(p));
    return items;
  }

  let history: Manual[] = [];
  try {
    history = await manualHistory(14, o.signal);
  } catch {
    /* no timeline: Gemini still sees the shortcuts, the fallback has nothing */
  }
  const routines = findRoutines(history);
  const out: Pattern[] = [];
  const push = (p: Pattern | null) => {
    if (!p || out.some((x) => x.key === p.key) || !keep(p)) return;
    out.push(p);
    o.onItem?.(p);
  };

  if (o.ai) {
    try {
      let buf = '';
      const data = {
        window_days: 14,
        now: new Date().toISOString(),
        changes: history.slice(-150).map((m) => ({ at: fmt(m.ts), change: m.say })),
        candidates: routines,
        existing: existing.map((s) => ({ name: s.name, actions: s.actions.map((a) => (a.args ? `${a.action} ${JSON.stringify(a.args)}` : a.action)) })),
        dismissed: patterns.dismissed,
      };
      for await (const chunk of ask(QUESTION, { topic: 'shortcuts.patterns', data }, o.signal)) {
        buf += chunk;
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          push(parseLine(line));
        }
      }
      push(parseLine(buf.trim()));
    } catch (e) {
      if (o.signal?.aborted) throw e;
    }
  }
  if (!out.length) routines.map(fromRoutine).forEach(push);
  if (!o.signal?.aborted) localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), sig, items: out }));
  return out;
}

function parseLine(line: string): Pattern | null {
  const s = line.replace(/^```\w*|```$/g, '').replace(/^[-*\d.)\s]+(?=\{)/, '').trim();
  if (!s.startsWith('{')) return null;
  try {
    return normalize(JSON.parse(s.replace(/,\s*$/, '')));
  } catch {
    return null;
  }
}
