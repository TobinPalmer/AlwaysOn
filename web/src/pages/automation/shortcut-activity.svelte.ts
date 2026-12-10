// Shortcut runs that outlive the page (the Live Activity behind <ShortcutActivity>).
//
//   activity.runs[id]          per-shortcut run state: phase, done/total, "Dimming the screen…" label
//   activity.live              the run to show in the banner (longest-running first), or null
//   runShortcut(s, opts)       stream a run (POST /shortcuts/{id}/run, SSE progress) and keep `activity` current.
//                              With ask-at-run `inputs` it runs the steps one by one through /actions with the
//                              answers filled in (the agent can't take run-time values yet: see backend gaps).
//   askFields(s, specs)        the arguments a shortcut asks for at run time (`step.ask`), with editors
//   applyInputs(steps, inputs) the steps with the answers filled in
//   activity.history[id]       this session's finished runs, newest first (recordRun)
//   shortcutRuns(s)            run history: GET /shortcuts/{id}/runs?limit= when the agent has it (backend gap:
//                              not in docs/API.md), else this session's runs + `last_result`
//
// Module-level on purpose: navigating away from Shortcuts doesn't lose the progress, and any page (or the app
// shell) can mount <ShortcutActivity /> to show it.

import type { ActionSpec } from '$lib/types/core';
import type { ActionStep, RunResult, Shortcut } from '$lib/types/extras';
import { haptic } from '$lib/core/haptics';
import { api, ApiError } from '$lib/core/api';
import { metaFor, stepTitle, type ArgField } from './catalog';
import { streamRun, testSteps, type RunEvent } from './run';
import { runningLabel } from './shortcutRun';

/** A step may carry `ask`: the argument names to ask for each time the shortcut runs (scedit marks them). */
export type AskStep = ActionStep & { ask?: string[] };
/** Answers keyed by step index, then argument name. */
export type RunInputs = Record<number, Record<string, unknown>>;

export interface RunState {
  id: string;
  name: string;
  icon: string;
  color: string;
  phase: 'run' | 'ok' | 'fail';
  done: number;
  total: number;
  label: string;
  started: number;
  ended?: number;
  token: number;
}

const LINGER_MS = 1800;
/** Runs shorter than this never show the banner (the tile's own progress is enough). */
export const LONG_RUN_MS = 1200;

class Activity {
  runs = $state<Record<string, RunState>>({});
  /** ticks while something runs, so `live` can switch on after LONG_RUN_MS */
  now = $state(Date.now());
  /** app-wide <ShortcutActivity global /> instances: while one is mounted, page-level ones stay hidden */
  globalHosts = $state(0);
  /** finished runs this session, per shortcut, newest first (max 10): run history when the agent has none */
  history = $state<Record<string, RunResult[]>>({});
  #timer: ReturnType<typeof setInterval> | undefined;

  /** The run to show in the banner: anything running past LONG_RUN_MS, or one that just finished after a long run. */
  get live(): RunState | null {
    const all = Object.values(this.runs).filter((r) => (r.phase === 'run' ? this.now - r.started >= LONG_RUN_MS : (r.ended ?? 0) - r.started >= LONG_RUN_MS));
    return all.sort((a, b) => a.started - b.started)[0] ?? null;
  }
  get running() {
    return Object.values(this.runs).filter((r) => r.phase === 'run').length;
  }

  progress(st: RunState | undefined) {
    if (!st) return 0;
    return st.phase === 'ok' ? 1 : Math.max(st.phase === 'run' ? 0.06 : 0, st.total ? st.done / st.total : 0);
  }
  meta(st: RunState | undefined) {
    return !st ? undefined : st.phase === 'run' ? st.label : st.phase === 'ok' ? 'Done' : 'Didn’t finish';
  }

  tickOn() {
    if (this.#timer) return;
    this.#timer = setInterval(() => {
      this.now = Date.now();
      if (!Object.keys(this.runs).length) {
        clearInterval(this.#timer);
        this.#timer = undefined;
      }
    }, 250);
  }
}

export const activity = new Activity();
let tokens = 0;

/** Arguments marked ask-at-run, as editors (falls back to a text field for unknown args). */
export function askFields(steps: AskStep[], specs?: ActionSpec[]): { index: number; step: AskStep; title: string; fields: ArgField[] }[] {
  const out: { index: number; step: AskStep; title: string; fields: ArgField[] }[] = [];
  steps.forEach((step, index) => {
    if (!step.ask?.length) return;
    const meta = metaFor(step.action, specs);
    const fields = step.ask.map((k): ArgField => meta.fields?.find((f) => f.key === k) ?? { key: k, label: k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()), kind: 'text', def: String(step.args?.[k] ?? '') });
    out.push({ index, step, title: meta.title, fields });
  });
  return out;
}

export const asksAtRun = (s: Pick<Shortcut, 'actions'>) => (s.actions as AskStep[]).some((a) => a.ask?.length);

export function applyInputs(steps: ActionStep[], inputs: RunInputs): ActionStep[] {
  return steps.map((s, i) => {
    const { ask: _ask, ...rest } = s as AskStep;
    void _ask;
    return inputs[i] ? { ...rest, args: { ...(rest.args ?? {}), ...inputs[i] } } : rest;
  });
}

export interface RunOpts {
  confirm?: boolean;
  inputs?: RunInputs;
  specs?: ActionSpec[];
  /** shortcut names for "Running Mine overnight…" labels on shortcut.run steps */
  names?: Record<string, string>;
}

/** Run a shortcut with live progress in `activity`. Resolves with the result (null if only acknowledged); throws if it couldn't start. */
export async function runShortcut(s: Shortcut, o: RunOpts = {}): Promise<RunResult | null> {
  if (activity.runs[s.id]?.phase === 'run') return null;
  const token = ++tokens;
  const steps = o.inputs ? applyInputs(s.actions, o.inputs) : s.actions;
  const label = (i: number) => runningLabel(steps[i], o.specs, o.names);
  activity.runs[s.id] = { id: s.id, name: s.name, icon: s.icon, color: s.color, phase: 'run', done: 0, total: steps.length, label: label(0), started: Date.now(), token };
  activity.now = Date.now();
  activity.tickOn();
  const mine = () => (activity.runs[s.id]?.token === token ? activity.runs[s.id] : null);
  const on = (e: RunEvent) => {
    const st = mine();
    if (!st) return;
    if (e.type === 'start') {
      st.total = e.total || st.total;
      st.label = label(e.index);
    } else if (e.type === 'step') {
      st.done = e.index + 1;
      if (e.step.ok && st.done < st.total) haptic('tick');
      if (st.done < st.total) st.label = label(st.done);
    }
  };
  const settle = () =>
    setTimeout(() => {
      if (activity.runs[s.id]?.token === token) delete activity.runs[s.id];
    }, LINGER_MS);
  try {
    const res = o.inputs
      ? { ...(await testSteps(steps, on)), reason: 'manual' }
      : await streamRun(`/shortcuts/${encodeURIComponent(s.id)}/run`, o.confirm ? { confirm: true } : {}, on);
    if (res) recordRun(s.id, res);
    const st = mine();
    const ok = res ? res.ok : true;
    if (st) activity.runs[s.id] = { ...st, phase: ok ? 'ok' : 'fail', done: ok ? st.total : st.done, ended: Date.now() };
    settle();
    return res;
  } catch (e) {
    const st = mine();
    if (st) activity.runs[s.id] = { ...st, phase: 'fail', ended: Date.now() };
    settle();
    throw e;
  }
}

/** Remember a finished run for this session's history (deduplicated by timestamp). */
export function recordRun(id: string, res: RunResult) {
  const cur = activity.history[id] ?? [];
  if (cur.some((r) => r.ts === res.ts)) return;
  activity.history[id] = [res, ...cur].slice(0, 10);
}

/** set once the agent answers 404 for /shortcuts/{id}/runs, so we stop asking */
let runsMissing = false;

/**
 * A shortcut's recent runs, newest first. `complete` is false when the agent has no run history endpoint
 * (GET /shortcuts/{id}/runs isn't in docs/API.md yet) and the list is only this session's runs + `last_result`.
 */
export async function shortcutRuns(s: Pick<Shortcut, 'id' | 'last_result'>, limit = 10, signal?: AbortSignal): Promise<{ runs: RunResult[]; complete: boolean }> {
  if (!runsMissing) {
    try {
      const r = await api.get<{ runs: RunResult[] }>(`/shortcuts/${encodeURIComponent(s.id)}/runs`, { query: { limit }, signal });
      return { runs: (r.runs ?? []).slice(0, limit), complete: true };
    } catch (e) {
      if (signal?.aborted) throw e;
      if (e instanceof ApiError && (e.status === 404 || e.status === 501 || e.code === 'not_found' || e.unsupported)) runsMissing = true;
    }
  }
  const seen = new Set<number>();
  const runs = [...(activity.history[s.id] ?? []), ...(s.last_result ? [s.last_result] : [])]
    .filter((r) => (seen.has(r.ts) ? false : (seen.add(r.ts), true)))
    .sort((a, b) => b.ts - a.ts)
    .slice(0, limit);
  return { runs, complete: false };
}

/** "Stopped at Set volume" for a failed result. */
export function failedStep(res: RunResult, specs?: ActionSpec[]): string | undefined {
  const bad = res.steps.find((x) => !x.ok);
  return bad ? `${stepTitle({ action: bad.action }, specs)}: ${bad.error ?? 'failed'}` : undefined;
}
