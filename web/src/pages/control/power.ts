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
    op: 'hibernate', label: 'Hibernate', verb: 'hibernate', blurb: 'Saves session to disk', short: 'Hibernate', icon: 'moon', tone: 'cool', instant: false, danger: false, schedulable: true,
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

export type PowerScheduledX = PowerScheduled & {
  /** gap: postpone (15 min at a time) until the user has been idle this long */
  require_idle_s?: number | null;
  /** gap: wake timer armed alongside a scheduled sleep/hibernate */
  wake_at_ms?: number | null;
};
export type PowerX = Omit<PowerState, 'scheduled'> & { scheduled: PowerScheduledX | null; wake?: WakeInfo };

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
export function daysLabel(days: Weekday[]): string {
  if (!days.length || days.length === 7) return 'Every day';
  const set = new Set(days);
  const wk: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri'];
  if (days.length === 5 && wk.every((d) => set.has(d))) return 'Weekdays';
  if (days.length === 2 && set.has('sat') && set.has('sun')) return 'Weekends';
  return 'Every ' + WEEKDAYS.filter((d) => set.has(d.id)).map((d) => d.long.slice(0, 3)).join(', ');
}

// ------------------------------------------------------------------ conditional + recurring (automations)

/** "When…" conditions. All but `job` map onto real automation metric triggers. */
export type WhenKind = 'idle' | 'gpu' | 'miner' | 'shell' | 'packages' | 'job';
export interface WhenSpec {
  kind: WhenKind;
  /** idle minutes */
  minutes?: number;
  /** `job`: process to wait for (gap: trigger type `process`) and its display title */
  app?: string;
  title?: string;
}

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

export function whenText(w: WhenSpec): string {
  switch (w.kind) {
    case 'idle':
      return `idle for ${w.minutes ?? 30} min`;
    case 'gpu':
      return 'GPU under 10% for 10 min';
    case 'miner':
      return 'mining stops';
    case 'shell':
      return 'shell jobs finish';
    case 'packages':
      return 'updates finish installing';
    case 'job':
      return `${w.title ?? w.app ?? 'the job'} finishes`;
  }
}

function trigger(w: WhenSpec): AutomationInput['trigger'] {
  switch (w.kind) {
    case 'idle':
      return { type: 'metric', path: 'system.idle_s', op: '>=', value: (w.minutes ?? 30) * 60, for_s: 0 };
    case 'gpu':
      return { type: 'metric', path: 'system.gpu.0.usage', op: '<', value: 10, for_s: 600 };
    case 'miner':
      return { type: 'metric', path: 'miner.state', op: '!=', value: 'mining', for_s: 60 };
    case 'shell':
      return { type: 'metric', path: 'shell.running', op: '==', value: 0, for_s: 15 };
    case 'packages':
      return { type: 'metric', path: 'packages.upgrade_all_running', op: '==', value: false, for_s: 30 };
    case 'job':
      // backend gap: no process-exit trigger yet
      return { type: 'process', name: w.app ?? '', on: 'exit' } as unknown as AutomationInput['trigger'];
  }
}

const powerStep = (op: PowerOp) => ({ action: 'power.' + op, args: {} });

/** One-shot conditional schedule. Make it disarm itself with `selfDisarm` once you know the id. */
export function whenAutomation(op: PowerOp, w: WhenSpec): AutomationInput {
  const meta = OPS[op];
  return {
    name: `${meta.label} when ${whenText(w)}`,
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

/** Short human line for an automation's trigger. */
export function automationWhen(a: Automation): string {
  const t = a.trigger as AutomationInput['trigger'] & Record<string, unknown>;
  if (t.type === 'schedule') {
    const min = parseHhmm(t.time as string);
    if (min != null) return `${daysLabel((t.weekdays as Weekday[]) ?? [])} at ${hm(min)}`;
    return t.cron ? `Cron ${t.cron}` : 'On a schedule';
  }
  if (t.type === 'metric') {
    if (t.path === 'system.idle_s') return `When idle for ${Math.round(Number(t.value) / 60)} min`;
    if (String(t.path).startsWith('system.gpu')) return 'When the GPU is quiet';
    if (t.path === 'miner.state') return 'When mining stops';
    if (t.path === 'shell.running') return 'When shell jobs finish';
    if (String(t.path).startsWith('packages')) return 'When updates finish';
    return `When ${t.path} ${t.op} ${t.value}`;
  }
  // `process` triggers aren't in the typed union yet but the engine may still send them
  if ((t.type as string) === 'process') return `When ${String(t.name ?? 'a process')} quits`;
  if (t.type === 'power') return t.on === 'battery' ? 'On battery' : t.on === 'plugged' ? 'When plugged in' : 'On power change';
  if (t.type === 'event') return `On ${t.topic}`;
  return 'Manual';
}
