// Model list + friendly labels. Ids come from the agent (`GET /ai/models`, parsed from `agy models`),
// e.g. "gemini-3.8-flash-medium" → "Gemini 3.8 Flash" + effort "Medium".

import { api } from '$lib/core/api';
import type { AiModel, AiModelsResponse, AiRecentCall, AiStatus } from '$lib/types/ai';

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

/**
 * What a model is for, from the agent's fields: the default vision / fast / chat model and its effort
 * range. Every model gets exactly ONE role (vision > deep > fast > balanced) so the row copy, the
 * sheet footer and Auto routing can never call one model both the quickest and the deepest.
 */
export type ModelRole = 'vision' | 'deep' | 'fast' | 'balanced';
export interface ModelCaps {
  role: ModelRole;
  /** the agent's vision model (Auto sends photos here) */
  vision: boolean;
  /** role === 'fast': the agent's fast model, or a light model by name */
  fast: boolean;
  /** the agent's default chat model */
  chat: boolean;
  /** role === 'deep': offers Extra High / Max effort, or is a flagship reasoning model by name */
  deep: boolean;
  /** several effort levels to choose from */
  efforts: number;
}

const RANK = ['low', 'medium', 'high', 'xhigh', 'max'];
// whole words only: "gemini" must not match "mini"
const LIGHT = /\b(flash|haiku|mini|lite|nano)\b/;
const DEEP = /\b(neon|ultra|opus|deep|reasoner)\b/;
const VISION = /\b(carbon|vision)\b/;

function classify(name: string, opts: { vision: boolean; fast: boolean; topEffort: number }): ModelRole {
  if (opts.vision) return 'vision';
  if (opts.topEffort >= 3 || DEEP.test(name)) return 'deep';
  if (opts.fast || LIGHT.test(name)) return 'fast';
  return 'balanced';
}

export function capsOf(g: ModelGroup, defaults: AiModelsResponse['defaults'] | null | undefined): ModelCaps {
  const has = (id: string | undefined) => !!id && g.variants.some((m) => m.id === id);
  const n = g.name.toLowerCase();
  const top = Math.max(-1, ...g.variants.map((m) => RANK.indexOf(m.effort ?? '')));
  const role = classify(n, { vision: has(defaults?.vision) && defaults?.vision !== defaults?.chat, fast: has(defaults?.fast), topEffort: top });
  return { role, vision: role === 'vision', fast: role === 'fast', chat: has(defaults?.chat), deep: role === 'deep', efforts: g.variants.length };
}

/** Candidate one-liners for a model, from its single role: one concrete trait each (speed, depth, vision, style). */
function lines(g: ModelGroup, c: ModelCaps): string[] {
  const n = g.name.toLowerCase();
  const out: string[] = [];
  switch (c.role) {
    case 'vision':
      out.push('Reads photos and screenshots', 'Best with images');
      break;
    case 'deep':
      if (/opus/.test(n)) out.push('Most careful on long scripts · slowest');
      else if (/neon|ultra/.test(n)) out.push('Deepest reasoning · slower, for hard problems');
      out.push('Thinks longest on hard problems', 'Slow and thorough');
      break;
    case 'fast':
      out.push(c.chat ? 'Fastest replies · Auto’s everyday pick' : 'Fastest replies for quick lookups', 'Quick, light answers');
      break;
    default:
      if (/sonnet/.test(n)) out.push('Clear writing and tidy scripts');
      if (/gpt|oss|llama|mistral|qwen/.test(n)) out.push('Open model · a second opinion');
      if (/\bpro\b/.test(n)) out.push('Strong all-rounder');
      out.push(c.efforts > 1 ? 'Balanced · pick how hard it thinks' : 'Balanced speed and depth');
  }
  out.push(`${familyLabel(g.family)} · ${c.role === 'balanced' ? 'balanced' : c.role}`, g.name);
  return out;
}

/** One distinct line per model on what it's good at (no two rows read the same). */
export function strengths(groups: ModelGroup[], defaults: AiModelsResponse['defaults'] | null | undefined): Map<string, string> {
  const used = new Set<string>();
  const out = new Map<string, string>();
  // the defaults (vision, chat/fast) claim their lines first, then the deep models
  const order = [...groups].sort((a, b) => score(capsOf(b, defaults)) - score(capsOf(a, defaults)));
  for (const g of order) {
    const l = lines(g, capsOf(g, defaults)).find((x) => !used.has(x)) ?? g.name;
    used.add(l);
    out.set(g.key, l);
  }
  return out;
}
const score = (c: ModelCaps) => (c.vision ? 4 : 0) + (c.chat ? 3 : 0) + (c.fast ? 2 : 0) + (c.deep ? 1 : 0);

/** The one model to suggest for hard problems (role 'deep'), house family first. */
export function deepestOf(groups: ModelGroup[], defaults: AiModelsResponse['defaults'] | null | undefined): ModelGroup | undefined {
  return groups.find((g) => capsOf(g, defaults).role === 'deep');
}

/** One line on what a model is good at, by name alone (prefer `strengths()` when the list is known). */
export function strength(name: string, family: string): string {
  const g: ModelGroup = { key: name, name, family: family as AiModel['family'], variants: [] };
  const n = name.toLowerCase();
  const role = classify(n, { vision: VISION.test(n), fast: false, topEffort: -1 });
  return lines(g, { role, vision: role === 'vision', fast: role === 'fast', chat: false, deep: role === 'deep', efforts: 1 })[0];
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

/**
 * Measured cold-start cost: time to first words of the last few calls that had to start a session,
 * from the runner's recent calls (`/ai/status` runner.recent). The one number every cold-start line in
 * the area quotes (model rows, the model sheet footer, Usage's keep-warm card), so they always agree.
 */
export interface ColdStart {
  /** average time to first words of the last `n` cold calls */
  coldMs: number;
  /** average time to first words of warm calls (null when none) */
  warmMs: number | null;
  /** how many cold calls the average covers (at most 5) */
  n: number;
  /** the model most of those cold calls used */
  model: string;
}
export function coldStartOf(recent: readonly AiRecentCall[] | null | undefined): ColdStart | null {
  const ok = (recent ?? []).filter((c) => c.ok && c.first_delta_ms != null && c.first_delta_ms > 0);
  const cold = ok.filter((c) => !c.warm).sort((a, b) => b.ts - a.ts).slice(0, 5);
  if (cold.length < 2) return null;
  const warm = ok.filter((c) => c.warm);
  const avg = (xs: AiRecentCall[]) => xs.reduce((a, c) => a + (c.first_delta_ms ?? 0), 0) / xs.length;
  const by = new Map<string, number>();
  for (const c of cold) by.set(c.model, (by.get(c.model) ?? 0) + 1);
  return { coldMs: avg(cold), warmMs: warm.length ? avg(warm) : null, n: cold.length, model: [...by.entries()].sort((a, b) => b[1] - a[1])[0][0] };
}
/** ms → "4.2 s" (thin space), the format every cold-start line uses */
export function coldSecs(ms: number): string {
  return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)}\u2009s`;
}

/** "First words in ~0.6 s" / "Starts in ~4.2 s" from the runner's measurements; null when unknown. */
export function firstWords(status: AiStatus | null | undefined, id: string): string | null {
  if (!status) return null;
  if (!isWarm(status, id)) {
    const cs = coldStartOf(status.runner?.recent);
    return cs ? `Starts in ~${coldSecs(cs.coldMs)}` : 'Starts a session first';
  }
  const ms = status.runner?.stats?.[id]?.avg_first_delta_ms;
  if (!ms) return 'Answers in about a second';
  return `First words in ~${coldSecs(ms)}`;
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
