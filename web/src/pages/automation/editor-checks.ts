// Instant, local intelligence for the automation editor (no network):
//   suggestName(draft)            "Every night at 11 PM → Silent mode" (placeholder + auto value when the name is empty)
//   semanticHints(draft)          "Silent mode lowers fan speed… intended for “Cool down a hot GPU”?" + one-tap fixes
//   findConflicts(draft, others)  another enabled automation sets the opposite perf mode / miner state at an
//                                 overlapping time or trigger
//   selfConflicts(draft)          a condition that can never be true when its own trigger fires (+ remove fix)
//   (failure fixes live in diagnose.ts, shared with Run Detail)
// Fixes mutate the draft in place; the user still taps Save.

import type { ActionSpec } from '$lib/types/core';
import type { ActionStep, Automation, AutomationCondition, AutomationInput, AutomationTrigger, Weekday } from '$lib/types/extras';
import type { IconName } from '$lib/ui/icons';
import { stepTitle } from './catalog';
import { PATH, appName, conditionClash, conditionText, cronText, cronToSimple, daysText, triggerText } from './triggers';

export type Draft = AutomationInput & { icon?: string; color?: string; match?: 'all' | 'any'; unattended_home?: boolean };

export interface DraftFix {
  id: string;
  label: string;
  icon: IconName;
  /** the edit needs "Allow Protected Actions" (e.g. a shell step) */
  protected?: boolean;
  /** why this helps (shown as the chip's tooltip / under Optimize) */
  reason?: string;
  /** mutate the draft; returns the index of the step to highlight (if any) */
  apply: (d: Draft) => number | void;
}

export interface Hint {
  id: string;
  text: string;
  fixes: DraftFix[];
}

export interface Conflict {
  id: string;
  other: Automation;
  /** "Silent at 11 PM" */
  theirs: string;
  /** "Both run at 11 PM, so whichever runs last wins." */
  why: string;
}

// ---------------------------------------------------------------- helpers

const modeOf = (steps: ActionStep[]) => {
  const s = [...steps].reverse().find((x) => x.action === 'perf.set_mode');
  return s ? String(s.args?.mode ?? 'silent') : null;
};
const minerOf = (steps: ActionStep[]): 'run' | 'stop' | null => {
  const s = [...steps].reverse().find((x) => /^miner\.(pause|stop|resume|start)$/.test(x.action));
  if (!s) return null;
  return /pause|stop/.test(s.action) ? 'stop' : 'run';
};
const MODE = (m: string) => m[0].toUpperCase() + m.slice(1);

function hmShort(h: number, m: number) {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.toLocaleTimeString(undefined, m ? { hour: 'numeric', minute: '2-digit' } : { hour: 'numeric' });
}

/** A schedule trigger reduced to a single time of day + days, when it is one. */
function simpleTime(t: AutomationTrigger): { min: number; days: Weekday[] } | null {
  if (t.type !== 'schedule') return null;
  const s = t.cron ? cronToSimple(t.cron) : { time: t.time ?? '', weekdays: t.weekdays ?? [] };
  if (!s) return null;
  const [h, m] = s.time.split(':').map(Number);
  if (!Number.isFinite(h)) return null;
  return { min: h * 60 + (m || 0), days: s.weekdays };
}

const ALL_DAYS: Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const daysOverlap = (a: Weekday[], b: Weekday[]) => {
  const A = new Set(a.length ? a : ALL_DAYS);
  return (b.length ? b : ALL_DAYS).some((d) => A.has(d));
};

const goalOf = (d: { name: string; description?: string }) => `${d.name} ${d.description ?? ''}`.toLowerCase();
const isTemp = (t: AutomationTrigger) => t.type === 'metric' && (t.path === PATH.gpuTemp || t.path === PATH.cpuTemp) && /^>/.test(t.op);
const isApp = (t: AutomationTrigger) => t.type === 'metric' && t.path === PATH.windows;
const isGameApp = (t: AutomationTrigger) => isApp(t) && /steam|game|epic|battle|riot|xbox|valorant|cs2|dota|fortnite|minecraft/i.test(String((t as { value: unknown }).value));
const isLowBattery = (t: AutomationTrigger) => (t.type === 'metric' && t.path === PATH.battery && t.op.startsWith('<')) || (t.type === 'power' && t.on === 'battery');

/** "at 11 PM" / "when Steam opens" / "when GPU is above 85°C" */
export function whenShort(t: AutomationTrigger): string {
  const st = simpleTime(t);
  if (st) return `at ${hmShort(Math.floor(st.min / 60), st.min % 60)}`;
  if (t.type === 'manual') return 'when you run it';
  const s = triggerText(t);
  return s.startsWith('When ') ? 'when ' + s.slice(5).replace(/ for \d+ (min|s)$/, '') : s[0].toLowerCase() + s.slice(1);
}

// ---------------------------------------------------------------- name suggestion

function triggerPhrase(t: AutomationTrigger): string {
  const st = simpleTime(t);
  if (st) {
    const h = Math.floor(st.min / 60);
    const at = hmShort(h, st.min % 60);
    const days = st.days.length && st.days.length < 7 ? daysText(st.days) : '';
    if (days === 'on weekdays') return `Weekdays at ${at}`;
    if (days === 'on weekends') return `Weekends at ${at}`;
    if (days) return `${days.replace(/^on /, '').replace(/^./, (c) => c.toUpperCase())} at ${at}`;
    const part = h >= 20 || h < 4 ? 'night' : h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
    return `Every ${part} at ${at}`;
  }
  if (t.type === 'schedule' && t.cron) return cronText(t.cron);
  if (t.type === 'manual') return '';
  if (isApp(t)) return `${appName(String((t as { value: unknown }).value))} opens`;
  const s = triggerText(t).replace(/^When /, '').replace(/ for \d+ (min|s)$/, '');
  return s[0].toUpperCase() + s.slice(1);
}

export function suggestName(d: Draft, specs?: ActionSpec[]): string {
  if (!d.actions.length) return '';
  const act = stepTitle(d.actions[0], specs);
  const more = d.actions.length > 1 ? ` +${d.actions.length - 1}` : '';
  const trig = triggerPhrase(d.trigger);
  return (trig ? `${trig} → ${act}${more}` : `${act}${more}`).slice(0, 60);
}

// ---------------------------------------------------------------- semantic hints

function setMode(mode: string): DraftFix['apply'] {
  return (d) => {
    const i = d.actions.findIndex((s) => s.action === 'perf.set_mode');
    if (i >= 0) d.actions[i] = { ...d.actions[i], args: { ...d.actions[i].args, mode } };
    return i;
  };
}
function addStep(step: ActionStep, at: 'start' | 'end' = 'start'): DraftFix['apply'] {
  return (d) => {
    if (d.actions.some((s) => s.action === step.action)) return;
    if (at === 'start') d.actions.unshift(step);
    else d.actions.push(step);
    return at === 'start' ? 0 : d.actions.length - 1;
  };
}

export function semanticHints(d: Draft): Hint[] {
  const out: Hint[] = [];
  const goal = goalOf(d);
  const mode = modeOf(d.actions);
  const miner = minerOf(d.actions);
  const quoted = d.name.trim() ? `“${d.name.trim()}”` : 'this automation';
  const coolGoal = /\b(cool|hot|heat|temp|thermal|overheat)/.test(goal) || isTemp(d.trigger);
  const gameGoal = /\b(game|gaming|play|steam)\b/.test(goal) || isGameApp(d.trigger);
  const quietGoal = /\b(quiet|silent|night|sleep|bed|calm)\b/.test(goal);

  if (coolGoal && mode === 'silent') {
    const fixes: DraftFix[] = [{ id: 'balanced', label: 'Use Balanced', icon: 'gauge', apply: setMode('balanced') }];
    if (miner !== 'stop') fixes.push({ id: 'pause-miner', label: 'Also pause mining', icon: 'pickaxe', apply: addStep({ action: 'miner.pause' }) });
    out.push({ id: 'cool-silent', text: `Silent mode lowers fan speed, so a hot GPU can stay hot for longer. Is that intended for ${quoted}? Balanced keeps the fans up, and pausing the miner cuts the heat at the source.`, fixes });
  }
  if (gameGoal && mode === 'silent') out.push({ id: 'game-silent', text: `Silent mode caps performance, so games will run slower. Turbo is the usual choice for ${quoted}.`, fixes: [{ id: 'turbo', label: 'Use Turbo', icon: 'bolt', apply: setMode('turbo') }] });
  if (gameGoal && miner === 'run')
    out.push({
      id: 'game-miner',
      text: 'Mining while you play takes GPU power away from the game.',
      fixes: [
        {
          id: 'pause',
          label: 'Pause mining instead',
          icon: 'pickaxe',
          apply: (x) => {
            const i = x.actions.findIndex((s) => /^miner\.(resume|start)$/.test(s.action));
            if (i >= 0) x.actions[i] = { action: 'miner.pause' };
            return i;
          },
        },
      ],
    });
  if (isLowBattery(d.trigger) && (mode === 'turbo' || miner === 'run'))
    out.push({
      id: 'battery-drain',
      text: `${mode === 'turbo' ? 'Turbo' : 'Mining'} drains the battery fast, the opposite of what you want when it’s low.`,
      fixes: mode === 'turbo' ? [{ id: 'silent', label: 'Use Silent', icon: 'moon', apply: setMode('silent') }] : [{ id: 'pause', label: 'Pause mining instead', icon: 'pickaxe', apply: (x) => { const i = x.actions.findIndex((s) => /^miner\.(resume|start)$/.test(s.action)); if (i >= 0) x.actions[i] = { action: 'miner.pause' }; return i; } }],
    });
  if (quietGoal && !coolGoal && mode === 'turbo') out.push({ id: 'quiet-turbo', text: `Turbo spins the fans up. Is that intended for ${quoted}?`, fixes: [{ id: 'silent', label: 'Use Silent', icon: 'moon', apply: setMode('silent') }] });
  if (d.notify && d.actions.length && d.actions.every((s) => s.action === 'alert.send'))
    out.push({ id: 'double-alert', text: '“Notify me when it runs” plus an alert step means two notifications every time.', fixes: [{ id: 'notify-off', label: 'Turn off Notify me', icon: 'bell', apply: (x) => void (x.notify = false) }] });
  return out;
}

// ---------------------------------------------------------------- conflicts

function overlap(a: { trigger: AutomationTrigger; conditions?: AutomationCondition[] }, b: { trigger: AutomationTrigger }): string | null {
  const ta = a.trigger;
  const tb = b.trigger;
  const sa = simpleTime(ta);
  const sb = simpleTime(tb);
  if (sa && sb) {
    if (!daysOverlap(sa.days, sb.days)) return null;
    const diff = Math.abs(sa.min - sb.min);
    const d = Math.min(diff, 1440 - diff);
    if (d === 0) return `Both run ${whenShort(ta)}, so whichever finishes last wins.`;
    if (d <= 45) return `They run ${d} min apart, so one undoes the other.`;
    return null;
  }
  if (ta.type === 'metric' && tb.type === 'metric' && ta.path === tb.path && typeof ta.value === 'number' && typeof tb.value === 'number') {
    const up = (op: string) => op.startsWith('>');
    if (up(ta.op) === up(tb.op)) return `Both fire as ${ta.path === PATH.gpuTemp ? 'the GPU heats up' : ta.path === PATH.battery ? 'the battery drains' : 'the same reading changes'}.`;
    return null;
  }
  if ((isTemp(ta) && isGameApp(tb)) || (isGameApp(ta) && isTemp(tb))) return 'Games heat the GPU, so both can fire in the same session and keep switching modes.';
  if (ta.type === 'power' && tb.type === 'power' && (ta.on === tb.on || ta.on === 'change' || tb.on === 'change')) return 'Both run when the power source changes.';
  if (isLowBattery(ta) && isLowBattery(tb)) return 'Both run while the PC is on battery.';
  if ((sa && isApp(tb)) || (sb && isApp(ta))) {
    const app = appName(String(((isApp(ta) ? ta : tb) as { value: unknown }).value));
    return `If ${app} is open ${whenShort(sa ? ta : tb)}, they fight over the setting.`;
  }
  return null;
}

export function findConflicts(d: Draft, others: Automation[], selfId?: string | null): Conflict[] {
  const mode = modeOf(d.actions);
  const miner = minerOf(d.actions);
  if (!mode && !miner) return [];
  const out: Conflict[] = [];
  for (const o of others) {
    if (o.id === selfId || !o.enabled) continue;
    const om = modeOf(o.actions);
    const on = minerOf(o.actions);
    let theirs = '';
    if (mode && om && om !== mode) theirs = `${MODE(om)} ${whenShort(o.trigger)}`;
    else if (miner && on && on !== miner) theirs = `${on === 'run' ? 'Resumes mining' : 'Pauses mining'} ${whenShort(o.trigger)}`;
    if (!theirs) continue;
    const why = overlap(d, o);
    if (why) out.push({ id: `${o.id}:${theirs}`, other: o, theirs, why });
  }
  return out;
}

// ---------------------------------------------------------------- own trigger vs own conditions

export interface SelfConflict {
  /** stable per condition (index + content), for dismissing */
  id: string;
  /** which condition to remove to fix it */
  index: number;
  condition: AutomationCondition;
  /** "Between 9:00 AM and 5:00 PM on weekdays" */
  what: string;
  /** "It runs at 11:00 PM, outside 9:00 AM–5:00 PM, so it would never run." */
  why: string;
}

/**
 * Conditions that can never be true when this automation's own trigger fires (a schedule at 11 PM with a
 * 9–5 window, schedule days with no overlap, "when unplugged" + "On AC power"…). Pure: no draft mutation.
 * With Match = Any, one clashing condition doesn't block the run unless every condition clashes.
 */
export function selfConflicts(d: { trigger: AutomationTrigger; conditions?: AutomationCondition[]; match?: 'all' | 'any' }): SelfConflict[] {
  const conds = d.conditions ?? [];
  const out: SelfConflict[] = [];
  conds.forEach((c, index) => {
    const why = conditionClash(d.trigger, c);
    if (why) out.push({ id: `self:${index}:${JSON.stringify(c)}`, index, condition: c, what: conditionText(c), why });
  });
  if (d.match === 'any' && out.length < conds.length) return [];
  return out;
}

/** One-tap fix: drop that condition (found by content, so an earlier edit can't remove the wrong one). */
export function removeConditionFix(s: SelfConflict): DraftFix {
  const sig = JSON.stringify(s.condition);
  return {
    id: `${s.id}:remove`,
    label: 'Remove Condition',
    icon: 'minus',
    reason: `Removes “${s.what}” so it can run.`,
    apply: (x) => {
      const list = x.conditions ?? [];
      const i = list.findIndex((c) => JSON.stringify(c) === sig);
      if (i >= 0) x.conditions = list.filter((_, k) => k !== i);
    },
  };
}

// ---------------------------------------------------------------- duplicates

const sigTrigger = (t: AutomationTrigger) => JSON.stringify(t, Object.keys(t).sort());
const sigSteps = (s: ActionStep[]) => s.map((x) => x.action).join('>');

/** Other automations with the same trigger and the same steps (in order): saving this one would run things twice. */
export function findDuplicates(d: Draft, others: Automation[], selfId?: string | null): Automation[] {
  if (!d.actions.length) return [];
  const t = sigTrigger(d.trigger);
  const s = sigSteps(d.actions);
  return others.filter((o) => o.id !== selfId && sigTrigger(o.trigger) === t && sigSteps(o.actions) === s);
}

/** One-tap draft fixes for a conflict (turning the *other* one off is handled by the caller). */
export function conflictFixes(d: Draft, c: Conflict): DraftFix[] {
  const out: DraftFix[] = [];
  const mine = simpleTime(d.trigger);
  const theirs = simpleTime(c.other.trigger);
  if (mine && theirs && d.trigger.type === 'schedule') {
    const later = (theirs.min + 60) % 1440;
    const hh = String(Math.floor(later / 60)).padStart(2, '0');
    const mm = String(later % 60).padStart(2, '0');
    out.push({
      id: `${c.id}:shift`,
      label: `Run at ${hmShort(Math.floor(later / 60), later % 60)}`,
      icon: 'clock',
      reason: `An hour after “${c.other.name}”, so this one wins.`,
      apply: (x) => {
        if (x.trigger.type !== 'schedule') return;
        const days = mine.days;
        x.trigger = { type: 'schedule', time: `${hh}:${mm}`, weekdays: days };
      },
    });
  }
  if (isTemp(d.trigger) || isGameApp(d.trigger)) {
    out.push({
      id: `${c.id}:wait`,
      label: 'Only after 2 min',
      icon: 'history',
      reason: 'Short spikes no longer flip the mode back and forth.',
      apply: (x) => {
        if (x.trigger.type === 'metric') x.trigger = { ...x.trigger, for_s: Math.max(x.trigger.for_s ?? 0, 120) };
        x.cooldown_s = Math.max(x.cooldown_s ?? 0, 900);
      },
    });
  }
  return out;
}

// ---------------------------------------------------------------- optimize

/** Local "Optimize" suggestions: hysteresis / cooldowns for noisy triggers, alerts that always arrive. */
export function optimizeFixes(d: Draft): DraftFix[] {
  const out: DraftFix[] = [];
  const t = d.trigger;
  const cd = d.cooldown_s ?? 0;
  if (t.type === 'metric' && typeof t.value === 'number' && (t.path === PATH.gpuTemp || t.path === PATH.cpuTemp)) {
    if ((t.for_s ?? 0) < 60)
      out.push({
        id: 'opt-hold',
        label: 'Wait 2 min above the limit',
        icon: 'history',
        reason: 'Temperatures spike for a few seconds all the time. Waiting 2 minutes ignores the spikes.',
        apply: (x) => {
          if (x.trigger.type === 'metric') x.trigger = { ...x.trigger, for_s: 120 };
        },
      });
    if (cd < 900)
      out.push({
        id: 'opt-cool',
        label: 'Cooldown 15 min',
        icon: 'clock',
        reason: 'Gives the PC time to cool down before it can fire again.',
        apply: (x) => void (x.cooldown_s = 900),
      });
  }
  if (isLowBattery(t) && cd < 1800) out.push({ id: 'opt-bat', label: 'Cooldown 30 min', icon: 'clock', reason: 'The battery hovers around the limit, so it would fire again and again.', apply: (x) => void (x.cooldown_s = 1800) });
  if (isApp(t) && cd < 300) out.push({ id: 'opt-app', label: 'Cooldown 5 min', icon: 'clock', reason: 'Apps restart and reopen windows, which could fire it twice.', apply: (x) => void (x.cooldown_s = 300) });
  const last = d.actions.length - 1;
  if (last > 0 && d.actions[last].action === 'alert.send' && d.actions.slice(0, last).some((s) => !s.continue_on_error))
    out.push({
      id: 'opt-alert',
      label: 'Always send the alert',
      icon: 'bell',
      reason: 'Earlier steps keep going if they fail, so the alert still arrives.',
      apply: (x) => {
        x.actions = x.actions.map((s, i) => (i < x.actions.length - 1 ? { ...s, continue_on_error: true } : s));
        return last;
      },
    });
  if (!d.notify && d.actions.length && !d.actions.some((s) => s.action === 'alert.send') && t.type !== 'manual')
    out.push({ id: 'opt-notify', label: 'Notify me when it runs', icon: 'bell', reason: 'It runs unattended, so you’ll know when it did something.', apply: (x) => void (x.notify = true) });
  return out;
}

export interface FixDiff {
  what: string;
  before: string;
  after: string;
}

const secs = (s: number) => (s <= 0 ? 'Off' : s % 3600 === 0 ? `${s / 3600} hr` : s % 60 === 0 ? `${s / 60} min` : `${s} s`);

/**
 * What a fix would change, as before → after pairs ("Cooldown  1 min → 15 min"), by applying it to a
 * copy of the draft and comparing the fields fixes touch. Empty when nothing comparable changes.
 */
export function fixDiff(d: Draft, f: DraftFix): FixDiff[] {
  // JSON round-trip, not structuredClone: the draft is usually a Svelte $state proxy
  const next = JSON.parse(JSON.stringify(d)) as Draft;
  f.apply(next);
  const out: FixDiff[] = [];
  const a = d.cooldown_s ?? 0;
  const b = next.cooldown_s ?? 0;
  if (a !== b) out.push({ what: 'Cooldown', before: secs(a), after: secs(b) });
  if (!!d.notify !== !!next.notify) out.push({ what: 'Notify', before: d.notify ? 'On' : 'Off', after: next.notify ? 'On' : 'Off' });
  const fa = d.trigger.type === 'metric' ? (d.trigger.for_s ?? 0) : 0;
  const fb = next.trigger.type === 'metric' ? (next.trigger.for_s ?? 0) : 0;
  if (fa !== fb) out.push({ what: 'Hold for', before: fa ? secs(fa) : 'Instantly', after: secs(fb) });
  const ka = d.actions.filter((s) => s.continue_on_error).length;
  const kb = next.actions.filter((s) => s.continue_on_error).length;
  if (ka !== kb) out.push({ what: 'If a step fails', before: 'Stop', after: 'Keep going' });
  if (d.actions.length !== next.actions.length) out.push({ what: 'Steps', before: String(d.actions.length), after: String(next.actions.length) });
  return out;
}

/** "Armoury Crate service is not responding" → "Armoury Crate service isn't responding" */
export function friendlyError(e: string): string {
  return e
    .replace(/\bis not\b/g, 'isn’t')
    .replace(/\bdoes not\b/g, 'doesn’t')
    .replace(/\bcannot\b/g, 'can’t')
    .replace(/\.$/, '');
}
