// Mock for Performance: fan curves, perf mode, GPU mode, AI fan-curve designer.
import type { CurvePoint, FanCurve, FanId, PerfMode, PerfState } from '$lib/types/system';
import { EXT, publish, sleep, sseText, type Body, type MockAction, type MockRaw, type MockRoute, type MockSocketFactory } from '$lib/mock/ext';
import * as sim from '$lib/mock/sim';
import { S } from '$lib/mock/sim';

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const later = (fn: () => void, ms = 60) => setTimeout(fn, ms);

// ============================================================================ perf / fan curves

type Pair = [number, number];
const P = (pairs: Pair[]): CurvePoint[] => pairs.map(([temp, pct]) => ({ temp, pct }));
const DEFAULTS: Record<PerfMode, Record<FanId, CurvePoint[]>> = {
  silent: {
    cpu: P([[30, 0], [45, 0], [55, 8], [63, 16], [70, 26], [78, 38], [86, 52], [95, 72]]),
    gpu: P([[30, 0], [45, 0], [55, 10], [62, 18], [70, 28], [77, 40], [85, 55], [94, 75]]),
  },
  balanced: {
    cpu: P([[30, 0], [45, 10], [55, 22], [62, 33], [70, 45], [78, 58], [86, 72], [95, 90]]),
    gpu: P([[30, 0], [44, 12], [54, 24], [61, 35], [68, 47], [76, 60], [84, 75], [93, 92]]),
  },
  turbo: {
    cpu: P([[30, 12], [42, 24], [52, 36], [60, 48], [68, 61], [76, 74], [84, 88], [92, 100]]),
    gpu: P([[30, 15], [42, 26], [51, 38], [59, 50], [67, 63], [75, 77], [83, 90], [91, 100]]),
  },
};
const custom: Partial<Record<PerfMode, Partial<Record<FanId, CurvePoint[]>>>> = {
  // a tuned quiet-but-safe CPU curve for Balanced so the editor opens on a "custom" state
  balanced: { cpu: P([[35, 0], [48, 8], [56, 18], [63, 28], [70, 40], [78, 54], [86, 70], [95, 92]]) },
};

const fanCurve = (mode: PerfMode, fan: FanId): FanCurve => {
  const c = custom[mode]?.[fan];
  return { points: c ?? DEFAULTS[mode][fan], custom: !!c, default: DEFAULTS[mode][fan] };
};
const customModes = () => (Object.keys(custom) as PerfMode[]).filter((m) => custom[m]?.cpu || custom[m]?.gpu);
const LIMITS = { points: 8, min_temp: 20, max_temp: 100, min_last_pct: 50, hot_temp: 80, hot_min_pct: 40 };

function perf(): PerfState {
  return {
    ...sim.perf(),
    curves: { mode: S.perfMode, cpu: fanCurve(S.perfMode, 'cpu'), gpu: fanCurve(S.perfMode, 'gpu') },
    custom_curve_modes: customModes(),
  };
}

function parsePoints(raw: unknown): CurvePoint[] {
  if (!Array.isArray(raw) || raw.length !== 8) throw new Error('A fan curve needs exactly 8 points');
  const pts = raw.map((p) => (Array.isArray(p) ? { temp: Number(p[0]), pct: Number(p[1]) } : { temp: Number((p as CurvePoint).temp), pct: Number((p as CurvePoint).pct) }));
  pts.forEach((p, i) => {
    if (i && p.temp <= pts[i - 1].temp) throw new Error('Temperatures must increase');
    if (i && p.pct < pts[i - 1].pct) throw new Error('Fan speed can’t drop as it gets hotter');
    if (p.temp >= 80 && p.pct < 40) throw new Error('Fans must be at least 40% from 80°C');
  });
  if (pts[7].pct < 50) throw new Error('The last point must be at least 50%');
  return pts;
}

function setCurves(b: Body) {
  const mode = (b.mode as PerfMode) ?? S.perfMode;
  const slot = (custom[mode] ??= {});
  if (b.fan) slot[b.fan as FanId] = parsePoints(b.points);
  if (b.cpu) slot.cpu = parsePoints(b.cpu);
  if (b.gpu) slot.gpu = parsePoints(b.gpu);
  later(() => publish('perf'));
  return { ...perf(), applied: mode === S.perfMode };
}
function resetCurves(b: Body) {
  const mode = (b.mode as PerfMode) ?? S.perfMode;
  const fan = (b.fan as string) ?? 'all';
  if (fan === 'all') delete custom[mode];
  else if (custom[mode]) delete custom[mode]![fan as FanId];
  later(() => publish('perf'));
  return perf();
}

function aiCurve(goal: string) {
  const g = goal.toLowerCase();
  const quiet = /quiet|silent|night|sleep|library|meeting|call/.test(g);
  const cool = /cool|cold|max|game|gaming|render|turbo|aggressive|hot/.test(g);
  const cpu: Pair[] = quiet
    ? [[30, 0], [50, 0], [60, 10], [68, 20], [75, 32], [80, 42], [88, 60], [95, 82]]
    : cool
      ? [[30, 15], [40, 25], [50, 38], [58, 50], [65, 62], [72, 75], [80, 90], [88, 100]]
      : [[30, 0], [46, 8], [56, 20], [64, 32], [71, 44], [78, 56], [86, 72], [95, 92]];
  const gpu: Pair[] = cpu.map(([t, p], i) => [Math.min(100, t - (i > 3 ? 1 : 0)), Math.min(100, p + (i > 4 ? 3 : 0))]);
  const explanation = quiet
    ? 'Fans stay **off until 50°C** and below 20% through light work, so browsing and calls are near-silent. They still ramp hard past 80°C — at least 42% — so a sudden load can’t cook the chip.'
    : cool
      ? 'An aggressive curve: fans **start at 15%** and reach full speed by 88°C. Expect a louder machine, but sustained loads should hold **5–8°C cooler** than Balanced, which keeps boost clocks up.'
      : 'A gentle, balanced curve: off at idle, a smooth climb through the 60s, and **full protection above 80°C**. It should be quieter than the BIOS default in everyday use without running hotter under load.';
  return { curves: { cpu, gpu }, explanation, proposal: null, model: 'gemini-3-flash', latency_ms: 2140 };
}

export const topics = { perf };
export const routes: MockRoute[] = [
  ['GET', /^\/perf$/, () => perf()],
  ['POST', /^\/perf\/mode$/, (b) => ((S.perfMode = b.mode as PerfMode), later(() => publish('perf')), perf())],
  ['GET', /^\/perf\/curves$/, (_b, _m, q) => {
    const mode = (q.get('mode') as PerfMode) || S.perfMode;
    return { mode, cpu: fanCurve(mode, 'cpu'), gpu: fanCurve(mode, 'gpu'), limits: LIMITS };
  }],
  ['POST', /^\/perf\/curves$/, (b) => setCurves(b)],
  ['POST', /^\/perf\/curves\/reset$/, (b) => resetCurves(b)],
  ['POST', /^\/ai\/fan-curve$/, async (b) => (await sleep(1600), aiCurve(String(b.goal ?? '')))],
];
export const raw: MockRaw[] = [
  [
    'POST',
    /^\/perf\/gpu-mode$/,
    async (b) => {
      await sleep(900);
      const mode = String(b.mode);
      if (mode === 'ultimate') return json({ error: 'Ultimate (MUX) mode needs a reboot; change it in Armoury Crate / G-Helper', code: 'bad_request' }, 400);
      if (mode === 'eco' && S.gpuMode !== 'eco' && !b.force && S.minerOn)
        return json({ error: 'apps are using the dGPU (bzminer.exe, Discord.exe); close them or pass force=true (they may crash)', code: 'conflict' }, 409);
      S.gpuMode = mode as typeof S.gpuMode;
      later(() => publish('perf'));
      return json(perf());
    },
  ],
];
export const actions: MockAction[] = [
  { id: 'perf.set_fan_curve', title: 'Set fan curve', args: { fan: 'cpu|gpu?', points: '[[temp,pct]]×8?', cpu: '[[temp,pct]]×8?', gpu: '[[temp,pct]]×8?', mode: 'string?' }, dangerous: true, run: (a) => setCurves(a) },
  { id: 'perf.reset_fan_curve', title: 'Reset fan curve', args: { fan: 'cpu|gpu|all?', mode: 'string?' }, dangerous: false, run: (a) => resetCurves(a) },
];
