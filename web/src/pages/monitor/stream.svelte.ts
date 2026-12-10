// One streamed AI answer (ao-ai SSE: meta → delta* → actions? → done | error) with a smooth
// typewriter, proposals and cancellation. Used for process insight and the timeline digest.

import { sse } from '$lib/core/sse';
import { ApiError } from '$lib/core/api';
import { Typewriter } from '$lib/core/typewriter.svelte.js';
import type { Proposal } from '$lib/types/ai';

export class AiStream {
  tw = new Typewriter();
  running = $state(false);
  error = $state<string | null>(null);
  proposals = $state<Proposal[]>([]);
  meta = $state<Record<string, unknown> | null>(null);
  finishedAt = $state<number | null>(null);
  #ctl: AbortController | null = null;

  get started() {
    return this.running || !!this.tw.shown || !!this.error;
  }

  async start(path: string, body: unknown) {
    this.cancel();
    this.tw.reset();
    this.error = null;
    this.proposals = [];
    this.meta = null;
    this.finishedAt = null;
    this.running = true;
    const ctl = new AbortController();
    this.#ctl = ctl;
    try {
      for await (const ev of sse(path, body, { signal: ctl.signal })) {
        if (ctl.signal.aborted) return;
        const j = ev.json as Record<string, unknown> | unknown[] | undefined;
        if (ev.event === 'meta') this.meta = (j as Record<string, unknown>) ?? null;
        else if (ev.event === 'delta') {
          const t = (j as { text?: string } | undefined)?.text ?? (typeof j === 'string' ? j : ev.data);
          if (t) this.tw.push(t);
        } else if (ev.event === 'actions') this.proposals = Array.isArray(j) ? (j as Proposal[]) : [];
        else if (ev.event === 'done') {
          const d = j as { text?: string; actions?: Proposal[] } | undefined;
          if (!this.tw.target && d?.text) this.tw.push(d.text);
          if (d?.actions?.length) this.proposals = d.actions;
          this.finishedAt = Date.now();
        } else if (ev.event === 'error') {
          const e = (j as { error?: string } | undefined)?.error;
          if (e !== 'cancelled') this.error = e ?? 'The assistant ran into a problem.';
        }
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
    this.proposals = [];
    this.meta = null;
    this.finishedAt = null;
  }
}
