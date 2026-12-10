// AI helpers (ao-ai, docs/API.md "AI"). Thin, typed wrappers over the agent endpoints:
//
//   ask(question, {topic, data}, signal?, {onActions?})
//                                  POST /ai/ask  → SSE  meta → delta* → actions? → done | error
//                                  yields text; proposals (from `actions` or `done.actions`) go to
//                                  onActions once — render them with <ProposalChips>
//   command(text)                  POST /ai/command → {reply, actions (need confirm), executed}
//   confirmProposal(id)            POST /ai/actions/confirm {proposal_id}
//
// Proposals come back as `ProposedAction` so the UI can treat them like plain actions; when
// `proposal_id` is set, running it goes through /ai/actions/confirm (server-side audit trail).

import type { ActionSpec } from '$lib/types/core';
import type { AiBriefing, AiBriefingResponse, AiCommandResponse, Proposal } from '$lib/types/ai';
import type { PerfState, SystemSample } from '$lib/types/system';
import type { MinerStatus } from '$lib/types/miner';
import { api } from './api';
import { runAction } from './actions';
import { sse } from './sse';
import { topic } from './live.svelte.js';

export interface AskContext {
  /** what the user is looking at, e.g. "system", "miner", "process" (→ `topic` in /ai/ask) */
  topic?: string;
  /** card title, shown in the sheet header */
  title?: string;
  /** the data shown on the card (kept small) */
  data?: unknown;
  /** suggested follow-up questions shown as chips under the first answer (ExplainSheet) */
  followups?: string[];
}

/** Generic follow-ups for a topic when the caller didn't supply any (ExplainSheet chips). */
export function defaultFollowups(topic: string | undefined): string[] {
  const t = (topic ?? '').toLowerCase();
  if (t.startsWith('system') || t === 'processes') return ['What is using the most CPU?', 'Are these temperatures safe?', 'How do I make it quieter?'];
  if (t.startsWith('miner')) return ['Is mining worth it today?', 'Why did the hashrate change?', 'How can I lower the temperature?'];
  if (t.startsWith('packages') || t.startsWith('updates')) return ['Which updates matter most?', 'Do any need a restart?', 'Is it safe to install all?'];
  if (t.startsWith('calendar')) return ['What else is on today?', 'When am I free next?'];
  if (t.startsWith('weather')) return ['Will it rain later?', 'What about tomorrow?'];
  if (t.startsWith('battery')) return ['How is my battery health?', 'Should I keep the 80% limit?'];
  if (t.startsWith('media')) return ['What else is playing?', 'Switch output to headphones?'];
  if (t.startsWith('network')) return ['Is anything hogging bandwidth?', 'Is my connection healthy?'];
  if (t.startsWith('storage') || t.startsWith('disk')) return ['What is filling my disk?', 'What can I safely delete?'];
  if (t.startsWith('alerts') || t.startsWith('timeline')) return ['Do any of these need action?', 'What happened overnight?'];
  return ['What should I do about this?', 'Is anything unusual?'];
}

/** Sent with free-form questions (command bar) so the model attributes symptoms instead of
 *  listing stats: "why is my fan loud" → the process driving the load → the fan reading. */
export const CAUSAL_INSTRUCTIONS =
  'Answer the question directly in 2-4 short sentences, like a knowledgeable friend. ' +
  'Use the live facts in `facts` to find the cause: name the specific process or feature responsible ' +
  '(e.g. a miner or app) and chain cause to effect (process -> CPU/GPU load -> temperature -> fan rpm or battery drain) with the real numbers. ' +
  'Do not dump a status report, do not repeat the question, and only say everything is normal if no fact explains the symptom. ' +
  'When an action would fix it (pause the miner, switch performance mode, end a process), propose it.';

export interface LiveFacts {
  cpu?: { usage: number; temp_c: number | null };
  gpu?: { name: string; usage: number | null; temp_c: number | null; power_w: number | null; fan_pct: number | null };
  fans?: { name: string; rpm: number }[];
  top_cpu?: { name: string; pid: number; cpu: number }[];
  miner?: { state: string; mining: string[]; power_w: number | null; gpu_usage: number | null };
  perf_mode?: string | null;
}

const round = (n: number | null | undefined, d = 0) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 10 ** d) / 10 ** d);

async function current<T>(name: string, path: string): Promise<T | undefined> {
  const cached = topic<T>(name).value;
  if (cached !== undefined) return cached;
  try {
    return await api.get<T>(path, { timeoutMs: 2500 });
  } catch {
    return undefined;
  }
}

/** A compact snapshot of what's driving load/heat/noise right now (system + miner + perf). Never throws. */
export async function liveFacts(): Promise<LiveFacts> {
  const [sys, miner, perf] = await Promise.all([
    current<SystemSample>('system', '/system'),
    current<MinerStatus>('miner', '/miner'),
    current<PerfState>('perf', '/perf'),
  ]);
  const f: LiveFacts = {};
  if (sys) {
    f.cpu = { usage: round(sys.cpu?.usage) ?? 0, temp_c: round(sys.cpu?.temp_c) };
    const g = sys.gpu?.[0];
    if (g) f.gpu = { name: g.name, usage: round(g.usage), temp_c: round(g.temp_c), power_w: round(g.power_w), fan_pct: round(g.fan_pct) };
    if (sys.fans?.length) f.fans = sys.fans.map((x) => ({ name: x.name, rpm: Math.round(x.rpm) }));
    if (sys.top?.cpu?.length) f.top_cpu = sys.top.cpu.slice(0, 5).map((p) => ({ name: p.name, pid: p.pid, cpu: round(p.cpu, 1) ?? 0 }));
  }
  if (miner) {
    f.miner = {
      state: miner.state,
      mining: (miner.coins ?? []).filter((c) => c.running).map((c) => `${c.symbol} on ${c.device.toUpperCase()}${c.hashrate_text ? ` at ${c.hashrate_text}` : ''}`),
      power_w: round(miner.power_w),
      gpu_usage: round(miner.gpu?.usage),
    };
  }
  if (perf) f.perf_mode = perf.mode;
  return f;
}

export interface AskOptions {
  /** proposals the model returned (status 'proposed'), delivered once before the generator ends */
  onActions?: (actions: ProposedAction[]) => void;
}

/** Normalise a Proposal[] (or anything else) from an SSE payload into pending ProposedActions. */
export function proposalsFrom(v: unknown): ProposedAction[] {
  const arr = Array.isArray(v) ? v : v && typeof v === 'object' && Array.isArray((v as { actions?: unknown }).actions) ? (v as { actions: unknown[] }).actions : [];
  return (arr as Proposal[]).filter((p) => p && typeof p === 'object' && p.action && (!p.status || p.status === 'proposed')).map(fromProposal);
}

export async function* ask(question: string, context?: AskContext, signal?: AbortSignal, opts?: AskOptions): AsyncGenerator<string> {
  const body = {
    topic: context?.topic ?? context?.title ?? 'general',
    question: question || undefined,
    data: context?.data ?? null,
  };
  let delivered = false;
  const deliver = (v: unknown) => {
    if (delivered || !opts?.onActions) return;
    const list = proposalsFrom(v);
    if (!list.length) return;
    delivered = true;
    opts.onActions(list);
  };
  for await (const ev of sse('/ai/ask', body, { signal })) {
    if (ev.event === 'done') {
      deliver(ev.json);
      return;
    }
    if (ev.event === 'actions') {
      deliver(ev.json);
      continue;
    }
    if (ev.event === 'meta') continue;
    if (ev.event === 'error') {
      const j = ev.json as { error?: string } | undefined;
      if (j?.error === 'cancelled') return;
      throw new Error(j?.error ?? (ev.data || 'The assistant ran into a problem'));
    }
    const j = ev.json as { text?: string; delta?: string } | string | undefined;
    if (typeof j === 'string') yield j;
    else if (j && typeof j === 'object') {
      const piece = j.text ?? j.delta;
      if (piece) yield piece;
    } else if (ev.data) yield ev.data;
  }
}

export interface ProposedAction {
  /** action id (or proposal id when proposal_id is set — unique per chip) */
  id: string;
  /** action id from GET /actions */
  action: string;
  title: string;
  args?: Record<string, unknown>;
  dangerous?: boolean;
  /** how a `dangerous` chip is styled: 'confirm' = still hold-to-confirm but accent-tinted (e.g. a
   *  scheduled update install — consequential, not destructive); 'destructive' (default) = red */
  tone?: 'confirm' | 'destructive';
  reason?: string;
  proposal_id?: string;
}

export interface CommandResult {
  reply?: string;
  actions: ProposedAction[];
  /** safe actions the server already ran */
  ran: { id: string; ok: boolean; title?: string }[];
}

export const fromProposal = (p: Proposal): ProposedAction => ({
  id: p.proposal_id ?? p.action,
  action: p.action,
  title: p.title,
  args: p.args,
  dangerous: p.dangerous,
  reason: p.reason,
  proposal_id: p.proposal_id || undefined,
});

export async function command(text: string, signal?: AbortSignal): Promise<CommandResult> {
  const r = await api.post<AiCommandResponse>('/ai/command', { text, execute: true }, { signal, timeoutMs: 60000 });
  return {
    reply: r.reply,
    actions: (r.actions ?? []).filter((p) => p.status === 'proposed').map(fromProposal),
    ran: (r.executed ?? []).map((p) => ({ id: p.proposal_id, ok: p.status === 'executed', title: p.title })),
  };
}

/** Run a proposed action (via the proposal audit trail when there is one). */
export async function runProposed(a: ProposedAction): Promise<unknown> {
  if (a.proposal_id) {
    const r = await api.post<Proposal>('/ai/actions/confirm', { proposal_id: a.proposal_id }, { timeoutMs: 30000 });
    if (r && r.status === 'failed') throw new Error(r.error ?? `${a.title} failed`);
    return r?.result;
  }
  return runAction(a.action, a.args ?? {}, { silent: true });
}

export async function briefing(): Promise<AiBriefing | null> {
  return (await api.get<AiBriefingResponse>('/ai/briefing')).briefing;
}

export async function refreshBriefing(): Promise<AiBriefing | null> {
  const r = await api.post<AiBriefingResponse | AiBriefing>('/ai/briefing/refresh', {}, { timeoutMs: 90000 });
  return r && 'briefing' in r ? r.briefing : (r as AiBriefing);
}

export type { ActionSpec };
