// Battery alerts and the morning full-charge schedule, stored as ordinary Automations
// (docs/API.md "Automations") so they show up, run and can be edited on the Automations page.
// Rules are recognised by our `template` id first, then by shape, so a hand-made "Alert at 15%
// battery" automation is reflected (and toggled) instead of duplicated.

import type { Automation, AutomationInput, Weekday } from '$lib/types/extras';

export type RuleKey = 'low' | 'powercut';

const isMetric = (a: Automation): a is Automation & { trigger: Extract<Automation['trigger'], { type: 'metric' }> } => a.trigger.type === 'metric';
const alerts = (a: Automation) => a.actions.some((s) => s.action === 'alert.send');

export const RULES: Record<RuleKey, { template: string; match: (a: Automation) => boolean; make: () => AutomationInput }> = {
  low: {
    template: 'battery-low-20',
    match: (a) => isMetric(a) && a.trigger.path === 'system.battery.percent' && (a.trigger.op === '<' || a.trigger.op === '<=') && alerts(a),
    make: () => ({
      name: 'Alert when battery drops below 20%',
      description: 'Sends an alert to your devices when the PC battery falls below 20% while unplugged.',
      template: 'battery-low-20',
      enabled: true,
      trigger: { type: 'metric', path: 'system.battery.percent', op: '<', value: 20, for_s: 0 },
      conditions: [{ type: 'power', on: 'battery' }],
      actions: [{ action: 'alert.send', args: { title: 'PC battery below 20%', body: 'Plug it in soon — the PC is running on battery.', level: 'warning', desktop: true } }],
      cooldown_s: 1800,
    }),
  },
  powercut: {
    template: 'battery-power-cut',
    match: (a) =>
      isMetric(a) &&
      ((a.trigger.path === 'system.battery.plugged' && a.trigger.value === false) || (a.trigger.path === 'system.battery.state' && a.trigger.value === 'discharging')) &&
      (a.trigger.for_s ?? 0) >= 60 &&
      alerts(a),
    make: () => ({
      name: 'Alert if on battery for 10 minutes',
      description: 'Possible power cut: alerts you when the always-on PC has been unplugged for 10 minutes.',
      template: 'battery-power-cut',
      enabled: true,
      trigger: { type: 'metric', path: 'system.battery.plugged', op: '==', value: false, for_s: 600 },
      conditions: [],
      actions: [{ action: 'alert.send', args: { title: 'PC on battery for 10 minutes', body: 'Possible power cut — the PC has been unplugged for 10 minutes.', level: 'warning' } }],
      cooldown_s: 3600,
    }),
  },
};

/** The automation behind a rule: ours by template, else the first enabled look-alike, else any look-alike. */
export function findRule(list: Automation[] | undefined, key: RuleKey): Automation | null {
  if (!list) return null;
  const r = RULES[key];
  const mine = list.find((a) => a.template === r.template);
  if (mine) return mine;
  const like = list.filter(r.match);
  return like.find((a) => a.enabled) ?? like[0] ?? null;
}

/** Threshold (%) of a low-battery automation, for the row subtitle. */
export function lowThreshold(a: Automation | null): number {
  if (a && a.trigger.type === 'metric' && typeof a.trigger.value === 'number') return a.trigger.value;
  return 20;
}

/** Minutes of a power-cut automation's `for_s`. */
export function cutMinutes(a: Automation | null): number {
  if (a && a.trigger.type === 'metric' && a.trigger.for_s) return Math.round(a.trigger.for_s / 60);
  return 10;
}

// ------------------------------------------------------------------ morning full charge

export const WEEKDAYS: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri'];
export const EVERYDAY: Weekday[] = [];
export type DaysKey = 'weekdays' | 'everyday';

export interface MorningPlan {
  from: string; // "06:00"
  until: string; // "10:00"
  days: DaysKey;
  back: number; // limit to return to
}

export const MORNING_FULL = 'battery-morning-full';
export const MORNING_BACK = 'battery-morning-revert';

export function findMorning(list: Automation[] | undefined): { full: Automation | null; back: Automation | null } {
  return { full: list?.find((a) => a.template === MORNING_FULL) ?? null, back: list?.find((a) => a.template === MORNING_BACK) ?? null };
}

export function planOf(full: Automation | null, back: Automation | null, fallbackBack: number): MorningPlan {
  const t = (a: Automation | null, d: string) => (a && a.trigger.type === 'schedule' && a.trigger.time ? a.trigger.time : d);
  const wd = full && full.trigger.type === 'schedule' ? (full.trigger.weekdays ?? []) : WEEKDAYS;
  const lim = back?.actions.find((s) => s.action === 'perf.set_charge_limit')?.args?.limit;
  return { from: t(full, '06:00'), until: t(back, '10:00'), days: wd.length === 0 ? 'everyday' : 'weekdays', back: typeof lim === 'number' ? lim : fallbackBack };
}

export function morningInputs(p: MorningPlan): [AutomationInput, AutomationInput] {
  const weekdays = p.days === 'weekdays' ? WEEKDAYS : EVERYDAY;
  const when = p.days === 'weekdays' ? 'on weekday mornings' : 'every morning';
  return [
    {
      name: `Charge to 100% ${when}`,
      description: `Raises the charge limit to 100% at ${p.from} so the battery is full when you leave.`,
      template: MORNING_FULL,
      enabled: true,
      trigger: { type: 'schedule', time: p.from, weekdays },
      conditions: [],
      actions: [{ action: 'perf.set_charge_limit', args: { limit: 100 } }],
      cooldown_s: 60,
    },
    {
      name: `Back to ${p.back}% after the morning`,
      description: `Returns the charge limit to ${p.back}% at ${p.until}.`,
      template: MORNING_BACK,
      enabled: true,
      trigger: { type: 'schedule', time: p.until, weekdays },
      conditions: [],
      actions: [{ action: 'perf.set_charge_limit', args: { limit: p.back } }],
      cooldown_s: 60,
    },
  ];
}

/** "6:00" from "06:00", in the user's clock style. */
export function clockLabel(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date();
  d.setHours(h || 0, m || 0, 0, 0);
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(d);
}
