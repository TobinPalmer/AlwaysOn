// One human sentence per failed run, reused by the list row, Needs Attention, Recent Activity and the
// editor's failure banner so the same failure always reads the same way:
//
//   failureSentence(actions, run)  → 'Couldn’t switch to Silent: Armoury Crate isn’t responding'
//                                  → 'Couldn’t restart the miner: it timed out'
//
// Plus calendar-aware time strings (instead of '24 hr. ago' next to 'yesterday'):
//   since(ms)  → 'just now' · '5 min ago' · '3 hr ago' · 'yesterday' · 'Monday' · 'Dec 3'
//   stamp(ms)  → 'Today, 9:14 AM' · 'Yesterday, 11:00 PM' · 'Mon, 11:00 PM' · 'Dec 3, 11:00 PM'

import type { ActionSpec } from '$lib/types/core';
import type { ActionStep, RunResult } from '$lib/types/extras';
import { metaFor } from './catalog';
import { errorTitle } from './reasons';

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** what the failed step was trying to do, as a verb phrase ('switch to Silent') */
function attempt(step: ActionStep | undefined, actionId: string | undefined, specs?: ActionSpec[]): string {
  const id = step?.action ?? actionId ?? '';
  const a = step?.args ?? {};
  switch (id) {
    case 'perf.set_mode':
      return `switch to ${cap(String(a.mode ?? 'silent'))}`;
    case 'perf.set_gpu_mode':
      return `put the GPU in ${a.mode === 'standard' ? 'Standard' : 'Eco'} mode`;
    case 'miner.restart':
      return 'restart the miner';
    case 'miner.stop':
      return 'stop the miner';
    case 'miner.start':
      return 'start the miner';
    case 'miner.pause':
      return 'pause mining';
    case 'miner.resume':
      return 'resume mining';
    case 'alert.send':
      return 'send the alert';
    case 'audio.set_volume':
      return 'set the volume';
    case 'display.set_brightness':
      return 'set the brightness';
    case 'apps.launch':
      return a.name ? `open ${a.name}` : 'open the app';
    case 'shortcut.run':
      return 'run the shortcut';
    case 'power.lock':
      return 'lock the PC';
    case 'power.sleep':
      return 'put the PC to sleep';
  }
  if (!id) return 'finish';
  const t = metaFor(id, specs).title;
  return t.charAt(0).toLowerCase() + t.slice(1);
}

/** errorTitle's generic phrases read as a clause after the colon ('it timed out'); names stay capitalised */
function clause(title: string): string {
  const generic: Record<string, string> = {
    'Timed out': 'it timed out',
    'Permission denied': 'permission was denied',
    'Protected action blocked': 'it’s a protected action',
    'Action no longer exists': 'that action no longer exists',
    'Couldn’t reach it': 'it couldn’t be reached',
    'It wasn’t running': 'it wasn’t running',
    'The app didn’t respond': 'the app didn’t respond',
    'A step didn’t finish': 'it didn’t finish',
  };
  return generic[title] ?? title;
}

/** 'Couldn’t switch to Silent: Armoury Crate isn’t responding' (no trailing period) */
export function failureSentence(actions: ActionStep[] | undefined, r: RunResult | null | undefined, specs?: ActionSpec[]): string {
  if (!r) return 'It didn’t finish';
  const i = r.steps.findIndex((s) => !s.ok);
  if (i < 0) return 'It didn’t finish';
  const failed = r.steps[i];
  const step = actions?.[i]?.action === failed.action ? actions[i] : actions?.find((s) => s.action === failed.action);
  return `Couldn’t ${attempt(step, failed.action, specs)}: ${clause(errorTitle(failed.error))}`;
}

// ---------------------------------------------------------------- what a run did
/** one finished step in the past tense ('Switched to Silent'); null for steps not worth naming */
function did(step: ActionStep, specs?: ActionSpec[]): string {
  const a = step.args ?? {};
  const pct = (v: unknown) => (typeof v === 'number' ? ` to ${Math.round(v)}%` : '');
  switch (step.action) {
    case 'perf.set_mode':
      return `Switched to ${cap(String(a.mode ?? 'silent'))}`;
    case 'perf.set_gpu_mode':
      return `Put the GPU in ${a.mode === 'standard' ? 'Standard' : 'Eco'} mode`;
    case 'power.set_plan':
      return a.id ? `Switched to ${a.id}` : 'Changed the power plan';
    case 'miner.restart':
      return 'Restarted the miner';
    case 'miner.stop':
      return 'Stopped the miner';
    case 'miner.start':
      return 'Started the miner';
    case 'miner.pause':
      return 'Paused mining';
    case 'miner.resume':
      return 'Resumed mining';
    case 'alert.send':
      return a.title ? `Sent “${a.title}”` : 'Sent an alert';
    case 'audio.set_volume':
      return `Set the volume${pct(a.level ?? a.volume ?? a.value)}`;
    case 'audio.mute':
      return 'Muted the sound';
    case 'display.set_brightness':
      return `Set the brightness${pct(a.level ?? a.brightness ?? a.value)}`;
    case 'apps.launch':
      return a.name ? `Opened ${a.name}` : 'Opened an app';
    case 'shortcut.run':
      return 'Ran a shortcut';
    case 'power.lock':
      return 'Locked the PC';
    case 'power.sleep':
      return 'Put the PC to sleep';
    case 'packages.check':
      return 'Checked for updates';
    case 'vpn.connect':
      return 'Connected the VPN';
    case 'vpn.disconnect':
      return 'Disconnected the VPN';
  }
  return metaFor(step.action, specs).title;
}

/**
 * What a successful run did, for Recent Activity: 'Switched to Silent · 2 steps'. The headline is the
 * first step that changed something (an alert only leads when it's all the run did).
 */
export function didText(actions: ActionStep[] | undefined, r: RunResult | null | undefined, specs?: ActionSpec[]): string {
  const done: ActionStep[] = r?.steps.length
    ? r.steps
        .map((s, i) => (s.ok ? (actions?.[i]?.action === s.action ? actions[i] : (actions?.find((x) => x.action === s.action) ?? { action: s.action })) : null))
        .filter((s): s is ActionStep => !!s)
    : (actions ?? []);
  if (!done.length) return 'Ran';
  const lead = done.find((s) => s.action !== 'alert.send') ?? done[0];
  const n = r?.steps.length ?? done.length;
  return n > 1 ? `${did(lead, specs)} · ${n} steps` : did(lead, specs);
}

// ---------------------------------------------------------------- time
const startOfDay = (ms: number) => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
/** whole calendar days between ms and now (0 = today, 1 = yesterday) */
function daysAgo(ms: number, now: number): number {
  return Math.round((startOfDay(now) - startOfDay(ms)) / 86400_000);
}
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const weekdayLong = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
const weekdayShort = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const monthDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

/** relative, calendar-aware: 'just now' · '5 min ago' · '3 hr ago' · 'yesterday' · 'Monday' · 'Dec 3' */
export function since(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return '–';
  const s = (now - ms) / 1000;
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  const d = daysAgo(ms, now);
  if (d <= 0) return `${Math.round(s / 3600)} hr ago`;
  if (d === 1) return 'yesterday';
  if (d < 7) return weekdayLong.format(ms);
  return monthDay.format(ms);
}

/** time of day for today, else with the day: '10:53 PM' · 'Yesterday, 10:53 PM' · 'Mon, 10:53 PM' · 'Dec 3, 10:53 PM' */
export function clock(ms: number, now = Date.now()): string {
  return daysAgo(ms, now) <= 0 ? timeFmt.format(ms) : stamp(ms, now);
}

/** absolute with day: 'Today, 9:14 AM' · 'Yesterday, 11:00 PM' · 'Mon, 11:00 PM' · 'Dec 3, 11:00 PM' */
export function stamp(ms: number, now = Date.now()): string {
  const d = daysAgo(ms, now);
  const t = timeFmt.format(ms);
  if (d <= 0) return `Today, ${t}`;
  if (d === 1) return `Yesterday, ${t}`;
  if (d < 7) return `${weekdayShort.format(ms)}, ${t}`;
  return `${monthDay.format(ms)}, ${t}`;
}
