// Live run progress for automations and shortcuts, plus client-side test runs.
//
//   streamRun(path, body, onEvent)   POST a run endpoint with `?stream=1` + `Accept: text/event-stream`. A streaming agent sends
//                                    `start {index, action, total}` → `step {index, ...StepResult}` → `done RunResult`.
//                                    Agents that don't stream yet answer plain JSON: a RunResult (shortcuts, which
//                                    wait) or `{ok, started}` (automations, fire-and-forget) — returned as-is so the
//                                    caller can fall back to watching the topic.
//   testSteps(steps, onEvent)        Run a draft's steps once, in order, through POST /actions/{id} (real calls),
//                                    ignoring trigger, conditions and delays. Honours continue_on_error. Run Shortcut steps
//                                    run the nested shortcut's steps too when the caller can look shortcuts up.
//   waitForRun(get, since)           Poll a getter (e.g. the live topic's last_run_ms) until a run newer than `since`.

import type { ActionStep, RunResult, StepResult } from '$lib/types/extras';
import { sse } from '$lib/core/sse';
import { api, ApiError } from '$lib/core/api';

export type RunEvent =
  | { type: 'start'; index: number; action: string; total: number }
  | { type: 'step'; index: number; step: StepResult }
  | { type: 'done'; result: RunResult };

export const isRunResult = (v: unknown): v is RunResult => !!v && typeof v === 'object' && Array.isArray((v as RunResult).steps) && typeof (v as RunResult).ok === 'boolean';

/** POST a run endpoint with streaming progress. Resolves with the final RunResult, or `null` when the agent only
 *  acknowledged the start (`{ok, started}`), in which case the caller should watch the topic for the outcome. */
export async function streamRun(path: string, body: unknown, on: (e: RunEvent) => void, signal?: AbortSignal): Promise<RunResult | null> {
  let final: RunResult | null = null;
  // `?stream=1` as well as the Accept header: api.ts currently overwrites Accept with application/json
  // (reported as a shared issue), and a query flag is easy for the agent to honour either way.
  const url = `${path}${path.includes('?') ? '&' : '?'}stream=1`;
  for await (const ev of sse(url, body ?? {}, { signal })) {
    const j = ev.json as Record<string, unknown> | undefined;
    if (ev.event === 'start' && j) on({ type: 'start', index: Number(j.index ?? 0), action: String(j.action ?? ''), total: Number(j.total ?? 0) });
    else if (ev.event === 'step' && j) {
      const { index, ...step } = j;
      on({ type: 'step', index: Number(index ?? 0), step: step as unknown as StepResult });
    } else if (ev.event === 'error') {
      throw new ApiError(500, 'internal' as ApiError['code'], (j?.error as string) ?? (ev.data || 'The run failed'), j);
    } else if ((ev.event === 'done' || ev.event === 'message') && isRunResult(j)) {
      final = j;
      on({ type: 'done', result: j });
    }
  }
  return final;
}

/** Nested Run Shortcut steps go this deep at most (the editor already refuses loops; this is the backstop). */
const MAX_DEPTH = 4;

export interface TestOpts {
  /** look up a shortcut by id: Run Shortcut steps then run its steps here, one by one, instead of asking the agent */
  shortcut?: (id: string) => { name: string; actions: ActionStep[] } | undefined;
}

async function testStep(s: ActionStep, o: TestOpts, depth: number, seen: string[], signal?: AbortSignal): Promise<StepResult> {
  if (s.action === 'shortcut.run' && o.shortcut) {
    const id = String(s.args?.id ?? '');
    const t = o.shortcut(id);
    if (!t) return { action: s.action, ok: false, error: id ? 'That shortcut doesn’t exist any more' : 'Choose a shortcut to run' };
    if (seen.includes(id)) return { action: s.action, ok: false, error: `“${t.name}” would run itself again, so it stopped` };
    if (depth >= MAX_DEPTH) return { action: s.action, ok: false, error: 'Shortcuts are nested too deeply' };
    let done = 0;
    for (const a of t.actions) {
      if (signal?.aborted) throw new ApiError(0, 'aborted', 'Cancelled');
      const r = await testStep(a, o, depth + 1, [...seen, id], signal);
      done++;
      if (!r.ok && !a.continue_on_error) return { action: s.action, ok: false, result: { shortcut: t.name, steps: done }, error: `${t.name}: ${r.error ?? 'a step failed'}` };
    }
    return { action: s.action, ok: true, result: { shortcut: t.name, steps: done } };
  }
  const res = await api.post<{ result?: unknown }>(`/actions/${encodeURIComponent(s.action)}`, s.args ?? {}, { signal });
  return { action: s.action, ok: true, result: res?.result };
}

/** Run steps one by one via the actions registry (what "Test Now" does for unsaved drafts). With `opts.shortcut`, Run
 *  Shortcut steps run the nested shortcut's steps here too (depth-guarded), reported as one step. */
export async function testSteps(steps: ActionStep[], on: (e: RunEvent) => void, signal?: AbortSignal, opts: TestOpts = {}): Promise<RunResult> {
  const t0 = Date.now();
  const out: StepResult[] = [];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (signal?.aborted) break;
    on({ type: 'start', index: i, action: s.action, total: steps.length });
    let r: StepResult;
    try {
      r = await testStep(s, opts, 0, [], signal);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'aborted') break;
      r = { action: s.action, ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    out.push(r);
    on({ type: 'step', index: i, step: r });
    if (!r.ok && !s.continue_on_error) break;
  }
  const result: RunResult = { ok: out.length === steps.length && out.every((x) => x.ok), ts: t0, duration_ms: Date.now() - t0, reason: 'test run', steps: out };
  on({ type: 'done', result });
  return result;
}

/** Resolve when `get()` reports a run newer than `since` (or reject after `timeoutMs`). */
export function waitForRun<T>(get: () => { ts: number | null | undefined; value: T }, since: number, timeoutMs = 120_000): Promise<T> {
  return new Promise((res, rej) => {
    const t0 = Date.now();
    const tick = () => {
      const v = get();
      if ((v.ts ?? 0) >= since) return res(v.value);
      if (Date.now() - t0 > timeoutMs) return rej(new Error('No result yet. It may still be running on the PC.'));
      setTimeout(tick, 250);
    };
    tick();
  });
}
