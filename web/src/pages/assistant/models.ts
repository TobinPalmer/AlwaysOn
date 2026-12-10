// Model list + friendly labels. Ids come from the agent (`GET /ai/models`, parsed from `agy models`),
// e.g. "gemini-3.8-flash-medium" → "Gemini 3.8 Flash" + effort "Medium".

import { api } from '$lib/core/api';
import type { AiModel, AiModelsResponse, AiStatus } from '$lib/types/ai';

const EFFORT: Record<string, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra High', max: 'Max' };
export const effortLabel = (e: string | null | undefined) => (e ? (EFFORT[e] ?? e) : '');

/** "Gemini 4 Neon (Extra High)" → "Gemini 4 Neon" */
export function shortName(m: Pick<AiModel, 'id' | 'name'> | null | undefined, fallbackId = ''): string {
  if (m?.name) return m.name.replace(/\s*\([^)]*\)\s*$/, '').trim();
  const id = m?.id ?? fallbackId;
  if (!id) return 'Assistant';
  return id
    .replace(/-(low|medium|high|xhigh|max)$/i, '')
    .split('-')
    .map((p) => (/^\d/.test(p) ? p : p[0].toUpperCase() + p.slice(1)))
    .join(' ');
}

export const familyLabel = (f: string) => (f === 'gemini' ? 'Gemini' : f === 'claude' ? 'Claude' : 'Other models');

/** Gemini first (it's the house model), then Claude, then the rest; inside a family keep agent order. */
export function groupModels(models: AiModel[]): { family: string; label: string; models: AiModel[] }[] {
  const order = ['gemini', 'claude', 'other'];
  const groups = new Map<string, AiModel[]>();
  for (const m of models) {
    const f = order.includes(m.family) ? m.family : 'other';
    if (!groups.has(f)) groups.set(f, []);
    groups.get(f)!.push(m);
  }
  return order.filter((f) => groups.has(f)).map((f) => ({ family: f, label: familyLabel(f), models: groups.get(f)! }));
}

/** One model with its reasoning-effort variants ("Gemini 3.8 Flash" → Low / Medium / High). */
export interface ModelGroup {
  key: string;
  name: string;
  family: AiModel['family'];
  /** effort order low → max; a single entry when the model has one effort (or none) */
  variants: AiModel[];
}

const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'];

/** Collapse effort variants into one row per model, keeping agent order. */
export function groupByModel(models: AiModel[]): ModelGroup[] {
  const out = new Map<string, ModelGroup>();
  for (const m of models) {
    const name = shortName(m);
    const key = `${m.family}:${name}`;
    if (!out.has(key)) out.set(key, { key, name, family: m.family, variants: [] });
    out.get(key)!.variants.push(m);
  }
  for (const g of out.values()) g.variants.sort((a, b) => EFFORT_ORDER.indexOf(a.effort ?? '') - EFFORT_ORDER.indexOf(b.effort ?? ''));
  return [...out.values()];
}

/** Short effort label for the inline picker. */
export const effortShort = (e: string | null | undefined) => (e === 'medium' ? 'Med' : e === 'xhigh' ? 'X-High' : effortLabel(e));

/** One line on what a model is good at (by name; unknown models get a neutral line). */
export function strength(name: string, family: string): string {
  const n = name.toLowerCase();
  if (/flash|haiku|mini|lite/.test(n)) return 'Fastest · everyday questions';
  if (/carbon|vision/.test(n)) return 'Best for photos and screenshots';
  if (/neon|ultra/.test(n)) return 'Deepest reasoning · slower';
  if (/opus/.test(n)) return 'Most careful on hard problems';
  if (/sonnet/.test(n)) return 'Clear writing and code';
  if (/gpt|oss/.test(n)) return 'A second opinion';
  if (/pro/.test(n)) return 'Strong all-rounder';
  return family === 'claude' ? 'Clear writing and code' : 'General purpose';
}

/** A session for this model is already running (replies start in about a second). */
export function isWarm(status: AiStatus | null | undefined, id: string): boolean {
  return !!status?.runner?.warm_keys?.some((k) => k === id || k.startsWith(`${id}:`) || k.startsWith(`${id}|`));
}

/** "First words in ~0.6 s" / "~10 s to start" from the runner's averages; null when unknown. */
export function firstWords(status: AiStatus | null | undefined, id: string): string | null {
  if (!status) return null;
  if (!isWarm(status, id)) return 'Starts in about 10 s';
  const ms = status.runner?.stats?.[id]?.avg_first_delta_ms;
  if (!ms) return 'Answers in about a second';
  return `First words in ~${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
}

let cache: Promise<AiModelsResponse> | null = null;
export function loadModels(force = false): Promise<AiModelsResponse> {
  if (!cache || force) {
    cache = api.get<AiModelsResponse>('/ai/models').catch((e) => {
      cache = null;
      throw e;
    });
  }
  return cache;
}

/** Tokens → "1.2k" / "3.4M" */
export function tok(n: number | null | undefined): string {
  if (n == null) return '–';
  if (n < 1000) return String(Math.round(n));
  if (n < 1e6) return `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k`;
  return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M`;
}

/** ms → "840 ms" / "2.4 s" */
export function secs(ms: number | null | undefined): string {
  if (ms == null) return '–';
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
}
