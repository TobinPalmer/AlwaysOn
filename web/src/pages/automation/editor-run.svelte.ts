// Reactive state for an in-editor run ("Test Now" on a draft, or "Run Now" on the saved automation),
// fed by run.ts events and rendered by EditorRun.svelte.

import type { ActionStep, RunResult, StepResult } from '$lib/types/extras';
import type { RunEvent } from './run';

export type RunKind = 'test' | 'run';

export class EditorRunState {
  kind = $state<RunKind | null>(null);
  steps = $state<ActionStep[]>([]);
  current = $state(-1);
  results = $state<(StepResult | undefined)[]>([]);
  result = $state<RunResult | null>(null);
  error = $state<string | null>(null);
  running = $state(false);
  /** shown while waiting for a fire-and-forget run to report back */
  waiting = $state(false);
  started = 0;
  #ctl: AbortController | null = null;

  get signal() {
    return this.#ctl?.signal;
  }

  start(kind: RunKind, steps: ActionStep[]) {
    this.#ctl?.abort();
    this.#ctl = new AbortController();
    this.kind = kind;
    this.steps = steps;
    this.current = -1;
    this.results = [];
    this.result = null;
    this.error = null;
    this.running = true;
    this.waiting = false;
    this.started = Date.now();
  }

  on = (e: RunEvent) => {
    if (e.type === 'start') this.current = e.index;
    else if (e.type === 'step') {
      const next = [...this.results];
      next[e.index] = e.step;
      this.results = next;
    } else this.finish(e.result);
  };

  finish(r: RunResult) {
    this.result = r;
    // a result that arrived without step events (topic fallback): fill the rows in from it
    if (!this.results.some(Boolean)) this.results = r.steps.slice();
    this.current = -1;
    this.running = false;
    this.waiting = false;
  }

  fail(message: string) {
    this.error = message;
    this.current = -1;
    this.running = false;
    this.waiting = false;
  }

  abort() {
    this.#ctl?.abort();
    this.#ctl = null;
    this.running = false;
    this.waiting = false;
  }

  clear() {
    this.abort();
    this.kind = null;
    this.result = null;
    this.error = null;
    this.results = [];
  }
}
