// AI "Fix It" plan: run → inspect output → propose the next command, one confirmed step at a time.
// Each step asks /ai/ask (topic `shell.plan`) with the failed job's output and every step so far
// (command, exit code, last output lines). The reply is a short explanation plus ONE fenced command,
// or `DONE`. Nothing runs until the user taps Run (or holds, for dangerous commands).
// When the assistant says DONE after a change, the plan closes the loop itself: it re-runs the original
// command (a "check" step; it already ran once with the user's OK, and a dangerous one still waits for a
// hold) and reports "Fixed: exit 0", or hands the new output back to the assistant for the next diagnosis.
import { ask, type ProposedAction } from '$lib/core/ai';
import { api, ApiError } from '$lib/core/api';
import { haptic } from '$lib/core/haptics';
import { Typewriter } from '$lib/core/typewriter.svelte.js';
import type { ShellJob, ShellJobStatus, ShellKind } from '$lib/types/extras';
import { isDangerous, parseAiCommand, shellMeta } from '../term';
import { stripAnsi } from './ansi';

export interface Failed {
  id: string;
  shell: ShellKind;
  command: string;
  cwd: string | null;
  status: ShellJobStatus;
  code: number | null;
  /** last output lines (plain text); fetched on first ask when empty */
  tail: string[];
}
export type StepState = 'thinking' | 'proposed' | 'starting' | 'running' | 'done' | 'skipped' | 'final' | 'error';
/** `fix`: proposed by the assistant; `check`: the original command again, to confirm the fix */
export type StepKind = 'fix' | 'check';
/** Starts the command, returns the job id (or null when it didn't start). */
export type Runner = (shell: ShellKind, command: string, cwd: string | null) => Promise<string | null>;

const MAX_STEPS = 8;
const MAX_CHECKS = 2;
const DONE_RE = /^\s*DONE\.?\s*$/m;
const FENCE_RE = /```[\s\S]*?(```|$)/g;
const same = (a: string | null, b: string) => !!a && a.trim().replace(/\s+/g, ' ') === b.trim().replace(/\s+/g, ' ');

export class Step {
  readonly n: number;
  readonly kind: StepKind;
  tw = new Typewriter();
  state = $state<StepState>('thinking');
  shell = $state<ShellKind>('powershell');
  command = $state<string | null>(null);
  jobId = $state<string | null>(null);
  code = $state<number | null>(null);
  status = $state<ShellJobStatus | null>(null);
  error = $state<string | null>(null);
  actions = $state<ProposedAction[]>([]);
  tail: string[] = [];
  constructor(n: number, shell: ShellKind, kind: StepKind = 'fix') {
    this.n = n;
    this.shell = shell;
    this.kind = kind;
  }
  /** explanation text (markdown) without the code block or the DONE marker */
  get text() {
    return this.tw.shown.replace(FENCE_RE, '').replace(DONE_RE, '').replace(/\n{3,}/g, '\n\n').trim();
  }
  /** command preview while the reply is still streaming */
  get preview() {
    if (this.command) return this.command;
    const m = this.tw.shown.match(/```[a-z0-9]*\s*\n?([\s\S]*?)(```|$)/i);
    return m ? m[1].trim() : '';
  }
}

async function tailOf(id: string, n = 40): Promise<string[]> {
  const j = await api.get<ShellJob>(`/shell/jobs/${encodeURIComponent(id)}`, { timeoutMs: 8000 });
  return (j.lines ?? [])
    .filter((l) => (l.stream as string) !== 'stdin')
    .map((l) => (l.stream === 'stderr' ? '[stderr] ' : '') + stripAnsi(l.line))
    .slice(-n);
}

export class FixPlan {
  readonly failed: Failed;
  steps = $state<Step[]>([]);
  finished = $state(false);
  /** how it ended: the original command passes again, or it still fails after the last check */
  outcome = $state<{ fixed: boolean; code: number | null; status: ShellJobStatus; jobId: string | null } | null>(null);
  #runner: Runner;
  #ctl: AbortController | null = null;
  #settling = new Set<string>();
  #checks = 0;

  constructor(failed: Failed, runner: Runner) {
    this.failed = failed;
    this.#runner = runner;
  }

  get current(): Step | null {
    return this.steps[this.steps.length - 1] ?? null;
  }
  /** the step whose job is running (its output is in the output card) */
  get activeJob(): string | null {
    const s = this.current;
    return s && (s.state === 'running' || s.state === 'starting') ? s.jobId : null;
  }
  /** re-running the original command to confirm the fix */
  get checking(): boolean {
    const s = this.current;
    return !!s && s.kind === 'check' && (s.state === 'running' || s.state === 'starting');
  }

  async next() {
    if (this.finished) return;
    this.#ctl?.abort();
    const my = (this.#ctl = new AbortController());
    const f = this.failed;
    const step = new Step(this.steps.length + 1, f.shell);
    this.steps.push(step);
    if (this.steps.length > MAX_STEPS) {
      step.tw.push('That’s as far as I can take it step by step. Open the last job and ask about its output if it still fails.');
      step.tw.end();
      step.state = 'final';
      this.finished = true;
      return;
    }
    try {
      if (!f.tail.length) f.tail = await tailOf(f.id);
      const history = this.steps
        .filter((s) => s !== step && (s.state === 'done' || s.state === 'skipped'))
        .map((s) => ({ command: s.command, code: s.code, status: s.status, tail: s.tail, skipped: s.state === 'skipped' || undefined, verify: s.kind === 'check' || undefined }));
      const prompt =
        `My ${shellMeta(f.shell).name} command \`${f.command}\` failed. Fix it with me one step at a time. ` +
        'Read its output and the steps so far, say in one or two sentences what you learned, then give exactly ONE next command ' +
        'in a fenced code block tagged with the shell (powershell, cmd or wsl). Inspect before changing anything, and make at most one change per step. ' +
        'Steps marked verify re-ran the original command to check the fix; if one still fails, diagnose its new output. ' +
        'When it is fixed, or the rest needs a code change, explain and end with DONE on its own line.';
      for await (const d of ask(prompt, { topic: 'shell.plan', title: 'Fix It', data: { shell: f.shell, cwd: f.cwd, failed: { command: f.command, code: f.code, status: f.status, tail: f.tail }, history } }, my.signal, { onActions: (a) => (step.actions = a) })) {
        if (my !== this.#ctl) return;
        step.tw.push(d);
      }
      if (my !== this.#ctl) return;
      step.tw.end();
      const text = step.tw.target;
      const p = parseAiCommand(text);
      if (p && !DONE_RE.test(text)) {
        step.command = p.command;
        step.shell = p.shell ?? f.shell;
        step.state = 'proposed';
        haptic('light');
      } else {
        step.state = 'final';
        this.#close();
      }
    } catch (e) {
      if (my !== this.#ctl || (e as Error).name === 'AbortError') return;
      step.tw.end();
      step.state = 'error';
      step.error = e instanceof ApiError ? e.message : (e as Error).message || 'The assistant ran into a problem';
    }
  }

  /** The assistant is done: confirm by running the original command again, unless a step just did. */
  #close() {
    const f = this.failed;
    const ran = this.steps.filter((s) => s.state === 'done');
    const last = ran[ran.length - 1];
    // the last step already was the original command (e.g. `sudo apt update` again): it is the check
    if (last && same(last.command, f.command)) return this.#report(last);
    // nothing changed since the last check (or ever): another run would only repeat it
    let lastCheck = -1;
    this.steps.forEach((s, i) => s.kind === 'check' && (lastCheck = i));
    const changed = this.steps.some((s, i) => i > lastCheck && s.kind === 'fix' && s.state === 'done');
    if (!changed || this.#checks >= MAX_CHECKS) {
      const lc = lastCheck >= 0 ? this.steps[lastCheck] : null;
      if (lc?.state === 'done') return this.#report(lc);
      this.finished = true;
      haptic('light');
      return;
    }
    this.#checks++;
    const step = new Step(this.steps.length + 1, f.shell, 'check');
    step.command = f.command;
    step.tw.push(`Running \`${f.command.length > 60 ? f.command.slice(0, 59) + '…' : f.command}\` again to check the fix.`);
    step.tw.end();
    this.steps.push(step);
    // it ran before with your OK; a command that changes things still waits for a hold
    if (isDangerous(f.command)) {
      step.state = 'proposed';
      haptic('light');
    } else void this.run(step, true);
  }

  #report(s: Step) {
    const fixed = s.status === 'success' || s.code === 0;
    this.outcome = { fixed, code: s.code, status: s.status ?? 'failed', jobId: s.jobId };
    this.finished = true;
    haptic(fixed ? 'success' : 'warning');
  }

  async retry() {
    const s = this.current;
    if (s?.state === 'error') this.steps.pop();
    await this.next();
  }

  async run(step: Step, auto = false) {
    if (!step.command || (step.state !== 'proposed' && !auto)) return;
    step.state = 'starting';
    const id = await this.#runner(step.shell, step.command, this.failed.cwd);
    if (!id) {
      step.state = 'proposed';
      return;
    }
    step.jobId = id;
    step.state = 'running';
  }

  skip(step: Step) {
    if (step.state !== 'proposed') return;
    haptic('select');
    step.state = 'skipped';
    this.next();
  }

  stop() {
    this.#ctl?.abort();
    this.#ctl = null;
    const s = this.current;
    if (s && (s.state === 'thinking' || s.state === 'proposed')) {
      if (s.state === 'thinking') this.steps.pop();
      else s.state = 'skipped';
    }
    this.finished = true;
  }

  /** Called with the live job list: when the running step's job ends, read its output and plan on. */
  sync(jobs: ShellJob[] | null) {
    const s = this.current;
    if (!jobs || !s || s.state !== 'running' || !s.jobId || this.#settling.has(s.jobId)) return;
    const j = jobs.find((x) => x.id === s.jobId);
    if (!j || j.status === 'running') return;
    this.#settling.add(s.jobId);
    this.#settle(s, j);
  }

  async #settle(s: Step, j: ShellJob) {
    s.code = j.code;
    s.status = j.status;
    try {
      s.tail = await tailOf(j.id, 30);
    } catch {
      s.tail = [];
    }
    s.state = 'done';
    if (this.finished) return;
    // the check passed: fixed. It failed: the assistant reads the new output and diagnoses again.
    if (s.kind === 'check' && (j.status === 'success' || j.code === 0)) return this.#report(s);
    // a cancelled step waits for the user ("Continue") instead of planning on its own
    if (j.status !== 'cancelled') this.next();
  }
}
