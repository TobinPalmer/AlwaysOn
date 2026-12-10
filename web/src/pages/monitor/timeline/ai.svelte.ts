// Streamed AI text for the timeline (digest + per-event explain) with proposals for ProposalChips.
// Explain prefers POST /ai/explain-event (gap: server-side ±10 min context + proposals) and falls back
// to /ai/ask topic `timeline.event` with the same context in `data` once the agent 404/501s it.

import { sse } from '$lib/core/sse';
import { ApiError } from '$lib/core/api';
import { ask, proposalsFrom, type ProposedAction } from '$lib/core/ai';
import { Typewriter } from '$lib/core/typewriter.svelte.js';

type Source = (signal: AbortSignal, onActions: (a: ProposedAction[]) => void) => AsyncGenerator<string>;

export class AiText {
  tw = new Typewriter();
  running = $state(false);
  error = $state<string | null>(null);
  actions = $state.raw<ProposedAction[]>([]);
  finishedAt = $state<number | null>(null);
  #ctl: AbortController | null = null;

  get started() {
    return this.running || !!this.tw.shown || !!this.error;
  }
  /** still typing (stream open or typewriter catching up) */
  get typing() {
    return this.running || (!!this.tw.shown && !this.tw.done);
  }

  async run(source: Source): Promise<boolean> {
    this.cancel();
    this.tw.reset();
    this.error = null;
    this.actions = [];
    this.finishedAt = null;
    this.running = true;
    const ctl = new AbortController();
    this.#ctl = ctl;
    let ok = false;
    try {
      for await (const piece of source(ctl.signal, (a) => (this.actions = a))) {
        if (ctl.signal.aborted) return false;
        this.tw.push(piece);
      }
      if (!ctl.signal.aborted) {
        this.finishedAt = Date.now();
        ok = !!this.tw.target;
        if (!ok) this.error = 'The assistant had nothing to say.';
      }
    } catch (e) {
      if (!ctl.signal.aborted) {
        if (e instanceof ApiError && e.unsupported) this.error = "AI isn't set up on this PC yet.";
        else if (e instanceof ApiError && e.offline) this.error = "Couldn't reach your PC.";
        else this.error = (e as Error)?.message || 'The assistant ran into a problem.';
      }
    } finally {
      if (this.#ctl === ctl) {
        this.running = false;
        this.tw.end();
        this.#ctl = null;
      }
    }
    return ok;
  }

  /** Show text that's already known (cached digest) without streaming. */
  show(text: string, at: number) {
    this.cancel();
    this.tw.reset();
    this.error = null;
    this.actions = [];
    this.tw.push(text);
    this.tw.end();
    this.finishedAt = at;
  }

  cancel() {
    this.#ctl?.abort();
    this.#ctl = null;
    if (this.running) {
      this.running = false;
      this.tw.end();
    }
  }

  reset() {
    this.cancel();
    this.tw.reset();
    this.error = null;
    this.actions = [];
    this.finishedAt = null;
  }
}

let explainEndpoint: boolean | null = null;

/** POST /ai/explain-event, else /ai/ask `timeline.event` with the same context. */
export function explainSource(body: Record<string, unknown>, question: string, title: string): Source {
  return async function* (signal, onActions) {
    if (explainEndpoint !== false) {
      try {
        let wrote = false;
        for await (const ev of sse('/ai/explain-event', body, { signal })) {
          explainEndpoint = true;
          const j = ev.json as Record<string, unknown> | unknown[] | string | undefined;
          if (ev.event === 'meta') continue;
          if (ev.event === 'actions') {
            const a = proposalsFrom(j);
            if (a.length) onActions(a);
            continue;
          }
          if (ev.event === 'error') {
            const err = (j as { error?: string } | undefined)?.error;
            if (err === 'cancelled') return;
            throw new Error(err ?? 'The assistant ran into a problem');
          }
          if (ev.event === 'done') {
            const d = j as { text?: string; actions?: unknown } | undefined;
            if (!wrote && d?.text) yield d.text;
            const a = proposalsFrom(d?.actions);
            if (a.length) onActions(a);
            return;
          }
          const piece = typeof j === 'string' ? j : ((j as { text?: string; delta?: string } | undefined)?.text ?? (j as { delta?: string } | undefined)?.delta);
          if (piece) {
            wrote = true;
            yield piece;
          }
        }
        return;
      } catch (e) {
        if (!(e instanceof ApiError && (e.status === 404 || e.status === 405 || e.unsupported))) throw e;
        explainEndpoint = false;
      }
    }
    yield* ask(question, { topic: 'timeline.event', title, data: body }, signal, { onActions });
  };
}

/** /ai/ask with the page's own counts — the model may only restate these numbers. */
export function digestSource(data: Record<string, unknown>, question: string): Source {
  return (signal) => ask(question, { topic: 'timeline.digest', title: 'Daily digest', data }, signal);
}
