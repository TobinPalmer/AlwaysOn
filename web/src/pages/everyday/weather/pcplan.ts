// "PC & weather": deterministic suggestions built from the PC's forecast + its live thermals, and the
// real calls that apply them (perf.set_mode, PUT /miner/config, POST /automations). The AI only explains
// *why*; nothing here runs without the user pressing Confirm, and every step returns an undo.
import type { IconName } from '$lib/ui/icons';
import type { AutomationInput, WeatherTopic } from '$lib/types/extras';
import type { MinerConfig, MinerScheduleWindow } from '$lib/types/miner';
import { api } from '$lib/core/api';
import { runAction } from '$lib/core/actions';
import { clockLabel, dayKey, fromC, hourLabel, toC, wallDay, wallHour, wallMs, weekday } from '../wx';

export type StepKind = 'perf' | 'miner-thermal' | 'miner-schedule' | 'automation';
export interface PlanStep {
  id: string;
  kind: StepKind;
  icon: IconName;
  title: string;
  detail: string;
}
/** One concrete "what you get / what it costs" number shown above the steps (and handed to the AI). */
export interface EffectItem {
  id: 'gpu' | 'usd' | 'fans';
  /** "GPU peak" */
  label: string;
  /** "78 → 63 °C" */
  value: string;
  /** "−15 °C" / "on Fri & Sat" */
  sub: string;
  tone: 'good' | 'cost' | 'neutral';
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
  /** facts handed to the AI so its explanation uses the same numbers (days, hours, temps, effect) */
  facts: Record<string, unknown>;
  /** expected effect, estimated from the forecast + live miner numbers (empty when the miner is unknown) */
  effect: EffectItem[];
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
  /** live GPU temperature (°C) while mining, for the expected-effect estimate */
  gpuC?: number | null;
  /** miner's net earnings estimate (USD/day, after electricity) */
  netDailyUsd?: number | null;
}

const HOT_AFTERNOON_C = 30;
const HEATWAVE_C = 35;
export const THROTTLE_C = 70;
const WD = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const listJoin = (a: string[]) => (a.length <= 1 ? (a[0] ?? '') : `${a.slice(0, -1).join(', ')} & ${a[a.length - 1]}`);
/** An en-dash range that never breaks across lines (word joiners around the dash). */
export const range = (a: string, b: string) => `${a}\u2060–\u2060${b}`;
/** "1–7 AM", unbreakable */
export const MINE_RANGE = range('1', '7\u00a0AM');
const MINE_HOURS = 6;
const usd = (v: number) => `$${v.toFixed(2)}`;
const signedC = (v: number) => `${v > 0 ? '+' : '−'}${Math.abs(Math.round(v))}\u00a0°C`;
const cRange = (a: number, b: number) => `${Math.round(a)}\u2009→\u2009${Math.round(b)}\u00a0°C`;

export function windowLabel(w: MinerScheduleWindow[] | null): string {
  if (!w?.length) return 'any time';
  return range(clockLabel(w[0].start), clockLabel(w[0].end));
}
/** Hours per day the current schedule allows mining (24 when unscheduled). */
function windowHours(w: MinerScheduleWindow[] | null): number {
  if (!w?.length) return 24;
  const m = (hm: string) => {
    const [h, mm] = hm.split(':').map(Number);
    return h * 60 + (mm || 0);
  };
  const span = (m(w[0].end) - m(w[0].start) + 1440) % 1440;
  return span ? span / 60 : 24;
}
/** GPU tracks the air it breathes roughly 1:1 at a fixed load: project today's GPU temp to another outside temp. */
const gpuAt = (pc: PcState, outsideNowC: number, outsideC: number) => (pc.gpuC ?? 0) + (outsideC - outsideNowC);

/** Silent fans + earlier mining throttle for a hot rest-of-today. */
export function afternoonPlan(d: WeatherTopic, pc: PcState, nowMs: number): Plan | null {
  const imperial = d.units.system !== 'metric';
  const today = dayKey(nowMs);
  const rest = d.hourly.filter((h) => {
    const ms = wallMs(h.time);
    if (ms == null) return false;
    const hh = wallHour(ms);
    // the daytime heat only: a warm evening isn't a "hot afternoon"
    return ms + 3600e3 > nowMs && dayKey(ms) === today && hh >= 10 && hh < 19;
  });
  if (!rest.length) return null;
  // ties go to the later hour: the high is usually held into mid-afternoon, which is what forecasts quote
  const peak = rest.reduce((a, b) => (b.temp >= a.temp ? b : a));
  if (toC(peak.temp, imperial) < HOT_AFTERNOON_C) return null;
  const peakMs = wallMs(peak.time)!;
  const steps: PlanStep[] = [];
  if (pc.perfMode && pc.perfMode !== 'silent' && pc.perfModes.includes('silent'))
    steps.push({ id: 'perf', kind: 'perf', icon: 'fan', title: 'Switch fans to Silent', detail: `Now ${cap(pc.perfMode)} · quieter, a little less boost heat` });
  if (pc.miner && (pc.gpuReduceC ?? 99) > THROTTLE_C)
    steps.push({ id: 'thermal', kind: 'miner-thermal', icon: 'pickaxe', title: `Throttle mining above ${THROTTLE_C} °C`, detail: `GPU limit ${pc.gpuReduceC ?? 85} → ${THROTTLE_C} °C · the miner duty-cycles instead of the fans ramping` });
  if (!steps.length) return null;
  const at = hourLabel(peakMs).replace(/([AP]M)$/, '\u00a0$1'); // "3 PM" reads better than the strip's "3PM" in a sentence
  const when = peakMs - nowMs < 3600e3 ? 'now' : `at ${at}`;

  // expected effect: the GPU follows the outside air, the throttle caps it at THROTTLE_C by duty-cycling
  const effect: EffectItem[] = [];
  const outsideNowC = toC(d.current.temp, imperial);
  const peakC = toC(peak.temp, imperial);
  const throttling = steps.some((s) => s.kind === 'miner-thermal');
  let usdLoss: number | null = null;
  let gpuPeak: number | null = null;
  if (pc.miner && pc.gpuC != null) {
    gpuPeak = Math.min(pc.gpuReduceC ?? 85, gpuAt(pc, outsideNowC, Math.max(outsideNowC, peakC)));
    if (throttling && gpuPeak > THROTTLE_C) {
      effect.push({ id: 'gpu', label: 'GPU peak', value: cRange(gpuPeak, THROTTLE_C), sub: signedC(THROTTLE_C - gpuPeak), tone: 'good' });
      // hours the throttle would be duty-cycling (~35% less hashrate while it does)
      const hot = rest.filter((h) => gpuAt(pc, outsideNowC, toC(h.temp, imperial)) > THROTTLE_C).length;
      if (pc.netDailyUsd != null && hot) {
        usdLoss = (pc.netDailyUsd / 24) * hot * 0.35;
        effect.push({ id: 'usd', label: 'Mining', value: `−${usd(usdLoss)}`, sub: `today · ${hot}\u00a0h capped`, tone: 'cost' });
      }
    }
  }
  if (steps.some((s) => s.kind === 'perf')) effect.push({ id: 'fans', label: 'Fans', value: 'Silent mode', sub: 'until you switch back', tone: 'neutral' });
  return {
    id: 'afternoon',
    title: `Hot afternoon · ${Math.round(peak.temp)}° ${when}`,
    question: steps.length === 2 ? `Switch to Silent fans and cap mining at ${THROTTLE_C} °C?` : steps[0].kind === 'perf' ? 'Switch to the Silent fan profile?' : `Cap mining at ${THROTTLE_C} °C GPU?`,
    tone: 'warn',
    icon: 'thermometer',
    steps,
    effect,
    facts: {
      kind: 'afternoon',
      units: d.units.temp,
      outside_now: `${Math.round(d.current.temp)}${d.units.temp}`,
      outside_peak: `${Math.round(peak.temp)}${d.units.temp} at ${at}`,
      peak_hour: at,
      hot_hours: rest.filter((h) => toC(h.temp, imperial) >= HOT_AFTERNOON_C).map((h) => hourLabel(wallMs(h.time)!)),
      perf_mode: pc.perfMode,
      gpu_now_c: pc.gpuC ?? null,
      gpu_reduce_c: pc.gpuReduceC,
      throttle_to_c: THROTTLE_C,
      steps: steps.map((s) => s.id),
      expected: { gpu_peak_c: gpuPeak != null ? Math.round(gpuPeak) : null, gpu_after_c: throttling && gpuPeak != null && gpuPeak > THROTTLE_C ? THROTTLE_C : null, usd_lost_today: usdLoss != null ? Math.round(usdLoss * 100) / 100 : null },
    },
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
    const ms = wallMs(x.date)!;
    return { key: WD[wallDay(ms)], label: start === 1 && x === run[0] ? 'tomorrow' : weekday(ms) };
  });
  const top = Math.max(...run.map((x) => x.max));
  const nightLo = Math.min(...run.map((x) => x.min));
  const label = run.length === 1 ? (start === 1 ? 'tomorrow' : weekday(wallMs(run[0].date)!, 'long')) : range(weekday(wallMs(run[0].date)!), weekday(wallMs(run[run.length - 1].date)!));
  const shortDays = listJoin(run.map((x) => weekday(wallMs(x.date)!)));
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
    steps.push({
      id: 'schedule',
      kind: 'miner-schedule',
      icon: 'clock',
      title: `Mine ${MINE_RANGE} only on ${shortDays}`,
      detail: `Coolest hours, around ${Math.round(nightLo)}°. ${pc.minerWindows?.length ? `Other days keep ${windowLabel(pc.minerWindows)}` : 'Other days still mine any time'}`,
    });
  if (pc.perfModes.includes('silent')) steps.push({ id: 'automation', kind: 'automation', icon: 'automation', title: 'Silent fans in the heat', detail: `New automation · runs whenever it’s over ${thr}° outside` });
  if (!steps.length) return null;

  // expected effect: afternoon vs small-hours air on those days, and the mining hours given up
  const effect: EffectItem[] = [];
  const outsideNowC = toC(d.current.temp, imperial);
  const lostH = Math.max(0, windowHours(pc.minerWindows) - MINE_HOURS);
  let gpuDay: number | null = null;
  let gpuNight: number | null = null;
  let usdPerDay: number | null = null;
  if (pc.miner && pc.gpuC != null) {
    gpuDay = Math.min(pc.gpuReduceC ?? 85, gpuAt(pc, outsideNowC, toC(top, imperial)));
    gpuNight = gpuAt(pc, outsideNowC, toC(nightLo, imperial));
    if (gpuDay > gpuNight) effect.push({ id: 'gpu', label: 'GPU peak', value: cRange(gpuDay, gpuNight), sub: signedC(gpuNight - gpuDay), tone: 'good' });
    if (pc.netDailyUsd != null && lostH > 0) {
      usdPerDay = (pc.netDailyUsd * lostH) / 24;
      effect.push({ id: 'usd', label: 'Mining', value: `−${usd(usdPerDay)}/day`, sub: `on ${shortDays}`, tone: 'cost' });
    }
  }
  if (pc.perfModes.includes('silent')) effect.push({ id: 'fans', label: 'Fans', value: 'Silent mode', sub: `above ${thr}° outside`, tone: 'neutral' });
  return {
    id: 'heatwave',
    title: `Heat wave ${label} · up to ${Math.round(top)}°`,
    question: pc.miner ? `Mine only ${MINE_RANGE} ${run.length === 1 && start === 1 ? 'tomorrow' : `on ${shortDays}`}?` : 'Quiet the fans automatically in the heat?',
    tone: 'bad',
    icon: 'sun',
    steps,
    days,
    automation,
    effect,
    facts: {
      kind: 'heatwave',
      // the exact days the sheet names: the AI must use these, not its own reading of the forecast
      days: run.map((x) => ({ date: x.date, day: weekday(wallMs(x.date)!, 'long'), max: Math.round(x.max), min: Math.round(x.min) })),
      days_label: label.replace(/\u2060/g, ''),
      units: d.units.temp,
      outside_now: `${Math.round(d.current.temp)}${d.units.temp}`,
      after: d.daily[end + 1] ? { day: weekday(wallMs(d.daily[end + 1].date)!, 'long'), max: Math.round(d.daily[end + 1].max), cond: d.daily[end + 1].condition } : null,
      current_window: windowLabel(pc.minerWindows).replace(/\u2060/g, ''),
      mine_window: '01:00–07:00',
      mining_hours_before: windowHours(pc.minerWindows),
      mining_hours_after: MINE_HOURS,
      gpu_now_c: pc.gpuC ?? null,
      steps: steps.map((s) => s.id),
      expected: {
        gpu_afternoon_c: gpuDay != null ? Math.round(gpuDay) : null,
        gpu_night_c: gpuNight != null ? Math.round(gpuNight) : null,
        usd_lost_per_day: usdPerDay != null ? Math.round(usdPerDay * 100) / 100 : null,
      },
    },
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
