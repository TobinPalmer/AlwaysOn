// Failure diagnosis for automation runs: one-tap fixes computed from the failing step, plus a streamed
// plain-language explanation from the assistant (POST /ai/ask, topic `automation.diagnose`).
// Used by RunDetail and the editor's failure banner.

import type { ActionStep, Automation, AutomationInput, RunResult } from '$lib/types/extras';
import type { IconName } from '$lib/ui/icons';
import { ask } from '$lib/core/ai';
import { errorTitle, humanReason } from './reasons';

export interface Fix {
  id: string;
  title: string;
  /** one line: what changes */
  detail: string;
  icon: IconName;
  /** the new action list (PUT /automations/{id} with `{actions}`) */
  apply: (steps: ActionStep[]) => ActionStep[];
}

/** Index of the first failed step of a run within the automation's configured steps. */
export function failedIndex(steps: ActionStep[], r: RunResult | null | undefined): number {
  if (!r) return -1;
  const i = r.steps.findIndex((s) => !s.ok);
  if (i < 0) return -1;
  // results are positional unless disabled steps were skipped; match by action id from that point
  const id = r.steps[i].action;
  if (steps[i]?.action === id) return i;
  return steps.findIndex((s) => s.action === id);
}

const APP_FOR: { re: RegExp; app: string }[] = [
  { re: /armoury crate/i, app: 'Armoury Crate' },
  { re: /afterburner/i, app: 'MSI Afterburner' },
  { re: /g-?helper/i, app: 'G-Helper' },
  { re: /spotify/i, app: 'Spotify' },
];

/** Concrete fixes for a failed run, best first. Empty when the run succeeded or nothing obvious applies. */
export function fixesFor(a: Pick<Automation, 'actions'>, r: RunResult | null | undefined): Fix[] {
  const i = failedIndex(a.actions, r);
  if (i < 0 || !r) return [];
  const step = a.actions[i];
  const err = r.steps.find((s) => !s.ok)?.error ?? '';
  const out: Fix[] = [];
  const app = APP_FOR.find((x) => x.re.test(err))?.app;
  if (app && !a.actions.some((s) => s.action === 'apps.launch' && String(s.args?.name ?? '') === app)) {
    out.push({
      id: 'launch-first',
      title: `Start ${app} first`,
      detail: `Adds “Open ${app}” before this step and waits 5 s for its service.`,
      icon: 'restart',
      apply: (steps) => {
        const next = structuredClone(steps);
        next.splice(i, 0, { action: 'apps.launch', args: { name: app }, continue_on_error: true });
        next[i + 1] = { ...next[i + 1], delay_s: Math.max(next[i + 1].delay_s ?? 0, 5) };
        return next;
      },
    });
  }
  if (step.action === 'perf.set_mode' && !a.actions.some((s) => s.action === 'power.set_plan')) {
    const mode = String(step.args?.mode ?? 'balanced');
    const plan = mode === 'silent' ? 'Power saver' : mode === 'turbo' ? 'High performance' : 'Balanced';
    out.push({
      id: 'plan-fallback',
      title: 'Fall back to a Windows power plan',
      detail: `If the mode can’t be set, switch to “${plan}” instead.`,
      icon: 'gauge',
      apply: (steps) => {
        const next = structuredClone(steps);
        next[i] = { ...next[i], continue_on_error: true };
        next.splice(i + 1, 0, { action: 'power.set_plan', args: { id: plan }, continue_on_error: true });
        return next;
      },
    });
  }
  if (/time(d)? ?out|not respond|busy|unavailable/i.test(err) && !(a.actions[i + 1]?.action === step.action)) {
    out.push({
      id: 'retry',
      title: 'Try again after 10 s',
      detail: 'Adds a second attempt of this step if the first one fails.',
      icon: 'refresh',
      apply: (steps) => {
        const next = structuredClone(steps);
        next[i] = { ...next[i], continue_on_error: true };
        next.splice(i + 1, 0, { ...structuredClone(steps[i]), delay_s: 10, continue_on_error: false });
        return next;
      },
    });
  }
  if (!step.continue_on_error && i < a.actions.length - 1) {
    out.push({
      id: 'continue',
      title: 'Keep going if it fails',
      detail: 'The rest of the steps still run when this one fails.',
      icon: 'next',
      apply: (steps) => steps.map((s, k) => (k === i ? { ...s, continue_on_error: true } : s)),
    });
  }
  return out;
}

/** Stream the assistant's plain-language explanation of a failed run. */
export function diagnose(a: Pick<Automation, 'name' | 'trigger' | 'actions'> & Partial<Pick<AutomationInput, 'conditions'>>, r: RunResult, signal?: AbortSignal) {
  const failed = r.steps.find((s) => !s.ok);
  return ask(
    `Why did “${a.name}” fail, and how do I fix it?`,
    {
      topic: 'automation.diagnose',
      title: a.name,
      data: {
        name: a.name,
        trigger: a.trigger,
        actions: a.actions,
        reason: humanReason(r.reason),
        failed_step: failed?.action,
        error: failed?.error,
        error_title: errorTitle(failed?.error),
        steps: r.steps,
      },
    },
    signal,
  );
}
