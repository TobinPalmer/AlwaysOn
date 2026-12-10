// Mock for Performance: perf mode, fan curves (+ BIOS pct→RPM tables), GPU mode (Eco conflict with
// structured apps + close-and-switch, Ultimate pending-on-restart), CPU boost & power limits
// (G-Helper parity), live package power/clocks, and the streamed AI fan-curve designer.
//
// Backend gaps mocked here (see the Performance report): `rpm` in GET /perf/curves, `close[]` +
// structured 409 `apps[]` + `on_restart` / `gpu_mode_pending` on /perf/gpu-mode, GET
// /perf/dgpu-apps (who holds the dGPU, for the Eco preflight), GET/POST
// /perf/limits, POST /perf/cpu-boost, topic `perf.sensors`, and SSE on /ai/fan-curve.
// Round 2: `icon_url` on dGPU apps, deferred Eco (`when_free` / `cancel_deferred` →
// `gpu_mode_deferred(_waiting)`), undervolt/clock `tuning[]` + `presets[]` + `guard` on
// /perf/limits and POST /perf/guard, /perf/profiles CRUD (+ topic `perf.profiles`), and
// GET /perf/sessions (typical activities with their temperatures, for noise-in-context).
import type { CurvePoint, FanCurve, FanId, GpuMode, PerfMode, PerfState } from '$lib/types/system';
import { publish, rememberProposals, sleep, sse, type Body, type MockAction, type MockRaw, type MockRoute } from '$lib/mock/ext';
import * as sim from '$lib/mock/sim';
import { S } from '$lib/mock/sim';
import { appIcon } from '../apps/mockart';

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const later = (fn: () => void, ms = 60) => setTimeout(fn, ms);
const r1 = (n: number) => Math.round(n * 10) / 10;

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
/** BIOS fan table: duty % → RPM (ROG Zephyrus G16 blowers). */
const RPM: Record<FanId, Pair[]> = {
  cpu: [[0, 0], [8, 1600], [15, 2000], [25, 2500], [35, 2950], [50, 3700], [65, 4500], [80, 5300], [100, 6400]],
  gpu: [[0, 0], [8, 1700], [15, 2100], [25, 2650], [35, 3100], [50, 3900], [65, 4750], [80, 5600], [100, 6800]],
};

const fanCurve = (mode: PerfMode, fan: FanId): FanCurve => {
  const c = custom[mode]?.[fan];
  return { points: c ?? DEFAULTS[mode][fan], custom: !!c, default: DEFAULTS[mode][fan] };
};
const customModes = () => (Object.keys(custom) as PerfMode[]).filter((m) => custom[m]?.cpu || custom[m]?.gpu);
const LIMITS = { points: 8, min_temp: 20, max_temp: 100, min_last_pct: 50, hot_temp: 80, hot_min_pct: 40 };

function at(pts: CurvePoint[], t: number) {
  if (t <= pts[0].temp) return pts[0].pct;
  for (let i = 1; i < pts.length; i++) if (t <= pts[i].temp) return pts[i - 1].pct + ((pts[i].pct - pts[i - 1].pct) * (t - pts[i - 1].temp)) / (pts[i].temp - pts[i - 1].temp);
  return pts[pts.length - 1].pct;
}

// ------------------------------------------------------------------ GPU mode state
let pending: GpuMode | null = null;
interface DgpuApp {
  name: string;
  pid: number;
  label: string;
  kind: 'miner' | 'game' | 'app';
  hint: string;
  icon_url?: string;
}
const APPS: DgpuApp[] = [
  { name: 'Discord.exe', pid: 3301, label: 'Discord', kind: 'app', hint: 'You’ll drop out of voice', icon_url: appIcon('Discord') },
  { name: 'chrome.exe', pid: 7724, label: 'Google Chrome', kind: 'app', hint: 'Tabs reopen when you relaunch it', icon_url: appIcon('Google Chrome') },
];
const closed = new Set<string>();
const dgpuUsers = (): DgpuApp[] => [
  ...(S.minerOn ? [{ name: 'bzminer.exe', pid: 4120, label: 'AlwaysOn Miner', kind: 'miner' as const, hint: 'Mining pauses until you start it again' }] : []),
  ...APPS.filter((a) => !closed.has(a.name.toLowerCase())),
];
function closeApp(name: string) {
  const n = name.toLowerCase();
  if (n === 'bzminer.exe') {
    sim.setMiner(false);
    later(() => publish('miner'));
  } else closed.add(n);
}

// deferred Eco: the agent watches the processes and switches when the last one exits
let deferred: { mode: GpuMode; timer: ReturnType<typeof setTimeout> | null } | null = null;
function startDeferred(mode: GpuMode) {
  if (deferred?.timer) clearTimeout(deferred.timer);
  deferred = { mode, timer: null };
  // the mock "user" closes one app every ~12 s; switch once nothing holds the dGPU
  const step = () => {
    if (!deferred) return;
    const left = dgpuUsers();
    if (!left.length) {
      S.gpuMode = deferred.mode;
      deferred = null;
      later(() => publish('perf'));
      return;
    }
    closeApp(left[left.length - 1].name);
    publish('perf');
    deferred.timer = setTimeout(step, 12_000);
  };
  deferred.timer = setTimeout(step, 12_000);
}
function cancelDeferred() {
  if (deferred?.timer) clearTimeout(deferred.timer);
  deferred = null;
}

function perf(): PerfState & { gpu_mode_pending: GpuMode | null; gpu_mode_deferred: GpuMode | null; gpu_mode_deferred_waiting: string[] } {
  syncProfiles();
  return {
    ...sim.perf(),
    curves: { mode: S.perfMode, cpu: fanCurve(S.perfMode, 'cpu'), gpu: fanCurve(S.perfMode, 'gpu') },
    custom_curve_modes: customModes(),
    gpu_mode_pending: pending,
    gpu_mode_deferred: deferred?.mode ?? null,
    gpu_mode_deferred_waiting: deferred ? dgpuUsers().map((u) => u.label) : [],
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

// ------------------------------------------------------------------ live package power & clocks
/** Temperatures respond to the fan curve: a quieter-than-BIOS curve settles warmer (and vice versa). */
function thermalResponse() {
  const off = (fan: FanId, t: number) => {
    const c = custom[S.perfMode]?.[fan];
    return c ? (at(DEFAULTS[S.perfMode][fan], t) - at(c, t)) * 0.32 : 0;
  };
  S.cpuTemp = Math.min(97, S.cpuTemp + 0.25 * off('cpu', S.cpuTemp));
  S.gpuTemp = Math.min(93, S.gpuTemp + 0.15 * off('gpu', S.gpuTemp));
}
let lastSensor = 0;
function sensors() {
  if (Date.now() - lastSensor > 1500) {
    lastSensor = Date.now();
    thermalResponse();
  }
  const boost = boostOf(S.perfMode);
  const lim = limitsOf(S.perfMode);
  const load = S.cpu / 100;
  const cpuW = Math.min(lim.sppt, 9 + load * 1.15 * lim.spl + Math.random() * 2.2);
  const cpuMhz = boost === 'disabled' ? 2000 + load * 400 : 2600 + load * (boost === 'aggressive' ? 2500 : 1700) + Math.random() * 120;
  const gpuW = S.gpuMode === 'eco' ? 0 : S.minerOn ? 68 + Math.random() * 6 + (S.perfMode === 'turbo' ? 9 : 0) : 9 + Math.random() * 2;
  const gpuMhz = S.gpuMode === 'eco' ? 0 : S.minerOn ? 1785 + Math.round(Math.random() * 40) : 420;
  return {
    ts: Date.now(),
    cpu_w: r1(cpuW),
    cpu_mhz: Math.round(cpuMhz),
    gpu_w: r1(gpuW),
    gpu_mhz: gpuMhz,
    gpu_hotspot_c: S.gpuMode === 'eco' ? null : Math.round(S.gpuTemp + 11),
  };
}

// ------------------------------------------------------------------ CPU boost & power limits
type Boost = 'disabled' | 'efficient' | 'aggressive';
interface Limits {
  spl: number;
  sppt: number;
  fppt: number;
  gpu_boost: number;
}
const LIMIT_DEFAULTS: Record<PerfMode, Limits & { boost: Boost }> = {
  silent: { spl: 30, sppt: 35, fppt: 45, gpu_boost: 5, boost: 'efficient' },
  balanced: { spl: 45, sppt: 54, fppt: 65, gpu_boost: 15, boost: 'aggressive' },
  turbo: { spl: 65, sppt: 75, fppt: 80, gpu_boost: 25, boost: 'aggressive' },
};
const limitOverride: Partial<Record<PerfMode, Partial<Limits>>> = { balanced: { spl: 50 } };
const boostOverride: Partial<Record<PerfMode, Boost>> = {};
const limitsOf = (m: PerfMode): Limits => ({ ...LIMIT_DEFAULTS[m], ...limitOverride[m] });
const boostOf = (m: PerfMode): Boost => boostOverride[m] ?? LIMIT_DEFAULTS[m].boost;
const RANGE: Record<keyof Limits, { min: number; max: number; label: string; short: string; hint: string }> = {
  spl: { min: 15, max: 80, label: 'Sustained', short: 'SPL', hint: 'What the CPU can draw indefinitely' },
  sppt: { min: 15, max: 90, label: 'Slow Boost', short: 'sPPT', hint: 'Allowed for a few minutes' },
  fppt: { min: 15, max: 100, label: 'Fast Boost', short: 'fPPT', hint: 'Short bursts, a few seconds' },
  gpu_boost: { min: 5, max: 25, label: 'GPU Dynamic Boost', short: 'GPU', hint: 'Extra watts shifted from the CPU to the GPU' },
};
// undervolt / clock offsets (per mode), presets and the stability guard
type Knob = 'cpu_uv' | 'gpu_core' | 'gpu_mem';
const KNOBS: Record<Knob, { label: string; hint: string; min: number; max: number; step: number; unit: string; risky: number }> = {
  cpu_uv: { label: 'CPU Undervolt', hint: 'Less heat at the same speed; too far can crash', min: -100, max: 0, step: 5, unit: 'mV', risky: -50 },
  gpu_core: { label: 'GPU Core Clock', hint: 'Offset on top of boost clocks', min: 0, max: 250, step: 25, unit: 'MHz', risky: 150 },
  gpu_mem: { label: 'GPU Memory Clock', hint: 'Helps mining and high resolutions', min: 0, max: 1000, step: 50, unit: 'MHz', risky: 600 },
};
const tune: Partial<Record<PerfMode, Partial<Record<Knob, number>>>> = { balanced: { cpu_uv: -30 } };
const guard = { enabled: true, last_revert: { ts: Date.now() - 26 * 3600e3, reason: 'WHEA error after +200 MHz GPU core' } as { ts: number; reason: string } | null };
function presetsFor(mode: PerfMode) {
  const d = LIMIT_DEFAULTS[mode];
  const clamp = (k: keyof Limits, v: number) => Math.max(RANGE[k].min, Math.min(RANGE[k].max, Math.round(v)));
  return [
    { id: 'quiet', label: 'Quiet', hint: 'Cooler and quieter, a little slower', limits: { spl: clamp('spl', d.spl * 0.75), sppt: clamp('sppt', d.sppt * 0.75), fppt: clamp('fppt', d.fppt * 0.75), gpu_boost: 5 }, tuning: { cpu_uv: -30, gpu_core: 0, gpu_mem: 0 } },
    { id: 'stock', label: 'Stock', hint: 'ASUS defaults for this mode', limits: { spl: d.spl, sppt: d.sppt, fppt: d.fppt, gpu_boost: d.gpu_boost }, tuning: { cpu_uv: 0, gpu_core: 0, gpu_mem: 0 } },
    { id: 'max', label: 'Max', hint: 'Every watt; louder and hotter', limits: { spl: 80, sppt: 90, fppt: 100, gpu_boost: 25 }, tuning: { cpu_uv: -40, gpu_core: 150, gpu_mem: 600 } },
  ];
}
function limits(mode: PerfMode = S.perfMode) {
  const cur = limitsOf(mode);
  const def = LIMIT_DEFAULTS[mode];
  return {
    mode,
    cpu_boost: boostOf(mode),
    cpu_boost_default: def.boost,
    cpu_boost_modes: ['disabled', 'efficient', 'aggressive'] as Boost[],
    limits: (Object.keys(RANGE) as (keyof Limits)[]).map((id) => ({ id, ...RANGE[id], value: cur[id], default: def[id], step: 1, unit: 'W' })),
    tuning: (Object.keys(KNOBS) as Knob[]).map((id) => ({ id, ...KNOBS[id], value: tune[mode]?.[id] ?? 0, default: 0 })),
    presets: presetsFor(mode),
    guard: { ...guard },
  };
}
function setLimits(b: Body) {
  const mode = (b.mode as PerfMode) ?? S.perfMode;
  const t = (tune[mode] ??= {});
  for (const k of Object.keys(KNOBS) as Knob[]) {
    if (b[k] == null) continue;
    const v = Math.round(Number(b[k]));
    if (!Number.isFinite(v) || v < KNOBS[k].min || v > KNOBS[k].max) throw new Error(`${KNOBS[k].label} must be ${KNOBS[k].min}…${KNOBS[k].max} ${KNOBS[k].unit}`);
    t[k] = v;
  }
  const o = (limitOverride[mode] ??= {});
  for (const k of Object.keys(RANGE) as (keyof Limits)[]) {
    if (b[k] == null) continue;
    const v = Math.round(Number(b[k]));
    if (!Number.isFinite(v) || v < RANGE[k].min || v > RANGE[k].max) throw new Error(`${RANGE[k].short} must be ${RANGE[k].min}–${RANGE[k].max} W`);
    o[k] = v;
  }
  const l = limitsOf(mode);
  if (l.spl > l.sppt || l.sppt > l.fppt) throw new Error('Limits must rise: SPL ≤ sPPT ≤ fPPT');
  return limits(mode);
}

// ------------------------------------------------------------------ AI fan-curve designer
function aiCurve(goal: string) {
  const g = goal.toLowerCase();
  const quiet = /quiet|silent|night|sleep|library|meeting|call|mining|miner/.test(g) && !/cool while|gaming/.test(g);
  const cool = !quiet && /cool|cold|max|game|gaming|render|turbo|aggressive|hot/.test(g);
  const cpu: Pair[] = quiet
    ? [[30, 0], [50, 0], [60, 12], [68, 22], [75, 34], [80, 45], [88, 64], [95, 84]]
    : cool
      ? [[30, 15], [40, 25], [50, 38], [58, 50], [65, 62], [72, 75], [80, 90], [88, 100]]
      : [[30, 0], [46, 8], [56, 20], [64, 32], [71, 44], [78, 56], [86, 72], [95, 92]];
  const gpu: Pair[] = cpu.map(([t, p], i) => [Math.min(100, t - (i > 3 ? 1 : 0)), Math.min(100, p + (i > 4 ? 3 : 0))]);
  const gT = Math.round(S.gpuTemp);
  const cT = Math.round(S.cpuTemp + 13);
  const intro = `I looked at the last 24 hours: the GPU held around **${gT}°** while mining, and the CPU peaked near **${cT}°** during bursts of work. `;
  const [a, b] = quiet
    ? [
        `${intro}Most of the day is light load, so the biggest win is keeping both fans **under 35% until 60°** — below that you won’t hear them over a quiet room.\n\n`,
        `Past 75° the curve climbs quickly and reaches **45% at 80°**, so a long mining session or a game can’t heat-soak the chassis. The top point stays at **84%**, comfortably above the safety floor.`,
      ]
    : cool
      ? [
          `${intro}You asked for headroom, so the fans **start at 15%** and climb steadily — the chips never sit near their limits long enough to drop boost clocks.\n\n`,
          `Expect a louder machine under load, but sustained gaming should hold **5–8° cooler** than Balanced. Full speed arrives at **88°**, ahead of the GPU’s 87° target.`,
        ]
      : [
          `${intro}This is a gentle curve: off at idle and a smooth climb through the 60s, so the fans never jump suddenly while you work.\n\n`,
          `Above 78° it ramps harder and keeps **full protection past 80°**. Everyday use should be quieter than the BIOS default without running hotter under load.`,
        ];
  const notes = quiet
    ? [
        { fan: 'cpu', temp: 60, pct: 12, text: 'Stays under 35% until 60°, which is silent while mining' },
        { fan: 'gpu', temp: 79, pct: 48, text: 'Ramps to 48% by 79° so long sessions can’t heat-soak' },
      ]
    : cool
      ? [
          { fan: 'cpu', temp: 50, pct: 38, text: 'Starts early so boost clocks never sag' },
          { fan: 'gpu', temp: 79, pct: 93, text: 'Near full airflow before the 87° GPU limit' },
        ]
      : [
          { fan: 'cpu', temp: 46, pct: 8, text: 'Barely spinning through light work' },
          { fan: 'gpu', temp: 85, pct: 75, text: 'Hard ramp above 80° keeps it safe under load' },
        ];
  const curves = { cpu, gpu };
  const proposal = { proposal_id: '', action: 'perf.set_fan_curve', title: 'Apply AI fan curves', args: { ...curves }, reason: `AI fan curve for: ${goal}`, dangerous: true, status: 'proposed', source: 'fan-curve', created_ms: Date.now() };
  return { curves, explanation: a + b, parts: [a, b], notes, proposal, model: 'gemini-3-flash', latency_ms: 2140 };
}

async function* words(text: string, sig?: AbortSignal | null): AsyncGenerator<[string, unknown]> {
  const w = text.match(/\S+\s*/g) ?? [text];
  for (let i = 0; i < w.length; i += 2) {
    yield ['delta', { text: w.slice(i, i + 2).join('') }];
    await sleep(28 + Math.random() * 40, sig);
  }
}

// ------------------------------------------------------------------ profiles (per-game + scheduled)
type ProfileM = {
  id: string;
  name: string;
  icon: string;
  mode: PerfMode;
  curve: string | null;
  curves?: unknown;
  gpu_mode: GpuMode | null;
  limits: string | null;
  apps: { exe: string; name: string; icon_url?: string | null }[];
  schedule: { id: string; start: number; end: number; days?: number[] }[];
  when_mining?: boolean;
  enabled: boolean;
};
let profSeq = 4;
let profs: ProfileM[] = [
  { id: 'p1', name: 'Gaming', icon: 'gamepad', mode: 'turbo', curve: 'cool', gpu_mode: 'standard', limits: 'max', apps: [{ exe: 'eldenring.exe', name: 'ELDEN RING' }, { exe: 'Cyberpunk2077.exe', name: 'Cyberpunk 2077' }, { exe: 'cs2.exe', name: 'Counter-Strike 2' }], schedule: [], enabled: true },
  { id: 'p2', name: 'Night', icon: 'moon', mode: 'silent', curve: 'quiet', gpu_mode: null, limits: 'quiet', apps: [], schedule: [{ id: 'b1', start: 23 * 60, end: 7 * 60, days: [] }], enabled: true },
  { id: 'p3', name: 'Mining', icon: 'pickaxe', mode: 'turbo', curve: 'balanced', gpu_mode: null, limits: null, apps: [], schedule: [{ id: 'b2', start: 9 * 60 + 30, end: 17 * 60, days: [1, 2, 3, 4, 5] }], when_mining: true, enabled: true },
];
function inBlock(b: ProfileM['schedule'][number], d: Date) {
  const m = d.getHours() * 60 + d.getMinutes();
  const day = d.getDay();
  const on = (x: number) => !b.days?.length || b.days.includes(x);
  return b.end > b.start ? on(day) && m >= b.start && m < b.end : (on(day) && m >= b.start) || (on((day + 6) % 7) && m < b.end);
}
// games first (the mock pretends nothing is running), then the first matching schedule
const matchProfile = (now = new Date()) => profs.find((p) => p.enabled && p.schedule.some((b) => inBlock(b, now)) && (!p.when_mining || S.minerOn)) ?? null;
/** ms epoch at which a block that is running now ends */
function blockEnd(b: ProfileM['schedule'][number], now = new Date()) {
  const end = new Date(now);
  end.setHours(Math.floor(b.end / 60), b.end % 60, 0, 0);
  if (end.getTime() <= now.getTime()) end.setDate(end.getDate() + 1);
  return end.getTime();
}

// The agent drives the mode while a profile applies: it remembers the mode you picked (`baseMode`)
// and puts it back when the profile ends. A manual override pauses profiles for a while.
let baseMode: PerfMode = S.perfMode;
let applied: string | null = null;
let override: { until: number; profile_id: string | null; mode: PerfMode } | null = null;
function syncProfiles() {
  const before = S.perfMode;
  if (override && Date.now() >= override.until) {
    baseMode = override.mode;
    override = null;
  }
  const hit = override ? null : matchProfile();
  if (hit && applied !== hit.id) {
    if (!applied) baseMode = S.perfMode;
    applied = hit.id;
    S.perfMode = hit.mode;
  } else if (!hit && applied) {
    applied = null;
    if (!override) S.perfMode = baseMode;
  }
  if (S.perfMode !== before) later(() => publish('perf'));
  return hit;
}
function setOverride(minutes: number, mode?: PerfMode) {
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 720) throw new Error('Override for 1 minute to 12 hours');
  if (mode && !['silent', 'balanced', 'turbo'].includes(mode)) throw new Error('Unknown mode');
  const paused = override?.profile_id ?? applied ?? matchProfile()?.id ?? null;
  override = { until: Date.now() + minutes * 60_000, profile_id: paused, mode: mode ?? override?.mode ?? baseMode };
  applied = null;
  S.perfMode = override.mode;
  later(() => publish('perf'));
  pubProfiles();
  return profilesState();
}
function setMode(m: PerfMode) {
  if (!['silent', 'balanced', 'turbo'].includes(m)) throw new Error('Unknown mode');
  syncProfiles();
  // a manual change while a profile is in control pauses profiles for an hour (like the agent does)
  if (applied || override) setOverride(override ? Math.max(1, Math.round((override.until - Date.now()) / 60_000)) : 60, m);
  else baseMode = m;
  S.perfMode = m;
  later(() => publish('perf'));
  return perf();
}

function profilesState() {
  const now = new Date();
  const hit = syncProfiles();
  const b = hit?.schedule.find((x) => inBlock(x, now));
  const fmt = (m: number) => new Date(2000, 0, 1, Math.floor(m / 60), m % 60).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return {
    profiles: profs,
    active: hit
      ? { profile_id: hit.id, source: 'schedule', reason: `Until ${fmt(b!.end)}${hit.when_mining ? ' · mining' : ''}`, until: b ? blockEnd(b, now) : null }
      : { profile_id: null, source: null, reason: null, until: null },
    base_mode: override ? override.mode : baseMode,
    override: override ? { ...override } : null,
  };
}
function profileBody(b: Body, base?: ProfileM): ProfileM {
  const p = { ...(base ?? {}), ...(b as Partial<ProfileM>) } as ProfileM;
  if (!String(p.name ?? '').trim()) throw new Error('Give the profile a name');
  if (!['silent', 'balanced', 'turbo'].includes(p.mode)) throw new Error('Unknown mode');
  for (const x of p.schedule ?? []) if (x.start === x.end) throw new Error('A time block can’t start and end at the same time');
  return { ...p, apps: p.apps ?? [], schedule: p.schedule ?? [], enabled: p.enabled ?? true };
}
const pubProfiles = () => later(() => publish('perf.profiles'));

// typical sessions over the last week (for "quieter than now during YouTube")
const sessions = () => ({
  sessions: [
    { id: 's1', label: 'YouTube', app: 'chrome.exe', icon_url: appIcon('Google Chrome'), kind: 'video', hours: 2.4, cpu_temp: 58, gpu_temp: 49 },
    { id: 's2', label: 'Mining', kind: 'mining', hours: 9.5, cpu_temp: 62, gpu_temp: Math.round(S.gpuTemp) || 71 },
    { id: 's3', label: 'ELDEN RING', app: 'eldenring.exe', kind: 'game', hours: 1.3, cpu_temp: 86, gpu_temp: 79 },
    { id: 's4', label: 'VS Code', app: 'Code.exe', icon_url: appIcon('Visual Studio Code'), kind: 'work', hours: 4.1, cpu_temp: 64, gpu_temp: 46 },
  ],
});

export const topics = { perf, 'perf.sensors': sensors, 'perf.profiles': profilesState };
// profiles: re-evaluated every 30 s so a block starting/ending or an override running out shows up
export const cadence = { 'perf.sensors': 2000, 'perf.profiles': 30_000 };
export const routes: MockRoute[] = [
  ['GET', /^\/perf$/, () => perf()],
  ['POST', /^\/perf\/mode$/, (b) => setMode(b.mode as PerfMode)],
  ['GET', /^\/perf\/curves$/, (_b, _m, q) => {
    const mode = (q.get('mode') as PerfMode) || S.perfMode;
    return { mode, cpu: fanCurve(mode, 'cpu'), gpu: fanCurve(mode, 'gpu'), limits: LIMITS, rpm: RPM };
  }],
  ['POST', /^\/perf\/curves$/, (b) => setCurves(b)],
  ['POST', /^\/perf\/curves\/reset$/, (b) => resetCurves(b)],
  ['GET', /^\/perf\/dgpu-apps$/, () => ({ apps: S.gpuMode === 'eco' ? [] : dgpuUsers() })],
  ['GET', /^\/perf\/limits$/, (_b, _m, q) => limits((q.get('mode') as PerfMode) || S.perfMode)],
  ['POST', /^\/perf\/limits$/, async (b) => (await sleep(500), setLimits(b))],
  ['POST', /^\/perf\/cpu-boost$/, async (b) => {
    await sleep(350);
    const mode = (b.mode_for as PerfMode) ?? S.perfMode;
    const v = String(b.mode) as Boost;
    if (!['disabled', 'efficient', 'aggressive'].includes(v)) throw new Error('Unknown boost mode');
    boostOverride[mode] = v;
    return limits(mode);
  }],
  ['POST', /^\/perf\/guard$/, async (b) => (await sleep(250), (guard.enabled = !!b.enabled), { ...guard })],
  ['GET', /^\/perf\/sessions$/, async () => (await sleep(400), sessions())],
  ['GET', /^\/perf\/profiles$/, async () => (await sleep(300), profilesState())],
  ['POST', /^\/perf\/profiles\/override$/, async (b) => (await sleep(300), setOverride(Number(b.minutes ?? 60), b.mode as PerfMode | undefined))],
  ['DELETE', /^\/perf\/profiles\/override$/, async () => {
    await sleep(250);
    if (override) baseMode = override.mode;
    override = null;
    syncProfiles();
    pubProfiles();
    return profilesState();
  }],
  ['POST', /^\/perf\/profiles$/, async (b) => {
    await sleep(350);
    const p = { ...profileBody(b), id: `p${profSeq++}` };
    profs = [...profs, p];
    pubProfiles();
    return p;
  }],
  ['PUT', /^\/perf\/profiles\/([^/]+)$/, async (b, m) => {
    await sleep(300);
    const cur = profs.find((p) => p.id === m[1]);
    if (!cur) throw new Error('Profile not found');
    const p = { ...profileBody(b, cur), id: cur.id };
    profs = profs.map((x) => (x.id === cur.id ? p : x));
    pubProfiles();
    return p;
  }],
  ['DELETE', /^\/perf\/profiles\/([^/]+)$/, async (_b, m) => {
    await sleep(250);
    profs = profs.filter((p) => p.id !== m[1]);
    pubProfiles();
    return { ok: true };
  }],
];
export const raw: MockRaw[] = [
  [
    'POST',
    /^\/perf\/gpu-mode$/,
    async (b) => {
      await sleep(800);
      const mode = String(b.mode) as GpuMode;
      if (b.cancel_deferred) {
        cancelDeferred();
        later(() => publish('perf'));
        return json(perf());
      }
      if (b.when_free && mode !== S.gpuMode) {
        if (mode === 'ultimate' || S.gpuMode === 'ultimate') return json({ error: 'Ultimate needs a restart; it can’t wait for apps to close', code: 'bad_request' }, 400);
        if (!dgpuUsers().length) S.gpuMode = mode;
        else startDeferred(mode);
        later(() => publish('perf'));
        return json(perf());
      }
      if (mode === S.gpuMode) {
        // re-selecting the current mode cancels a switch queued for the next restart
        pending = null;
        later(() => publish('perf'));
        return json(perf());
      }
      if (mode === 'ultimate' || S.gpuMode === 'ultimate') {
        if (!b.on_restart) return json({ error: 'Switching to or from Ultimate (MUX) needs a restart; pass on_restart=true to queue it', code: 'conflict', restart_required: true }, 409);
        pending = mode;
        later(() => publish('perf'));
        return json({ ...perf(), pending_restart: true });
      }
      if (mode === 'eco' && !b.force) {
        const close = Array.isArray(b.close) ? (b.close as unknown[]).map(String) : [];
        if (close.length) {
          close.forEach(closeApp);
          await sleep(700);
        }
        const users = dgpuUsers();
        if (users.length)
          return json({ error: `apps are using the dGPU (${users.map((u) => u.name).join(', ')}); close them or pass force=true (they may crash)`, code: 'conflict', apps: users }, 409);
      }
      if (mode !== 'eco') later(() => closed.clear(), 90_000); // apps grab the dGPU again over time
      cancelDeferred();
      S.gpuMode = mode;
      pending = null;
      later(() => publish('perf'));
      return json(perf());
    },
  ],
  [
    'POST',
    /^\/ai\/fan-curve$/,
    async (b, init) => {
      const goal = String(b.goal ?? '');
      const r = aiCurve(goal);
      const wantsStream = !!b.stream || new Headers(init.headers).get('accept')?.includes('event-stream');
      const { parts, ...body } = r;
      rememberProposals(body);
      if (!wantsStream) {
        await sleep(1600);
        return json(body);
      }
      return sse(async function* (sig) {
        yield ['meta', { request_id: 'r' + Date.now(), model: r.model, feature: 'fan-curve' }];
        yield ['status', { text: 'Reading 24 h of temperatures…' }];
        await sleep(700, sig);
        yield ['status', { text: 'Shaping the CPU and GPU curves…' }];
        yield* words(parts[0], sig);
        yield ['curves', r.curves];
        await sleep(350, sig);
        yield* words(parts[1], sig);
        yield ['notes', r.notes];
        await sleep(200, sig);
        yield ['done', body];
      }, init.signal);
    },
  ],
];
export const actions: MockAction[] = [
  { id: 'perf.set_fan_curve', title: 'Set fan curve', args: { fan: 'cpu|gpu?', points: '[[temp,pct]]×8?', cpu: '[[temp,pct]]×8?', gpu: '[[temp,pct]]×8?', mode: 'string?' }, dangerous: true, run: (a) => setCurves(a) },
  { id: 'perf.reset_fan_curve', title: 'Reset fan curve', args: { fan: 'cpu|gpu|all?', mode: 'string?' }, dangerous: false, run: (a) => resetCurves(a) },
  { id: 'perf.set_limits', title: 'Set power limits', args: { spl: 'number?', sppt: 'number?', fppt: 'number?', gpu_boost: 'number?', mode: 'string?' }, dangerous: true, run: (a) => setLimits(a) },
];
