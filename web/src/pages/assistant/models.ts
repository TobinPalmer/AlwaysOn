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

/** "Gemini 3.8 Flash" → "Flash", "Claude Sonnet 5.5" → "Sonnet", "GPT-OSS 120B" → "GPT-OSS" (for compact copy). */
export function nickname(name: string): string {
  const words = name.split(/\s+/).filter((w) => !/^(gemini|claude)$/i.test(w) && !/^v?\d[\d.]*[a-z]?$/i.test(w));
  return words.join(' ') || name;
}

/** What a model is for, from the agent's fields: the default vision / fast / chat model and its effort range. */
export interface ModelCaps {
  /** the agent's vision model (Auto sends photos here) */
  vision: boolean;
  /** the agent's fast model, or a light model by name */
  fast: boolean;
  /** the agent's default chat model */
  chat: boolean;
  /** thinks hard: offers Extra High / Max effort, or is a flagship reasoning model by name */
  deep: boolean;
  /** several effort levels to choose from */
  efforts: number;
}

const RANK = ['low', 'medium', 'high', 'xhigh', 'max'];

export function capsOf(g: ModelGroup, defaults: AiModelsResponse['defaults'] | null | undefined): ModelCaps {
  const has = (id: string | undefined) => !!id && g.variants.some((m) => m.id === id);
  const n = g.name.toLowerCase();
  const top = Math.max(...g.variants.map((m) => RANK.indexOf(m.effort ?? '')));
  return {
    vision: has(defaults?.vision) && defaults?.vision !== defaults?.chat,
    fast: has(defaults?.fast) || /flash|haiku|mini|lite/.test(n),
    chat: has(defaults?.chat),
    deep: top >= 3 || /neon|ultra|opus|deep/.test(n),
    efforts: g.variants.length,
  };
}

/** Candidate one-liners for a model, most specific first. */
function lines(g: ModelGroup, c: ModelCaps): string[] {
  const n = g.name.toLowerCase();
  const out: string[] = [];
  if (c.vision) out.push('Best with photos and screenshots');
  if (c.fast) out.push('Quickest answers for everyday questions');
  if (/opus/.test(n)) out.push('Most careful on long, tricky fixes');
  else if (/neon|ultra/.test(n)) out.push('Deep reasoning · takes its time');
  else if (c.deep) out.push('Thinks longest on hard problems');
  if (/sonnet/.test(n)) out.push('Clear writing and tidy scripts');
  if (/gpt|oss|llama|mistral|qwen/.test(n)) out.push('Open model · a second opinion');
  if (/pro/.test(n)) out.push('Strong all-rounder');
  out.push(g.family === 'claude' ? 'Clear writing and tidy scripts' : 'General purpose', `${familyLabel(g.family)} · general purpose`, g.name);
  return out;
}

/** One distinct line per model on what it's good at (no two rows read the same). */
export function strengths(groups: ModelGroup[], defaults: AiModelsResponse['defaults'] | null | undefined): Map<string, string> {
  const used = new Set<string>();
  const out = new Map<string, string>();
  // specific models (vision, fast, deep) claim their lines first
  const order = [...groups].sort((a, b) => score(capsOf(b, defaults)) - score(capsOf(a, defaults)));
  for (const g of order) {
    const l = lines(g, capsOf(g, defaults)).find((x) => !used.has(x)) ?? g.name;
    used.add(l);
    out.set(g.key, l);
  }
  return out;
}
const score = (c: ModelCaps) => (c.vision ? 4 : 0) + (c.fast ? 2 : 0) + (c.deep ? 1 : 0);

/** One line on what a model is good at, by name alone (prefer `strengths()` when the list is known). */
export function strength(name: string, family: string): string {
  const g: ModelGroup = { key: name, name, family: family as AiModel['family'], variants: [] };
  return lines(g, { vision: /carbon|vision/i.test(name), fast: /flash|haiku|mini|lite/i.test(name), chat: false, deep: /neon|ultra|opus/i.test(name), efforts: 1 })[0];
}

// The top-bar pill shows the model name; remember the last one so a cold start never flashes "Assistant".
const LABEL_KEY = 'ao.assistant.modelLabel';
export function lastModelLabel(): string | null {
  try {
    return localStorage.getItem(LABEL_KEY);
  } catch {
    return null;
  }
}
export function rememberModelLabel(label: string | null | undefined) {
  if (!label || label === 'Assistant') return;
  try {
    localStorage.setItem(LABEL_KEY, label);
  } catch {
    /* private mode */
  }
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
