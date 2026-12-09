// AI helpers (ao-ai). Contract the UI expects (tolerant to small variations):
//
//   POST /api/v1/ai/ask      {question, context?}  → text/event-stream
//        data: {"delta":"partial text"}  (also accepts {"text"} / {"content"} / plain text lines)
//        event: done
//        event: error  data: {"error":"..."}
//   POST /api/v1/ai/command  {text}  → {reply, actions:[{id,title,args,dangerous}]}

import type { ActionSpec } from '$lib/types/core';
import { api } from './api';
import { sse } from './sse';

export interface AskContext {
  /** what the user is looking at, e.g. "system", "miner" */
  topic?: string;
  /** card title */
  title?: string;
  /** the data shown on the card (kept small) */
  data?: unknown;
}

export async function* ask(question: string, context?: AskContext, signal?: AbortSignal): AsyncGenerator<string> {
  for await (const ev of sse('/ai/ask', { question, context }, { signal })) {
    if (ev.event === 'done') return;
    if (ev.event === 'error') {
      const j = ev.json as { error?: string } | undefined;
      throw new Error(j?.error ?? (ev.data || 'The assistant ran into a problem'));
    }
    const j = ev.json as { delta?: string; text?: string; content?: string; answer?: string; done?: boolean } | string | undefined;
    if (typeof j === 'string') yield j;
    else if (j && typeof j === 'object') {
      const piece = j.delta ?? j.text ?? j.content ?? j.answer;
      if (piece) yield piece;
      if (j.done) return;
    } else if (ev.data) yield ev.data;
  }
}

export interface ProposedAction {
  id: string;
  title: string;
  args?: Record<string, unknown>;
  dangerous?: boolean;
}

export interface CommandResult {
  reply?: string;
  actions: ProposedAction[];
  /** some backends may run safe actions right away and report them */
  ran?: { id: string; ok: boolean; title?: string }[];
}

export async function command(text: string, signal?: AbortSignal): Promise<CommandResult> {
  const r = await api.post<Partial<CommandResult> & { proposed?: ProposedAction[] }>('/ai/command', { text }, { signal, timeoutMs: 60000 });
  return { reply: r.reply, actions: r.actions ?? r.proposed ?? [], ran: r.ran };
}

export type { ActionSpec };
