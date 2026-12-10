// Streaming AI drafts for the "Describe it" composer (automations and shortcuts).
//
//   streamDraft(mode, req, on, signal)   POST /ai/automation or /ai/shortcut with `?stream=1` (api.ts overwrites the
//                                        Accept header, so the query flag is what a streaming agent should honour).
//                                        Streaming contract (proposed, see the composer's backend-gap report):
//                                          meta  {request_id, model, feature}
//                                          draft {stage: 'name'|'trigger'|'conditions'|'steps', automation|shortcut: partial}
//                                                (cumulative: each event carries everything parsed so far)
//                                          delta {text}            the explanation, Markdown
//                                          done  {...the plain JSON response, uncertain?: UncertainSlot[], conflicts?: DraftConflict[]}
//                                          error {error}
//                                        Agents that don't stream answer the plain JSON response, which is reported as
//                                        a single `done` (the composer then reveals the clauses itself, staggered).
//   loadContext(mode, signal)            The user's existing automations / shortcuts, trimmed to what the AI needs
//                                        to spot duplicates and conflicts (used when the host passes no `context`).

import type { ActionStep, AutomationInput, AutomationsTopic, ShortcutsTopic } from '$lib/types/extras';
import type { AutomationDraft } from '$lib/types/ai';
import { api, ApiError } from '$lib/core/api';
import { sse } from '$lib/core/sse';
import { fromDraft } from './triggers';
import { guessLook } from './templates';

export type ComposerMode = 'automation' | 'shortcut';
export type Look = { icon: string; color: string };
export type DraftStage = 'name' | 'trigger' | 'conditions' | 'steps';

/** One answer to an uncertain slot. `patch` (preferred) is merged into the draft as-is; otherwise `value` (or the
 *  label) is written at the slot's `path` when that path exists, else the composer re-drafts with the answer. */
export interface SlotOption {
  label: string;
  value?: unknown;
  /** the word(s) the clause shows once this is picked ("Any game" → "a game"); defaults to the label */
  token?: string;
  patch?: Partial<AutomationInput> & { look?: Partial<Look> };
  /** the explanation once this is picked (a local patch would otherwise leave the old guess in the text) */
  explanation?: string;
  /** the conflicts once this is picked; omitted = keep the current ones */
  conflicts?: DraftConflict[];
}

/** Something the AI had to guess ("which app counts as gaming?"). `path` is a dotted path into the draft
 *  (`trigger`, `trigger.app`, `conditions.0`, `actions.1.args.mode`, `name`); `token` is the word(s) in the clause
 *  it guessed, shown as a tappable token. */
export interface UncertainSlot {
  path: string;
  question: string;
  options: SlotOption[];
  token?: string;
  /** the label the user picked (client-side) */
  answer?: string;
}

/** An existing item the draft duplicates or fights with, plus an optional "change it instead" version of it. */
export interface DraftConflict {
  id: string;
  name: string;
  kind: 'duplicate' | 'conflict';
  message: string;
  /** what "Change X instead" would do, as short sentences */
  changes?: string[];
  update?: AutomationInput;
}

export interface ComposerContextItem {
  id: string;
  name: string;
  trigger?: unknown;
  actions?: unknown[];
}

export interface DraftRequest {
  text: string;
  context?: ComposerContextItem[];
  /** refine this draft instead of starting over */
  base?: AutomationInput;
  /** answers to uncertain slots the client couldn't apply itself */
  answers?: { path: string; question: string; answer: string }[];
}

export interface ComposerResult {
  draft: AutomationInput;
  look: Look;
  explanation: string;
  warnings: string[];
  uncertain: UncertainSlot[];
  conflicts: DraftConflict[];
  model?: string;
}

export type DraftEvent =
  | { type: 'stage'; stage: DraftStage; draft: AutomationInput; look?: Look }
  | { type: 'delta'; text: string }
  | { type: 'done'; result: ComposerResult; streamed: boolean };

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === 'object' ? (v as Raw) : {});

const shortcutInput = (s: Raw): AutomationInput => ({
  name: String(s.name ?? ''),
  enabled: true,
  trigger: { type: 'manual' },
  conditions: [],
  actions: Array.isArray(s.actions) ? (s.actions as ActionStep[]) : [],
  cooldown_s: 0,
  allow_dangerous: false,
  notify: false,
});

function automationInput(a: Raw): AutomationInput {
  const d = { name: '', enabled: true, actions: [], cooldown_s: 60, ...a } as unknown as AutomationDraft & Raw;
  const input = fromDraft(d);
  if (!a.trigger) input.trigger = { type: 'manual' };
  return input;
}

function lookOf(mode: ComposerMode, src: Raw, input: AutomationInput): Look {
  const g = guessLook(input.name, input.actions);
  const l = obj(src.look);
  return { icon: String(src.icon || l.icon || g.icon), color: String(src.color || l.color || g.color) };
}

const options = (v: unknown): SlotOption[] =>
  (Array.isArray(v) ? v : [])
    .map((o) => {
      if (typeof o === 'string') return { label: o };
      const r = obj(o) as unknown as SlotOption & { conflicts?: unknown };
      return { ...r, explanation: typeof r.explanation === 'string' ? r.explanation : undefined, conflicts: Array.isArray(r.conflicts) ? conflictsOf(r.conflicts) : undefined };
    })
    .filter((o) => typeof o?.label === 'string' && o.label.length > 0);

export const slotsOf = (v: unknown): UncertainSlot[] =>
  (Array.isArray(v) ? v : [])
    .map((s) => {
      const r = obj(s);
      return { path: String(r.path ?? ''), question: String(r.question ?? ''), token: typeof r.token === 'string' ? r.token : undefined, options: options(r.options) };
    })
    .filter((s) => s.question && s.options.length);

function conflictsOf(v: unknown): DraftConflict[] {
  return (Array.isArray(v) ? v : [])
    .map((c) => {
      const r = obj(c);
      return {
        id: String(r.id ?? ''),
        name: String(r.name ?? ''),
        kind: r.kind === 'conflict' ? 'conflict' : 'duplicate',
        message: String(r.message ?? ''),
        changes: Array.isArray(r.changes) ? r.changes.map(String) : undefined,
        update: r.update && typeof r.update === 'object' ? (r.update as AutomationInput) : undefined,
      } as DraftConflict;
    })
    .filter((c) => c.id && c.message);
}

/** Normalise either endpoint's JSON answer. */
export function toResult(mode: ComposerMode, j: Raw): ComposerResult {
  const src = obj(mode === 'shortcut' ? j.shortcut : j.automation);
  const draft = mode === 'shortcut' ? shortcutInput(src) : automationInput(src);
  return {
    draft,
    look: lookOf(mode, src, draft),
    explanation: String(j.explanation ?? ''),
    warnings: Array.isArray(j.warnings) ? j.warnings.map(String) : [],
    uncertain: slotsOf(j.uncertain),
    conflicts: conflictsOf(j.conflicts),
    model: typeof j.model === 'string' ? j.model : undefined,
  };
}

export async function streamDraft(mode: ComposerMode, req: DraftRequest, on: (e: DraftEvent) => void, signal?: AbortSignal): Promise<ComposerResult> {
  const body: Raw = { text: req.text };
  if (req.context?.length) body.context = mode === 'shortcut' ? { shortcuts: req.context } : { automations: req.context };
  if (req.base) body.base = mode === 'shortcut' ? { name: req.base.name, actions: req.base.actions } : req.base;
  if (req.answers?.length) body.answers = req.answers;
  if (mode === 'shortcut') body.kind = 'shortcut';
  let result: ComposerResult | null = null;
  let streamed = false;
  for await (const ev of sse(`/ai/${mode}?stream=1`, body, { signal })) {
    const j = obj(ev.json);
    if (ev.event === 'draft') {
      streamed = true;
      const src = obj(mode === 'shortcut' ? j.shortcut : j.automation);
      const draft = mode === 'shortcut' ? shortcutInput(src) : automationInput(src);
      const stage = (['name', 'trigger', 'conditions', 'steps'].includes(String(j.stage)) ? j.stage : 'steps') as DraftStage;
      on({ type: 'stage', stage, draft, look: src.icon || src.color ? lookOf(mode, src, draft) : undefined });
    } else if (ev.event === 'delta') {
      streamed = true;
      if (typeof j.text === 'string') on({ type: 'delta', text: j.text });
    } else if (ev.event === 'error') {
      throw new ApiError(500, 'internal' as ApiError['code'], String(j.error ?? (ev.data || 'The AI couldn’t draft that')), j);
    } else if ((ev.event === 'done' || ev.event === 'message') && (j.automation || j.shortcut)) {
      result = toResult(mode, j);
      on({ type: 'done', result, streamed });
    } else if (ev.event === 'message' && j.error) {
      throw new ApiError(500, 'internal' as ApiError['code'], String(j.error), j);
    }
  }
  if (!result) throw new Error('The AI didn’t send a draft. Try again.');
  return result;
}

// ---------------------------------------------------------------- context

const ctxCache: Partial<Record<ComposerMode, { at: number; items: ComposerContextItem[] }>> = {};

export async function loadContext(mode: ComposerMode, signal?: AbortSignal): Promise<ComposerContextItem[]> {
  const hit = ctxCache[mode];
  if (hit && Date.now() - hit.at < 30_000) return hit.items;
  try {
    const items =
      mode === 'shortcut'
        ? ((await api.get<ShortcutsTopic>('/shortcuts', { signal })).shortcuts ?? []).map((s) => ({ id: s.id, name: s.name, actions: s.actions }))
        : ((await api.get<AutomationsTopic>('/automations', { signal })).automations ?? []).map((a) => ({ id: a.id, name: a.name, trigger: a.trigger, actions: a.actions }));
    ctxCache[mode] = { at: Date.now(), items };
    return items;
  } catch {
    return [];
  }
}
