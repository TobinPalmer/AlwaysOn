// Model list + friendly labels. Ids come from the agent (`GET /ai/models`, parsed from `agy models`),
// e.g. "gemini-3.8-flash-medium" → "Gemini 3.8 Flash" + effort "Medium".

import { api } from '$lib/core/api';
import type { AiModel, AiModelsResponse } from '$lib/types/ai';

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
