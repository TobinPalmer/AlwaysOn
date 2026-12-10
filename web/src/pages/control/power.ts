// Power page metadata: labels, icons, tones and copy for every PowerOp, schedule presets, the
// wake/uptime extension of the `power` topic, and builders for conditional / recurring power
// schedules (which run through the real automations engine).
import type { IconName } from '$lib/ui/icons';
import type { PowerOp, PowerScheduled, PowerState } from '$lib/types/system';
import type { AutomationInput, Automation, Weekday } from '$lib/types/extras';

export interface OpMeta {
  op: PowerOp;
  label: string;
  /** compact label for segmented controls */
  short: string;
  /** verb for sentences ("shut down when idle") */
  verb: string;
  icon: IconName;
  tone: 'accent' | 'cool' | 'warn' | 'bad' | 'neutral';
  /** runs on tap (harmless + reversible) */
  instant: boolean;
  /** closes apps / ends the session */
  danger: boolean;
  schedulable: boolean;
  warning: string;
  /** one-line hint under the tile label */
  blurb: string;
  done: string;
}

const m = (o: OpMeta) => o;

export const OPS: Record<PowerOp, OpMeta> = {
  lock: m({ op: 'lock', label: 'Lock', verb: 'lock', blurb: 'Instantly', short: 'Lock', icon: 'lock', tone: 'accent', instant: true, danger: false, schedulable: false, warning: '', done: 'PC locked' }),
  display_off: m({ op: 'display_off', label: 'Display Off', verb: 'turn the display off', blurb: 'Screen sleeps', short: 'Display', icon: 'display-off', tone: 'neutral', instant: true, danger: false, schedulable: false, warning: '', done: 'Display turned off' }),
  sleep: m({
    op: 'sleep', label: 'Sleep', verb: 'sleep', blurb: 'Wakes in seconds', short: 'Sleep', icon: 'sleep', tone: 'cool', instant: false, danger: false, schedulable: true,
    warning: 'The PC sleeps and AlwaysOn disconnects until it wakes. Mining and downloads pause.',
    done: 'Going to sleep…',
  }),
  hibernate: m({
    op: 'hibernate', label: 'Hibernate', verb: 'hibernate', blurb: 'Saves to disk', short: 'Hibernate', icon: 'moon', tone: 'cool', instant: false, danger: false, schedulable: true,
    warning: 'Your session is saved to disk and the PC powers off. It resumes at the power button or a wake timer.',
    done: 'Hibernating…',
  }),
  restart: m({
    op: 'restart', label: 'Restart', verb: 'restart', blurb: 'Closes every app', short: 'Restart', icon: 'restart', tone: 'warn', instant: false, danger: true, schedulable: true,
    warning: 'All apps close. Unsaved work may be lost. AlwaysOn reconnects when Windows is back.',
    done: 'Restarting…',
  }),
  shutdown: m({
    op: 'shutdown', label: 'Shut Down', verb: 'shut down', blurb: 'Turns the PC off', short: 'Shut Down', icon: 'power', tone: 'bad', instant: false, danger: true, schedulable: true,
    warning: 'All apps close and the PC turns off.',
    done: 'Shutting down…',
  }),
  logout: m({
    op: 'logout', label: 'Sign Out', verb: 'sign out', blurb: 'Ends the session', short: 'Sign Out', icon: 'sign-out', tone: 'warn', instant: false, danger: true, schedulable: false,
    warning: 'Your Windows session ends and every app closes. Unsaved work may be lost.',
    done: 'Signing out…',
  }),
};

/** Schedule sheet modes and the extra (gap) fields a delayed op can carry. */
export type Mode = 'timer' | 'at' | 'when' | 'repeat';
export interface Extra {
  wake_at_ms?: number;
  require_idle_s?: number;
}

export const SCHEDULABLE: PowerOp[] = ['shutdown', 'restart', 'sleep', 'hibernate'];
export const isOp = (v: unknown): v is PowerOp => typeof v === 'string' && v in OPS;

export const DELAYS = [
  { min: 15, label: '15 min' },
  { min: 30, label: '30 min' },
  { min: 60, label: '1 hour' },
  { min: 120, label: '2 hours' },
  { min: 180, label: '3 hours' },
  { min: 480, label: '8 hours' },
];

// ------------------------------------------------------------------ wake / uptime (backend gap)

export type WakeSource = 'power_button' | 'wake_timer' | 'wol' | 'keyboard' | 'mouse' | 'lid' | 'usb' | 'scheduled_task' | 'unknown';

export const WAKE_LABEL: Record<WakeSource, string> = {
  power_button: 'Power Button',
  wake_timer: 'Wake Timer',
  wol: 'Wake-on-LAN',
  keyboard: 'Keyboard',
  mouse: 'Mouse',
  lid: 'Lid Opened',
  usb: 'USB Device',
  scheduled_task: 'Scheduled Task',
  unknown: 'Unknown',
};

/** `power.wake` — not in the agent yet (backend gap; see the Power page report). */
export interface WakeInfo {
  /** `powercfg /lastwake` + event log 1 (Power-Troubleshooter) */
  last_wake: { ts: number; source: WakeSource; detail?: string | null } | null;
  /** last time the PC went to sleep / hibernate */
  last_sleep_ms: number | null;
  /** Wake-on-LAN for THIS PC (`powercfg /devicequery wake_armed` + NIC "Wake on magic packet") */
  wol: { supported: boolean; armed: boolean; iface: string | null; mac: string | null; from_off: boolean; relay: string | null };
  /** whether the active plan allows wake timers ("Allow wake timers") */
  timers_allowed: boolean;
  /** the AlwaysOn wake timer (one at a time), plus other apps' timers from `powercfg /waketimers` */
  timer: { at_ms: number; label: string } | null;
  others: { at_ms: number; label: string }[];
}

/**
 * gap: POST /power/wol/test — checks the magic-packet setup and sends a real packet to this PC's MAC
 * (from the relay if there is one) while the agent listens on UDP 9/7 for it to arrive.
 */
export interface WolTest {
  ok: boolean;
  checks: { id: 'nic' | 'armed' | 'fast_startup' | 'from_off' | 'relay' | 'packet'; label: string; ok: boolean | null; detail: string }[];
  packet: { sent_via: string; received: boolean; ms: number | null } | null;
  ts: number;
}

export type PowerScheduledX = PowerScheduled & {
  /** gap: postpone (15 min at a time) until the user has been idle this long */
  require_idle_s?: number | null;
  /** gap: wake timer armed alongside a scheduled sleep/hibernate */
  wake_at_ms?: number | null;
};
export type PowerX = Omit<PowerState, 'scheduled' | 'keep_awake'> & {
  scheduled: PowerScheduledX | null;
  keep_awake: KeepAwakeX;
  wake?: WakeInfo;
  /** gap: see RebootInfo */
  reboot?: RebootInfo;
  /** gap: see MemTrend */
  mem_trend?: MemTrend;
};

/** gap: keep awake "until" a process quits or a job finishes (`until` on POST /power/keep-awake). */
export type KeepUntil = { kind: 'process'; app: string; title: string } | { kind: 'job'; job_id: string; app: string; title: string };
export type KeepAwakeX = PowerState['keep_awake'] & { until?: KeepUntil | null };

// ------------------------------------------------------------------ time helpers

/** Next occurrence (from `now`) of a local wall-clock time given as minutes after midnight. */
export function nextAt(minOfDay: number, now = Date.now()): number {
  const d = new Date(now);
  d.setHours(Math.floor(minOfDay / 60), minOfDay % 60, 0, 0);
  if (d.getTime() <= now + 30e3) d.setDate(d.getDate() + 1);
  return d.getTime();
}
export const minOfDay = (ms: number) => {
  const d = new Date(ms);
  return d.getHours() * 60 + d.getMinutes();
};
const tf = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
/** 240 → "4:00 AM" (locale) */
export const hm = (min: number) => tf.format(new Date(2000, 0, 1, Math.floor(min / 60), min % 60));
/** "04:00" for automations */
export const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
export const parseHhmm = (s: string | undefined | null): number | null => {
  const r = /^(\d{1,2}):(\d{2})$/.exec(s ?? '');
  if (!r) return null;
  const h = Number(r[1]);
  const mm = Number(r[2]);
  return h < 24 && mm < 60 ? h * 60 + mm : null;
};
/** "today" / "tomorrow" / "Sat" relative to now */
export function dayWord(ms: number, now = Date.now()): string {
  const a = new Date(now);
  const b = new Date(ms);
  const day = (d: Date) => Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 86400e3);
  const diff = day(b) - day(a);
  if (diff === 0) return b.getHours() >= 18 ? 'tonight' : 'today';
  if (diff === 1) return 'tomorrow';
  return b.toLocaleDateString(undefined, { weekday: 'short' });
}
/** "30 min" / "1 h" / "1 h 30 min" (rounded to the minute, at least 1 min). Number and unit are glued
 *  with no-break spaces so a line never ends on a bare "1". */
export function relDur(ms: number): string {
  const t = Math.max(1, Math.round(ms / 60e3));
  const h = Math.floor(t / 60);
  const mm = t % 60;
  return h ? `${h}\u00a0h${mm ? ` ${mm}\u00a0min` : ''}` : `${mm}\u00a0min`;
}
/**
 * Relative-first "when" for a moment in the near future:
 *   ≤ 6 h away  → "in 30 min · 12:22 AM" (adds "tomorrow" only once it crosses a night — i.e. lands on
 *                 the next calendar day at 5 AM or later)
 *   further     → "tomorrow at 7:00 AM" / "tonight at 9:00 PM" / "Sat at 4:00 AM"
 * `lead` / `time` are the two halves so callers can bold the clock time.
 */
export function relParts(ms: number, now = Date.now()): { lead: string; time: string; sep: string } {
  const d = ms - now;
  const time = hm(minOfDay(ms));
  if (d <= 6 * 3600e3) {
    const a = new Date(now);
    const b = new Date(ms);
    const nextDay = b.getDate() !== a.getDate();
    const overnight = nextDay && b.getHours() >= 5;
    return { lead: `in ${relDur(d)}`, time: overnight ? `tomorrow ${time}` : time, sep: ' · ' };
  }
  return { lead: dayWord(ms, now), time, sep: ' at ' };
}
export const relWhen = (ms: number, now = Date.now()) => {
  const p = relParts(ms, now);
  return `${p.lead}${p.sep}${p.time}`;
};
/** uptime "3 d 7 h" / "5 h 12 m" / "14 m" */
export function upFor(s: number): string {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const mm = Math.floor((s % 3600) / 60);
  if (d) return `${d} d ${h} h`;
  if (h) return `${h} h ${mm} m`;
  return `${Math.max(1, mm)} m`;
}
/** countdown "1:04:09" / "29:41" */
export function bigClock(s: number): string {
  const h = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
}

export const WEEKDAYS: { id: Weekday; short: string; long: string }[] = [
  { id: 'sun', short: 'S', long: 'Sunday' },
  { id: 'mon', short: 'M', long: 'Monday' },
  { id: 'tue', short: 'T', long: 'Tuesday' },
  { id: 'wed', short: 'W', long: 'Wednesday' },
  { id: 'thu', short: 'T', long: 'Thursday' },
  { id: 'fri', short: 'F', long: 'Friday' },
  { id: 'sat', short: 'S', long: 'Saturday' },
];
const wdShort = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
/** 0 = Sunday → "Sun" (locale) */
const dayShort = (i: number) => wdShort.format(new Date(2000, 0, 2 + i)); // 2 Jan 2000 was a Sunday

/**
 * "Every day" / "Weekdays" / "Weekends" / "Sun–Thu" / "Fri–Mon" / "Mon, Wed, Fri" / "Sat, Sun, Tue–Thu".
 * Runs of 3+ consecutive days (wrapping over the weekend) collapse into a range.
 */
export function daysLabel(days: Weekday[]): string {
  const set = new Set(days.map((d) => WEEKDAYS.findIndex((w) => w.id === d)).filter((i) => i >= 0));
  if (!set.size || set.size === 7) return 'Every day';
  if (set.size === 5 && [1, 2, 3, 4, 5].every((i) => set.has(i))) return 'Weekdays';
  if (set.size === 2 && set.has(0) && set.has(6)) return 'Weekends';
  // start just after a gap so wrap-around runs (Fri–Mon) stay together; prefer Monday-first when ambiguous
  const start = [1, 2, 3, 4, 5, 6, 0].find((i) => set.has(i) && !set.has((i + 6) % 7)) ?? 1;
  const runs: number[][] = [];
  for (let k = 0; k < 7; k++) {
    const i = (start + k) % 7;
    if (!set.has(i)) continue;
    const last = runs.at(-1);
    if (last && (last.at(-1)! + 1) % 7 === i) last.push(i);
    else runs.push([i]);
  }
  return runs.map((r) => (r.length >= 3 ? `${dayShort(r[0])}–${dayShort(r.at(-1)!)}` : r.map(dayShort).join(', '))).join(', ');
}

/** Next time a `schedule` trigger (`time` + optional `weekdays`) fires, or null for cron/unknown. */
export function nextFire(t: { time?: string; weekdays?: Weekday[]; cron?: string }, now = Date.now()): number | null {
  const min = parseHhmm(t.time);
  if (min == null) return cronNext(t.cron, now);
  const days = t.weekdays?.length ? new Set(t.weekdays) : null;
  for (let k = 0; k < 8; k++) {
    const d = new Date(now);
    d.setDate(d.getDate() + k);
    d.setHours(Math.floor(min / 60), min % 60, 0, 0);
    if (d.getTime() <= now) continue;
    if (!days || days.has(WEEKDAYS[d.getDay()].id)) return d.getTime();
  }
  return null;
}
/** Minimal cron support for "M H * * dow" (what the seeded templates use). */
function cronNext(cron: string | undefined, now: number): number | null {
  const f = cron?.trim().split(/\s+/);
  if (!f || f.length !== 5 || !/^\d+$/.test(f[0]) || !/^\d+$/.test(f[1]) || f[2] !== '*' || f[3] !== '*') return null;
  const names = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const dow = f[4] === '*' ? [] : f[4].split(',').map((x) => (/^\d$/.test(x) ? names[Number(x) % 7] : x.slice(0, 3).toLowerCase())) as Weekday[];
  return nextFire({ time: `${f[1]}:${f[0].padStart(2, '0')}`, weekdays: dow }, now);
}
/** "tomorrow 1:00 AM" / "Sat 4:00 AM" / "today 6:30 PM" */
export const whenAt = (ms: number, now = Date.now()) => `${dayWord(ms, now)} ${hm(minOfDay(ms))}`;

// ------------------------------------------------------------------ conditional + recurring (automations)

/** "When…" conditions. All but `job` map onto real automation metric triggers. */
export type WhenKind = 'idle' | 'gpu' | 'miner' | 'shell' | 'packages' | 'job';
export interface WhenSpec {
  kind: WhenKind;
  /** idle minutes (`idle`) / quiet minutes (`gpu`) */
  minutes?: number;
  /** `job`: the job to wait for (gap: trigger type `job`) and its display title */
  job_id?: string;
  job_kind?: PowerJob['kind'];
  app?: string;
  title?: string;
}

/** gap: automation trigger `{type:'job'}` — fires once when a job seen by GET /power/jobs finishes or its process exits. */
export interface JobTrigger {
  type: 'job';
  job_id: string;
  app: string;
  kind: PowerJob['kind'];
  title: string;
  on: 'finish';
}
/** gap: `wake` on a schedule trigger — the agent arms a wake timer (or asks the WoL relay) for each fire time. */
export type WakeMethod = 'timer' | 'wol';
export type ScheduleTriggerX = { type: 'schedule'; cron?: string; time?: string; weekdays?: Weekday[]; wake?: WakeMethod | null };

/** gap: GET /power/jobs — long-running work the agent can see (render, download…) */
export interface PowerJob {
  id: string;
  kind: 'render' | 'download' | 'encode' | 'build' | 'other';
  app: string;
  title: string;
  detail: string;
  progress: number | null;
  eta_s: number | null;
}

export const TEMPLATE_WHEN = 'power.when';
export const TEMPLATE_EVERY = 'power.every';

/** "the Steam download" / "the Blender render" */
export const jobPhrase = (title: string | undefined, app?: string) => `the ${title ?? app?.replace(/\.exe$/i, '') ?? 'job'}`;

export function whenText(w: WhenSpec): string {
  switch (w.kind) {
    case 'idle':
      return `I’m away for ${w.minutes ?? 30} min`;
    case 'gpu':
      return `the GPU is idle for ${w.minutes ?? 10} min`;
    case 'miner':
      return 'the miner stops';
    case 'shell':
      return 'shell jobs finish';
    case 'packages':
      return 'updates finish installing';
    case 'job':
      return `${jobPhrase(w.title, w.app)} finishes`;
  }
}

function trigger(w: WhenSpec): AutomationInput['trigger'] {
  switch (w.kind) {
    case 'idle':
      return { type: 'metric', path: 'system.idle_s', op: '>=', value: (w.minutes ?? 30) * 60, for_s: 0 };
    case 'gpu':
      return { type: 'metric', path: 'system.gpu.0.usage', op: '<', value: 10, for_s: (w.minutes ?? 10) * 60 };
    case 'miner':
      return { type: 'metric', path: 'miner.state', op: '!=', value: 'mining', for_s: 60 };
    case 'shell':
      return { type: 'metric', path: 'shell.running', op: '==', value: 0, for_s: 15 };
    case 'packages':
      return { type: 'metric', path: 'packages.upgrade_all_running', op: '==', value: false, for_s: 30 };
    case 'job': {
      // backend gap: no job/process-exit trigger yet
      const t: JobTrigger = { type: 'job', job_id: w.job_id ?? '', app: w.app ?? '', kind: w.job_kind ?? 'other', title: w.title ?? w.app ?? 'job', on: 'finish' };
      return t as unknown as AutomationInput['trigger'];
    }
  }
}

const powerStep = (op: PowerOp) => ({ action: 'power.' + op, args: {} });

/** One-shot conditional schedule. Make it disarm itself with `selfDisarm` once you know the id. */
export function whenAutomation(op: PowerOp, w: WhenSpec): AutomationInput {
  const meta = OPS[op];
  return {
    name: `${meta.label} when ${whenText(w)}`.replace('I’m away', 'you’re away'),
    description: 'Created from Power. Runs once, then turns itself off.',
    enabled: true,
    trigger: trigger(w),
    conditions: [],
    actions: [powerStep(op)],
    cooldown_s: 300,
    allow_dangerous: meta.danger,
    notify: true,
    template: TEMPLATE_WHEN,
  };
}
/** Disable-self first, then the power step(s): real `automation.set_enabled` keeps it one-shot. */
export const selfDisarm = (a: Automation) => [{ action: 'automation.set_enabled', args: { id: a.id, enabled: false } }, ...a.actions.filter((s) => s.action !== 'automation.set_enabled')];

export function everyAutomation(op: PowerOp, min: number, days: Weekday[], idleOnly: boolean): AutomationInput {
  const meta = OPS[op];
  const all = !days.length || days.length === 7;
  return {
    name: `${meta.label} ${daysLabel(days).toLowerCase()} at ${hm(min)}`,
    description: idleOnly ? 'Created from Power. Skipped while someone is using the PC.' : 'Created from Power.',
    enabled: true,
    trigger: { type: 'schedule', time: hhmm(min), ...(all ? {} : { weekdays: days }) },
    conditions: idleOnly ? [{ type: 'metric', path: 'system.idle_s', op: '>=', value: 900 }] : [],
    actions: [powerStep(op)],
    cooldown_s: 3600,
    allow_dangerous: meta.danger,
    notify: true,
    template: TEMPLATE_EVERY,
  };
}

/** The power op an automation runs (first `power.*` step), or null. */
export function automationOp(a: Automation): PowerOp | null {
  for (const s of a.actions) {
    const id = s.action.replace(/^power\./, '');
    if (s.action.startsWith('power.') && isOp(id)) return id;
  }
  return null;
}

/** A schedule that wakes the PC first (gap field `trigger.wake`) — listed under Wake, not Schedules. */
export const isWakeAutomation = (a: Automation) => a.trigger.type === 'schedule' && !!(a.trigger as ScheduleTriggerX).wake;

/** Minutes after midnight of a schedule trigger (time or simple cron). */
export function triggerMin(t: Automation['trigger']): number | null {
  if (t.type !== 'schedule') return null;
  const m = parseHhmm(t.time);
  if (m != null) return m;
  const f = t.cron?.trim().split(/\s+/);
  return f && /^\d+$/.test(f[0]) && /^\d+$/.test(f[1]) ? Number(f[1]) * 60 + Number(f[0]) : null;
}
function triggerDays(t: Automation['trigger']): Weekday[] {
  if (t.type !== 'schedule') return [];
  if (t.weekdays) return t.weekdays;
  const f = t.cron?.trim().split(/\s+/);
  if (!f || f.length !== 5 || f[4] === '*') return [];
  const names = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  return f[4].split(',').map((x) => (/^\d$/.test(x) ? names[Number(x) % 7] : x.slice(0, 3).toLowerCase())) as Weekday[];
}

/**
 * Title generated from the structured trigger (never the stored free-text name, which may say "1am"):
 * "Lock at 1:00 AM", "Shut Down when the Steam download finishes", "Sleep when the GPU is idle for 10 min".
 */
export function automationTitle(a: Automation): string {
  const op = automationOp(a);
  if (!op) return a.name;
  const label = OPS[op].label;
  const t = a.trigger as AutomationInput['trigger'] & Record<string, unknown>;
  const min = triggerMin(a.trigger);
  if (min != null) return `${label} at ${hm(min)}`;
  const w = whenOf(a);
  return w ? `${label} when ${w}` : t.type === 'power' ? `${label} ${t.on === 'battery' ? 'on battery' : 'when plugged in'}` : a.name;
}

/** The "when …" clause of a conditional trigger, or null. */
export function whenOf(a: Automation): string | null {
  const t = a.trigger as AutomationInput['trigger'] & Record<string, unknown>;
  if (t.type === 'metric') {
    if (t.path === 'system.idle_s') return `you’re away for ${Math.round(Number(t.value) / 60)} min`;
    if (String(t.path).startsWith('system.gpu')) return `the GPU is idle for ${Math.max(1, Math.round(Number(t.for_s ?? 600) / 60))} min`;
    if (t.path === 'miner.state') return 'the miner stops';
    if (t.path === 'shell.running') return 'shell jobs finish';
    if (String(t.path).startsWith('packages')) return 'updates finish installing';
    return null;
  }
  if ((t.type as string) === 'job') return `${jobPhrase(t.title as string | undefined, t.app as string | undefined)} finishes`;
  if ((t.type as string) === 'process') return `${String(t.name ?? 'an app').replace(/\.exe$/i, '')} quits`;
  return null;
}

/** Short human line for an automation's trigger ("Sun–Thu · 1:00 AM"). */
export function automationWhen(a: Automation): string {
  const t = a.trigger as AutomationInput['trigger'] & Record<string, unknown>;
  const min = triggerMin(a.trigger);
  if (min != null) return `${daysLabel(triggerDays(a.trigger))} · ${hm(min)}`;
  if (t.type === 'schedule') return t.cron ? `Cron ${t.cron}` : 'On a schedule';
  const w = whenOf(a);
  if (w) return `When ${w}`;
  if (t.type === 'power') return t.on === 'battery' ? 'On battery' : t.on === 'plugged' ? 'When plugged in' : 'On power change';
  if (t.type === 'event') return `On ${t.topic}`;
  return 'Manual';
}

/** Days label for a schedule automation ("Sun–Thu"). */
export const automationDays = (a: Automation) => daysLabel(triggerDays(a.trigger));

// ------------------------------------------------------------------ wake, do X, sleep (automations + gap `trigger.wake`)

export type WakeTask = 'none' | 'updates' | 'mine' | 'shortcut';
export interface WakePlan {
  min: number;
  days: Weekday[];
  method: WakeMethod;
  task: WakeTask;
  /** `shortcut` task */
  shortcut?: { id: string; name: string } | null;
  /** `mine` task: hours before sleeping again */
  mineHours?: number;
  sleepAfter: boolean;
}
export const TEMPLATE_WAKE = 'power.wake';

export function wakeTaskText(p: Pick<WakePlan, 'task' | 'shortcut' | 'mineHours'>): string {
  switch (p.task) {
    case 'updates':
      return 'install updates';
    case 'mine':
      return `mine for ${p.mineHours ?? 3} h`;
    case 'shortcut':
      return `run “${p.shortcut?.name ?? 'a shortcut'}”`;
    default:
      return 'stay awake 30 min';
  }
}

/**
 * Recurring wake as a real automation: a schedule trigger with the gap field `wake` (agent arms a wake
 * timer or asks the WoL relay ahead of each fire time), the task, then sleep. The first step keeps the
 * PC awake so Windows' 2-minute unattended-sleep timeout doesn't put it straight back to sleep.
 */
export function wakeAutomation(p: WakePlan): AutomationInput {
  const all = !p.days.length || p.days.length === 7;
  const steps: AutomationInput['actions'] = [{ action: 'power.keep_awake', args: { enabled: true, minutes: p.task === 'mine' ? (p.mineHours ?? 3) * 60 + 10 : p.task === 'none' ? 30 : 240 } }];
  if (p.task === 'updates') steps.push({ action: 'packages.upgrade_all', args: { wait: true } });
  if (p.task === 'mine') steps.push({ action: 'miner.start', args: {} });
  if (p.task === 'shortcut' && p.shortcut) steps.push({ action: 'shortcut.run', args: { id: p.shortcut.id, wait: true } });
  if (p.sleepAfter && p.task !== 'none') {
    if (p.task === 'mine') steps.push({ action: 'miner.stop', args: {}, delay_s: (p.mineHours ?? 3) * 3600 });
    steps.push({ action: 'power.keep_awake', args: { enabled: false } }, { action: 'power.sleep', args: {}, delay_s: 60, continue_on_error: true });
  }
  const trig: ScheduleTriggerX = { type: 'schedule', time: hhmm(p.min), ...(all ? {} : { weekdays: p.days }), wake: p.method };
  const name = p.task === 'none' ? `Wake at ${hm(p.min)}` : `Wake at ${hm(p.min)}, ${wakeTaskText(p)}${p.sleepAfter ? ', then sleep' : ''}`;
  return {
    name,
    description: `Created from Power. Wakes the PC ${p.method === 'wol' ? 'with Wake-on-LAN' : 'with a wake timer'} ${daysLabel(p.days).toLowerCase()}.`,
    enabled: true,
    trigger: trig as AutomationInput['trigger'],
    conditions: [],
    actions: steps,
    cooldown_s: 3600,
    allow_dangerous: p.task === 'updates' || (p.task === 'shortcut' && !!p.shortcut),
    notify: true,
    template: TEMPLATE_WAKE,
  };
}
/** "Install updates, then sleep" from a stored wake automation's steps. */
export function wakeSummary(a: Automation): string {
  const ids = a.actions.map((s) => s.action);
  const sleeps = ids.includes('power.sleep');
  const what = ids.includes('packages.upgrade_all') ? 'Install updates' : ids.includes('miner.start') ? 'Mine' : ids.includes('shortcut.run') ? 'Run a shortcut' : 'Stay awake';
  return sleeps ? `${what}, then sleep` : what;
}

// ------------------------------------------------------------------ restart signals

/** gap: `power.reboot` — Windows' own "restart required" flags (registry), plus when it started. */
export interface RebootInfo {
  pending: boolean;
  /** windows_update = WindowsUpdate\Auto Update\RebootRequired; cbs = Component Based Servicing\RebootPending;
   *  file_rename = Session Manager PendingFileRenameOperations; driver = PnP reboot required */
  reasons: ('windows_update' | 'cbs' | 'file_rename' | 'driver')[];
  since_ms: number | null;
  /** titles of the updates waiting for the reboot */
  updates: string[];
}

export type SignalId = 'reboot' | 'uptime' | 'memory';
export interface Signal {
  id: SignalId;
  applies: boolean;
  icon: IconName;
  title: string;
  detail: string;
}

/**
 * gap: `power.mem_trend` — the agent's own fit of committed memory since boot (it keeps a day of
 * samples; GET /system/history only holds the last few minutes on a fresh agent). Fallback: the slope
 * of GET /system/history?window_ms=86400000 when that covers 6 h or more.
 */
export interface MemTrend {
  /** least-squares slope of memory %, per day */
  pct_per_day: number;
  since_ms: number;
  now_pct: number;
  /** processes whose working set grew the most since boot */
  top: { name: string; grew_mb: number }[];
}

/** Slope (% per day) of `mem` over history points, or null if they span < 6 h. */
export function memSlope(points: { ts: number; mem: number }[]): { pct_per_day: number; since_ms: number; now_pct: number } | null {
  if (points.length < 6) return null;
  const t0 = points[0].ts;
  const span = points.at(-1)!.ts - t0;
  if (span < 6 * 3600e3) return null;
  const xs = points.map((p) => (p.ts - t0) / 86400e3);
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = points.reduce((a, p) => a + p.mem, 0) / points.length;
  let num = 0;
  let den = 0;
  points.forEach((p, i) => ((num += (xs[i] - mx) * (p.mem - my)), (den += (xs[i] - mx) ** 2)));
  return den ? { pct_per_day: num / den, since_ms: t0, now_pct: points.at(-1)!.mem } : null;
}

const REASON: Record<RebootInfo['reasons'][number], string> = {
  windows_update: 'Windows Update',
  cbs: 'Windows servicing',
  file_rename: 'A pending file replace',
  driver: 'A driver install',
};

/**
 * Local heuristic (no AI): which real signals say a restart would help, strongest first.
 *   reboot  — Windows itself has a restart pending (`power.reboot`, gap) or Windows updates are staged (packages)
 *   uptime  — up 7+ days
 *   memory  — memory climbing ≥ 3 %/day and above 65 % now (a leak a restart clears)
 */
export function restartSignals(o: { reboot?: RebootInfo | null; winupdates: number; uptime_s: number | null; mem: MemTrend | ReturnType<typeof memSlope>; memPct: number | null }): Signal[] {
  const r = o.reboot;
  const pending = !!r?.pending || o.winupdates > 0;
  const n = r?.updates.length || o.winupdates;
  const who = r?.reasons.length ? REASON[r.reasons[0]] : 'Windows Update';
  const reboot: Signal = {
    id: 'reboot',
    applies: pending,
    icon: 'package',
    title: pending ? `${who} is waiting for a restart` : 'No restart pending',
    detail: pending
      ? `${n ? `${n} update${n === 1 ? '' : 's'} finish${n === 1 ? 'es' : ''} installing on restart` : 'Changes finish on restart'}${r?.since_ms ? ` · pending since ${dayWord(r.since_ms)}` : ''}`
      : 'Windows hasn’t asked for one',
  };
  const up = o.uptime_s ?? 0;
  const uptime: Signal = { id: 'uptime', applies: up >= 7 * 86400, icon: 'clock', title: `Up ${upFor(up)}`, detail: up >= 7 * 86400 ? 'A week or more without a fresh start' : 'Less than a week — fine' };
  const m = o.mem;
  const leak = !!m && m.pct_per_day >= 3 && m.now_pct >= 65;
  const memory: Signal = {
    id: 'memory',
    applies: leak,
    icon: 'memory',
    title: m ? (leak ? `Memory creeping up ${m.pct_per_day.toFixed(1)}% a day` : 'Memory steady') : `Memory ${o.memPct != null ? `${Math.round(o.memPct)}%` : 'unknown'}`,
    detail: m
      ? `${Math.round(m.now_pct)}% used now${'top' in m && m.top.length ? ` · mostly ${m.top.map((t) => t.name.replace(/\.exe$/i, '')).join(' and ')}` : ''}`
      : 'Not enough history yet to spot a leak',
  };
  return [reboot, memory, uptime].sort((a, b) => Number(b.applies) - Number(a.applies));
}
