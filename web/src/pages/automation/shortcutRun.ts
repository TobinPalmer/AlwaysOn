// Shortcut run helpers: "Dimming the screen…" progress labels, the Undo snapshot for reversible
// shortcuts, the ?run= deep link, and the timeline routines that Gemini turns into suggestions (shortcut-patterns.ts).

import type { ActionSpec, TimelineEntry } from '$lib/types/core';
import type { ActionStep, Shortcut } from '$lib/types/extras';
import type { AudioState, DisplayState, MediaState } from '$lib/types/desktop';
import type { PerfState } from '$lib/types/system';
import type { MinerStatus } from '$lib/types/miner';
import type { IconName } from '$lib/ui/icons';
import { hrefFor } from '$lib/router/router.svelte.js';
import { api } from '$lib/core/api';
import { runAction } from '$lib/core/actions';
import { getTimeline } from '$lib/core/timeline';
import { cap, stepTitle } from './catalog';

// ---------------------------------------------------------------- progress labels

const pct = (v: unknown) => `${Math.round(Number(v ?? 0) * 100)}%`;

/** Present-progressive label for the step that's running right now ("Dimming the screen…"). */
export function runningLabel(step: ActionStep | undefined, specs?: ActionSpec[], names?: Record<string, string>): string {
  if (!step) return 'Running…';
  const a = step.args ?? {};
  switch (step.action) {
    case 'display.set_brightness':
      return Number(a.value ?? 0.5) < 0.5 ? 'Dimming the screen…' : 'Brightening the screen…';
    case 'audio.set_volume':
      return typeof a.delta === 'number' ? (a.delta < 0 ? 'Turning it down…' : 'Turning it up…') : `Volume to ${pct(a.value)}…`;
    case 'audio.mute':
      return a.muted === false ? 'Unmuting…' : 'Muting…';
    case 'audio.mic_mute':
      return 'Muting the mic…';
    case 'perf.set_mode':
      return `Switching to ${cap(String(a.mode ?? 'silent'))}…`;
    case 'miner.stop':
    case 'miner.pause':
      return 'Stopping the miner…';
    case 'miner.start':
    case 'miner.resume':
      return 'Starting the miner…';
    case 'media.pause':
      return 'Pausing playback…';
    case 'media.play':
      return 'Starting playback…';
    case 'power.lock':
      return 'Locking the PC…';
    case 'power.shutdown':
      return 'Shutting down…';
    case 'power.sleep':
      return 'Going to sleep…';
    case 'power.keep_awake':
      return a.enabled === false ? 'Letting it sleep…' : 'Keeping it awake…';
    case 'desktop.open_url':
      return 'Opening the page…';
    case 'apps.launch':
      return `Opening ${a.name || 'the app'}…`;
    case 'alert.send':
      return 'Sending the alert…';
    case 'shortcut.run': {
      const n = names?.[String(a.id ?? '')];
      return n ? `Running ${n}…` : 'Running a shortcut…';
    }
    default:
      return `${stepTitle(step, specs)}…`;
  }
}

// ---------------------------------------------------------------- undo

/** Steps whose effect we can put back from a before-snapshot of the live topics. */
const RESTORABLE = new Set(['audio.set_volume', 'audio.mute', 'display.set_brightness', 'perf.set_mode', 'miner.stop', 'miner.pause', 'miner.start', 'miner.resume', 'media.pause', 'media.play']);
/** Steps that make an Undo meaningless (you can't un-lock or un-shut-down from the phone). */
const FINAL = /^(power\.(lock|shutdown|restart|logout|sleep|hibernate)|process\.|files\.delete|shell\.)/;

export interface LiveState {
  audio?: AudioState;
  display?: DisplayState;
  perf?: PerfState;
  miner?: MinerStatus;
  media?: MediaState;
}

export interface Snapshot {
  volume?: number;
  muted?: boolean;
  brightness?: number;
  mode?: string;
  mining?: boolean;
  playing?: boolean;
}

/** A shortcut is reversible when it changes something we can restore and nothing final. */
export function isReversible(steps: ActionStep[]): boolean {
  return steps.some((s) => RESTORABLE.has(s.action)) && !steps.some((s) => FINAL.test(s.action));
}

const minerOn = (m?: MinerStatus) => !!m && (m.state === 'mining' || m.state === 'starting' || m.coins?.some((c) => c.running));

/** Capture only the values this shortcut will touch (from the live topics, before running). */
export function takeSnapshot(steps: ActionStep[], live: LiveState): Snapshot | null {
  const snap: Snapshot = {};
  for (const s of steps) {
    if (s.action === 'audio.set_volume' && live.audio) snap.volume = live.audio.volume;
    if (s.action === 'audio.mute' && live.audio) snap.muted = live.audio.muted;
    if (s.action === 'display.set_brightness' && live.display?.brightness != null) snap.brightness = live.display.brightness;
    if (s.action === 'perf.set_mode' && live.perf?.mode) snap.mode = live.perf.mode;
    if (/^miner\.(stop|pause|start|resume)$/.test(s.action) && live.miner) snap.mining = minerOn(live.miner);
    if (/^media\.(pause|play)$/.test(s.action) && live.media?.active) snap.playing = live.media.playing;
  }
  return Object.keys(snap).length ? snap : null;
}

/** Put the snapshot back. Returns how many settings were restored. */
export async function restoreSnapshot(snap: Snapshot): Promise<number> {
  const jobs: Promise<unknown>[] = [];
  const run = (id: string, args: Record<string, unknown> = {}) => jobs.push(runAction(id, args, { silent: true }));
  if (snap.volume !== undefined) run('audio.set_volume', { value: snap.volume });
  if (snap.muted !== undefined) run('audio.mute', { muted: snap.muted });
  if (snap.brightness !== undefined) run('display.set_brightness', { value: snap.brightness });
  if (snap.mode !== undefined) run('perf.set_mode', { mode: snap.mode });
  if (snap.mining !== undefined) run(snap.mining ? 'miner.start' : 'miner.stop');
  if (snap.playing !== undefined) run(snap.playing ? 'media.play' : 'media.pause');
  const res = await Promise.allSettled(jobs);
  const bad = res.filter((r) => r.status === 'rejected');
  if (bad.length === res.length && bad.length) throw (bad[0] as PromiseRejectedResult).reason;
  return res.length - bad.length;
}

// ---------------------------------------------------------------- deep link

/** Absolute URL that opens the PWA and runs the shortcut (`#/shortcuts?run=<id>`). */
export function runLink(id: string): string {
  return `${location.origin}${location.pathname}${hrefFor('shortcuts', { run: id })}`;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // older iOS: a selected textarea + execCommand still works inside a user gesture
    const ta = Object.assign(document.createElement('textarea'), { value: text, readOnly: true });
    ta.style.cssText = 'position:fixed;opacity:0;top:0';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand?.('copy') ?? false;
    ta.remove();
    return ok;
  }
}

// ---------------------------------------------------------------- AI drafting

/** `POST /ai/shortcut` (docs/API.md). `kind` and `actions` are extra context the agent may ignore. */
export interface AiShortcutDraft {
  shortcut: { name: string; icon: string; color: string; actions: ActionStep[]; dangerous: boolean };
  explanation: string;
  warnings: string[];
  model?: string;
  latency_ms?: number;
}

export function draftShortcut(body: { text: string; actions?: ActionStep[]; id?: string }, signal?: AbortSignal): Promise<AiShortcutDraft> {
  return api.post<AiShortcutDraft>('/ai/shortcut', { ...body, kind: 'shortcut' }, { signal, timeoutMs: 60_000 });
}

// ---------------------------------------------------------------- next-action suggestions (editor)

export interface NextAction {
  label: string;
  icon: IconName;
  step: ActionStep;
}

/** Three or four one-tap steps that make sense right now (iOS "Next Action Suggestions"), minus ones already added. */
export function nextActions(live: LiveState, have: ActionStep[], specs: ActionSpec[]): NextAction[] {
  const known = (id: string) => !specs.length || specs.some((s) => s.id === id);
  const out: NextAction[] = [];
  const add = (n: NextAction) => known(n.step.action) && !have.some((h) => h.action === n.step.action) && out.push(n);
  if (minerOn(live.miner)) add({ label: 'Stop Miner', icon: 'pickaxe', step: { action: 'miner.stop' } });
  if (live.media?.active && live.media.playing) add({ label: 'Pause Media', icon: 'pause', step: { action: 'media.pause' } });
  const vol = live.audio?.volume;
  add({ label: vol != null && vol > 0.45 ? 'Volume 30%' : 'Set Volume', icon: 'volume', step: { action: 'audio.set_volume', args: { value: vol != null && vol > 0.45 ? 0.3 : 0.5 } } });
  if (live.perf?.mode !== 'silent') add({ label: 'Silent Mode', icon: 'fan', step: { action: 'perf.set_mode', args: { mode: 'silent' } } });
  if ((live.display?.brightness ?? 1) > 0.4) add({ label: 'Dim Screen', icon: 'sun', step: { action: 'display.set_brightness', args: { value: 0.3 } } });
  add({ label: 'Lock PC', icon: 'lock', step: { action: 'power.lock' } });
  return out.slice(0, 4);
}

// ---------------------------------------------------------------- routines in the timeline (raw material for Gemini)

export interface PatternSuggestion {
  text: string;
  prompt: string;
}

export type Manual = { key: string; say: string; prompt: string; ts: number };

/** Turn a timeline entry about a manual change into a comparable action. */
export function manualAction(e: TimelineEntry): Manual | null {
  const t = `${e.title} ${e.detail ?? ''}`.toLowerCase();
  if (e.source === 'automations' || e.source === 'shortcuts' || e.source === 'ai') return null;
  let m: RegExpMatchArray | null;
  if ((m = t.match(/volume[^0-9]*(\d{1,3})\s*%/))) return { key: `vol${m[1]}`, say: `set volume ${m[1]}%`, prompt: `set the volume to ${m[1]}%`, ts: e.ts };
  if ((m = t.match(/brightness[^0-9]*(\d{1,3})\s*%/))) return { key: `bri${m[1]}`, say: `dim the screen to ${m[1]}%`, prompt: `set brightness to ${m[1]}%`, ts: e.ts };
  if ((m = t.match(/(?:performance )?mode\s*(?:→|->|to|set to)\s*(silent|balanced|turbo)/))) return { key: `mode${m[1]}`, say: `switch to ${cap(m[1])}`, prompt: `switch to ${m[1]} mode`, ts: e.ts };
  if (/miner (stopped|paused)|stopped mining/.test(t)) return { key: 'minerstop', say: 'stop the miner', prompt: 'stop the miner', ts: e.ts };
  if (/miner (started|resumed)/.test(t)) return { key: 'minerstart', say: 'start the miner', prompt: 'start the miner', ts: e.ts };
  if (/\b(locked|lock screen)\b/.test(t)) return { key: 'lock', say: 'lock the PC', prompt: 'lock the PC', ts: e.ts };
  return null;
}

export const hourWord = (h: number) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
const dayOf = (ts: number) => new Date(ts).toDateString();

/** A candidate routine: changes made together (within 20 min), on several days. */
export interface Routine {
  key: string;
  steps: string[];
  count: number;
  days: number;
  span_days: number;
  hour: number;
  weekdays: boolean;
}

/** Pairs of manual changes you make together, at about the same time, on at least 3 days. */
export function findRoutines(acts: Manual[]): Routine[] {
  const pairs = new Map<string, { a: Manual; b: Manual; days: Set<string>; hours: number[]; ts: number[] }>();
  const sorted = [...acts].sort((x, y) => x.ts - y.ts);
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length && sorted[j].ts - sorted[i].ts < 20 * 60e3; j++) {
      const [a, b] = [sorted[i], sorted[j]];
      if (a.key === b.key) continue;
      const k = [a.key, b.key].sort().join('+');
      const p = pairs.get(k) ?? { a, b, days: new Set<string>(), hours: [], ts: [] };
      p.days.add(dayOf(a.ts));
      p.hours.push(new Date(a.ts).getHours());
      p.ts.push(a.ts);
      pairs.set(k, p);
    }
  }
  return [...pairs.entries()]
    .filter(([, p]) => p.days.size >= 3)
    .sort((x, y) => y[1].days.size - x[1].days.size)
    .slice(0, 4)
    .map(([key, p]) => ({
      key,
      steps: [cap(p.a.prompt), cap(p.b.prompt)],
      count: p.ts.length,
      days: p.days.size,
      span_days: Math.max(1, Math.round((Math.max(...p.ts) - Math.min(...p.ts)) / 864e5)),
      hour: Math.round(p.hours.reduce((s, x) => s + x, 0) / p.hours.length),
      weekdays: p.ts.every((t) => new Date(t).getDay() % 6 !== 0),
    }));
}

/** Recent manual changes from the timeline (for Gemini and the local fallback). */
export async function manualHistory(days = 14, signal?: AbortSignal): Promise<Manual[]> {
  const entries = await getTimeline({ limit: 400, since: Date.now() - days * 864e5 }, signal);
  return entries.map(manualAction).filter((x): x is Manual => !!x);
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9%]+/g, ' ').trim();

/** Whether an existing shortcut already does (roughly) what these plain-English steps describe. */
export function coveredBy(existing: Shortcut[], text: string): boolean {
  const t = norm(text);
  const needs: RegExp[] = [];
  if (/volume/.test(t)) needs.push(/audio\.set_volume/);
  if (/stop the miner|pause mining|stop mining/.test(t)) needs.push(/miner\.(stop|pause)/);
  if (/start the miner|resume mining/.test(t)) needs.push(/miner\.(start|resume)/);
  if (/silent/.test(t)) needs.push(/perf\.set_mode.*silent/);
  if (/turbo/.test(t)) needs.push(/perf\.set_mode.*turbo/);
  if (/brightness|dim/.test(t)) needs.push(/display\.set_brightness/);
  return existing.some((s) => {
    const has = (re: RegExp) => s.actions.some((a) => re.test(`${a.action} ${JSON.stringify(a.args ?? {})}`));
    return needs.length > 0 && needs.every(has) && s.actions.length <= needs.length + 1;
  });
}
