// "PC & weather": deterministic suggestions built from the PC's forecast + its live thermals, and the
// real calls that apply them (perf.set_mode, PUT /miner/config, POST /automations). The AI only explains
// *why*; nothing here runs without the user pressing Confirm, and every step returns an undo.
import type { IconName } from '$lib/ui/icons';
import type { AutomationInput, WeatherTopic } from '$lib/types/extras';
import type { MinerConfig, MinerScheduleWindow } from '$lib/types/miner';
import { api } from '$lib/core/api';
import { runAction } from '$lib/core/actions';
import { fromC, hourLabel, localMs, toC, weekday } from '../wx';

export type StepKind = 'perf' | 'miner-thermal' | 'miner-schedule' | 'automation';
export interface PlanStep {
  id: string;
  kind: StepKind;
  icon: IconName;
  title: string;
  detail: string;
}
export interface Plan {
  id: 'afternoon' | 'heatwave';
  /** one-line headline, e.g. "Hot afternoon · 34° at 3 PM" */
  title: string;
  /** the yes/no question the card asks */
  question: string;
  tone: 'warn' | 'bad';
  icon: IconName;
  steps: PlanStep[];
  /** facts handed to the AI so its explanation uses the same numbers */
  facts: Record<string, unknown>;
  /** heatwave: weekday keys + labels */
  days?: { key: string; label: string }[];
  /** automation the plan creates (heatwave) */
  automation?: AutomationInput;
}

export interface PcState {
  perfMode: string | null;
  perfModes: string[];
  miner: boolean;
  gpuReduceC: number | null;
  minerWindows: MinerScheduleWindow[] | null;
}

const HOT_AFTERNOON_C = 30;
const HEATWAVE_C = 35;
export const THROTTLE_C = 70;
const WD = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const listJoin = (a: string[]) => (a.length <= 1 ? (a[0] ?? '') : `${a.slice(0, -1).join(', ')} & ${a[a.length - 1]}`);

export function windowLabel(w: MinerScheduleWindow[] | null): string {
  if (!w?.length) return 'any time';
  const f = (t: string) => {
    const [h, m] = t.split(':').map(Number);
    const d = new Date();
    d.setHours(h, m, 0, 0);
    return d.toLocaleTimeString([], { hour: 'numeric', minute: m ? '2-digit' : undefined }).replace(/\s?([AP])M/i, ' $1M');
  };
  return `${f(w[0].start)}–${f(w[0].end)}`;
}

/** Silent fans + earlier mining throttle for a hot rest-of-today. */
export function afternoonPlan(d: WeatherTopic, pc: PcState, nowMs: number): Plan | null {
  const imperial = d.units.system !== 'metric';
  const today = new Date(nowMs).toDateString();
  const rest = d.hourly.filter((h) => {
    const ms = localMs(h.time);
    if (ms == null) return false;
    const hh = new Date(ms).getHours();
    // the daytime heat only: a warm evening isn't a "hot afternoon"
    return ms + 3600e3 > nowMs && new Date(ms).toDateString() === today && hh >= 10 && hh < 19;
  });
  if (!rest.length) return null;
  // ties go to the later hour: the high is usually held into mid-afternoon, which is what forecasts quote
  const peak = rest.reduce((a, b) => (b.temp >= a.temp ? b : a));
  if (toC(peak.temp, imperial) < HOT_AFTERNOON_C) return null;
  const peakMs = localMs(peak.time)!;
  const steps: PlanStep[] = [];
  if (pc.perfMode && pc.perfMode !== 'silent' && pc.perfModes.includes('silent'))
    steps.push({ id: 'perf', kind: 'perf', icon: 'fan', title: 'Switch fans to Silent', detail: `Now ${cap(pc.perfMode)} · quieter, a little less boost heat` });
  if (pc.miner && (pc.gpuReduceC ?? 99) > THROTTLE_C)
    steps.push({ id: 'thermal', kind: 'miner-thermal', icon: 'pickaxe', title: `Throttle mining above ${THROTTLE_C} °C`, detail: `GPU limit ${pc.gpuReduceC ?? 85} → ${THROTTLE_C} °C · the miner duty-cycles instead of the fans ramping` });
  if (!steps.length) return null;
  const at = hourLabel(peakMs).replace(/([AP]M)$/, ' $1'); // "3 PM" reads better than the strip's "3PM" in a sentence
  const when = peakMs - nowMs < 3600e3 ? 'now' : `at ${at}`;
  return {
    id: 'afternoon',
    title: `Hot afternoon · ${Math.round(peak.temp)}° ${when}`,
    question: steps.length === 2 ? `Switch to Silent fans and cap mining at ${THROTTLE_C} °C?` : steps[0].kind === 'perf' ? 'Switch to the Silent fan profile?' : `Cap mining at ${THROTTLE_C} °C GPU?`,
    tone: 'warn',
    icon: 'thermometer',
    steps,
    facts: { outside_peak: `${Math.round(peak.temp)}${d.units.temp} at ${at}`, perf_mode: pc.perfMode, gpu_reduce_c: pc.gpuReduceC, throttle_to_c: THROTTLE_C },
  };
}

/** Mine only in the cool small hours on heatwave days (+ a weather automation for Silent fans). */
export function heatwavePlan(d: WeatherTopic, pc: PcState): Plan | null {
  const imperial = d.units.system !== 'metric';
  const start = d.daily.findIndex((x, i) => i >= 1 && toC(x.max, imperial) >= HEATWAVE_C);
  if (start < 0) return null;
  let end = start;
  while (end + 1 < d.daily.length && toC(d.daily[end + 1].max, imperial) >= HEATWAVE_C) end++;
  const run = d.daily.slice(start, end + 1);
  const days = run.map((x) => {
    const ms = localMs(x.date)!;
    return { key: WD[new Date(ms).getDay()], label: start === 1 && x === run[0] ? 'tomorrow' : weekday(ms) };
  });
  const top = Math.max(...run.map((x) => x.max));
  const nightLo = Math.min(...run.map((x) => x.min));
  const label = run.length === 1 ? (start === 1 ? 'tomorrow' : weekday(localMs(run[0].date)!, 'long')) : `${weekday(localMs(run[0].date)!)}–${weekday(localMs(run[run.length - 1].date)!)}`;
  const thr = fromC(HEATWAVE_C, imperial);
  const automation: AutomationInput = {
    name: `Silent fans when it’s over ${thr}° outside`,
    description: 'Created from Weather. Watches the forecast for where your PC is.',
    enabled: true,
    trigger: { type: 'metric', path: 'weather.current.temp', op: '>', value: thr, for_s: 900 },
    conditions: [],
    actions: [{ action: 'perf.set_mode', args: { mode: 'silent' } }],
    cooldown_s: 3 * 3600,
    notify: true,
  };
  const steps: PlanStep[] = [];
  if (pc.miner)
    steps.push({ id: 'schedule', kind: 'miner-schedule', icon: 'clock', title: `Mine 1–7 AM only on ${listJoin(days.map((x) => (x.label === 'tomorrow' ? weekday(localMs(run[0].date)!) : x.label)))}`, detail: `Coolest hours, around ${Math.round(nightLo)}°. Other days keep ${windowLabel(pc.minerWindows)}` });
  if (pc.perfModes.includes('silent')) steps.push({ id: 'automation', kind: 'automation', icon: 'automation', title: automation.name, detail: 'New automation · runs whenever the PC’s weather crosses it' });
  if (!steps.length) return null;
  return {
    id: 'heatwave',
    title: `Heat wave ${label} · up to ${Math.round(top)}°`,
    question: pc.miner ? `Schedule mining for 1–7 AM ${run.length === 1 && start === 1 ? 'tomorrow' : 'on those days'}?` : 'Quiet the fans automatically in the heat?',
    tone: 'bad',
    icon: 'sun',
    steps,
    days,
    automation,
    facts: { days: run.map((x) => ({ date: x.date, max: x.max, min: x.min })), units: d.units.temp, current_window: windowLabel(pc.minerWindows), mine_window: '01:00–07:00' },
  };
}

// ---------------------------------------------------------------------------------------- apply
export type Undo = () => Promise<unknown>;

async function editMinerConfig(edit: (c: MinerConfig) => void): Promise<Undo> {
  const before = await api.get<MinerConfig>('/miner/config');
  const next = structuredClone(before);
  edit(next);
  await api.put('/miner/config', next);
  return async () => {
    const cur = await api.get<MinerConfig>('/miner/config');
    await api.put('/miner/config', { ...cur, thermal: before.thermal, rules: before.rules });
  };
}

export async function applyStep(step: PlanStep, plan: Plan, pc: PcState): Promise<Undo> {
  switch (step.kind) {
    case 'perf': {
      const prev = pc.perfMode ?? 'balanced';
      await runAction('perf.set_mode', { mode: 'silent' }, { silent: true });
      return () => runAction('perf.set_mode', { mode: prev }, { silent: true });
    }
    case 'miner-thermal':
      return editMinerConfig((c) => {
        c.thermal.enabled = true;
        c.thermal.gpu_reduce_c = THROTTLE_C;
        if (c.thermal.gpu_stop_c <= THROTTLE_C) c.thermal.gpu_stop_c = THROTTLE_C + 6;
      });
    case 'miner-schedule':
      return editMinerConfig((c) => {
        const hot = (plan.days ?? []).map((x) => x.key);
        const rest = WD.filter((x) => !hot.includes(x));
        const keep: MinerScheduleWindow[] = (c.rules.enabled && c.rules.windows.length ? c.rules.windows : [{ days: [], start: '00:00', end: '23:59' }])
          .map((w) => ({ ...w, days: (w.days.length ? w.days : WD).filter((x) => !hot.includes(x)) }))
          .filter((w) => w.days.length);
        c.rules.enabled = true;
        c.rules.windows = [...keep, { days: hot.length ? hot : rest, start: '01:00', end: '07:00' }];
      });
    case 'automation': {
      const a = await api.post<{ id: string }>('/automations', plan.automation);
      return () => api.del(`/automations/${encodeURIComponent(a.id)}`);
    }
  }
}
