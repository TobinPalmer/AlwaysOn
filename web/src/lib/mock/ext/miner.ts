// Mock for the Miner area (crates/ao-miner, docs/MINER.md). Overrides the basic `/miner` mock in
// index.ts with a full state machine (starting → mining → stopping, pause/resume, per-coin control),
// deterministic history with real-looking anomalies, pool earnings, a live BzMiner log, config
// round-trips and AI answers. `S.minerOn` mirrors "a GPU coin is hashing" so the system topic agrees.
//
// Screenshot scenarios: add `mock_miner=` to the hash query, e.g. `#/miner?mock_miner=starting`.
//   starting | external | failed | cooling | retrying | held | stopped | nowallet

import type { MockAction, MockRaw, MockRoute, Body } from '../ext';
import { fail, publish, sseText, sse as sseStream, sleep, registerProposal } from '../ext';
import type { Proposal } from '$lib/types/ai';
import { S, setMiner } from '../sim';
import { transport } from '$lib/core/transport';
import { prices as earningsPrices, legacyPreview, pricesDown } from '../../../pages/miner/earnings/mock';
import type {
  MinerCoin,
  MinerConfig,
  MinerEarningsCoin,
  MinerEarningsReport,
  MinerHistory,
  MinerHistoryPoint,
  MinerHistoryRange,
  MinerLegacyImport,
  MinerLogLine,
  MinerPayment,
  MinerState,
  MinerStatus,
  MinerThermal,
} from '$lib/types/miner';

const now = () => Date.now();
const LOAD = now();
const frac = (x: number) => x - Math.floor(x);
/** deterministic hash noise in [0, 1) */
const hr = (n: number) => frac(Math.sin(n * 12.9898 + 78.233) * 43758.5453);
const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
/** NVIDIA driver the mock GPU reports (matches the BzMiner startup log line) */
const GPU_DRIVER = '581.42';

// ------------------------------------------------------------------------------------------ config

// auto_switch: proposed agent field (profit switching — the agent picks the best-paying enabled coin per device)
// gpu_oc: proposed agent field (backend gap) — GPU tuning applied by the agent on the Windows host
// (nvidia-smi -pl / --lock-gpu-clocks, NVAPI mem offset) because NVML writes don't work inside WSL.
// null = driver default. Applies live (no miner restart).
export interface MinerGpuOc {
  power_limit_w: number | null;
  core_lock_mhz: number | null;
  mem_offset_mhz: number | null;
}
const config: MinerConfig & { auto_switch?: boolean; gpu_oc?: MinerGpuOc; rules: MinerConfig['rules'] & { profit_floor?: { enabled: boolean; min_usd_day: number } } } = {
  enabled: true,
  auto_switch: false,
  gpu_oc: { power_limit_w: null, core_lock_mhz: null, mem_offset_mhz: null },
  bzminer_path: '/opt/bzminer/bzminer',
  api_host: '127.0.0.1',
  auto_start: true,
  resume_after_restart: true,
  default_coins: ['prl'],
  coins: {
    prl: { enabled: true, wallet: 'prl1q5feryxhrdz9m6y09mr8wrerwzgj6f8ntxvhxyrdlm5aahn0t09nldwgjgm', pool: 'stratum+tcp://pearl.herominers.com:1190', api_port: 4014, worker: 'zephyrus', gpu_intensity: 0, cpu_threads: 0, cpu_reserve_threads: 0, extra_args: [] },
    erg: { enabled: false, wallet: '', pool: 'stratum+tcp://erg.2miners.com:8888', api_port: 4015, worker: 'zephyrus', gpu_intensity: 0, cpu_threads: 0, cpu_reserve_threads: 0, extra_args: [] },
    xmr: { enabled: true, wallet: '4AoVKf58ZTBqNAYT3j5qcdsyuMNmPfYetW5v6JXmj54omLidkuVKnRyjP2WPBg8Y4ErK9pGSSxY6BVScJy9uUxcJnTPkyRF', pool: 'stratum+tcp://gulf.moneroocean.stream:10128', api_port: 4016, worker: 'zephyrus', gpu_intensity: 0, cpu_threads: 0, cpu_reserve_threads: 4, extra_args: [] },
  },
  thermal: { enabled: true, gpu_reduce_c: 85, gpu_stop_c: 89, cpu_reduce_c: 88, cpu_stop_c: 95, sustain_seconds: 15, cooldown_seconds: 60, resume_margin_c: 5 },
  restart: { limit: 5, base_seconds: 10, max_seconds: 300, disconnect_seconds: 120, healthy_reset_seconds: 600 },
  rules: { enabled: true, require_idle: false, idle_minutes: 10, require_ac_power: true, windows: [{ days: [], start: '07:30', end: '01:30' }], pause_processes: ['eldenring.exe', 'cs2.exe'], gpu_busy_pct: 40, resume_delay_seconds: 60, profit_floor: { enabled: false, min_usd_day: 0.25 } },
  electricity_usd_per_kwh: 0.16,
  extra_watts: 10,
  pool_refresh_seconds: 120,
  market_refresh_seconds: 300,
  notify_desktop: true,
  on_start_action: null,
  on_stop_action: { id: 'perf.set_mode', args: { mode: 'silent' } },
  legacy: { dir: 'C:\\Users\\tobin\\pearl', imported: true },
};

// ------------------------------------------------------------------------------------------ coins

type Phase = 'stopped' | 'starting' | 'mining' | 'stopping' | 'paused' | 'retrying' | 'cooling' | 'failed';
interface Rt {
  phase: Phase;
  at: number;
  startedAt: number | null;
  base: number; // accepted offset (prl uses S.accepted)
  rejBase: number;
  acc: number; // own counters (xmr)
  rej: number;
  restarts: number;
  frozen: boolean;
  error: string | null;
  external: boolean;
  nextRetry: number | null;
  pid: number;
}
const rt = (phase: Phase, startedAt: number | null, pid: number): Rt => ({ phase, at: now(), startedAt, base: 0, rejBase: 0, acc: 0, rej: 0, restarts: 0, frozen: false, error: null, external: false, nextRetry: null, pid });
const RT: Record<string, Rt> = {
  prl: rt(S.minerOn ? 'mining' : 'stopped', S.minerOn ? S.minerStarted : null, 2231),
  erg: rt('stopped', null, 0),
  xmr: rt('stopped', null, 0),
};
const desired = new Set<string>(S.minerOn ? ['prl'] : []);
const paused = new Set<string>();

const META: Record<string, { symbol: string; name: string; algo: string; device: 'gpu' | 'cpu'; unit: string; price: number; dailyAt: number; refHash: number; host: string }> = {
  prl: { symbol: 'PRL', name: 'Pearl', algo: 'pearl', device: 'gpu', unit: 'MH/s', price: 0.3125, dailyAt: 3.42, refHash: 28.4e6, host: 'pearl.herominers.com' },
  erg: { symbol: 'ERG', name: 'Ergo', algo: 'ergo', device: 'gpu', unit: 'MH/s', price: 0.84, dailyAt: 0.61, refHash: 118e6, host: 'erg.2miners.com' },
  xmr: { symbol: 'XMR', name: 'Monero', algo: 'randomx', device: 'cpu', unit: 'kH/s', price: 168.4, dailyAt: 0.21, refHash: 6.2e3, host: 'gulf.moneroocean.stream' },
};
const ORDER = ['prl', 'erg', 'xmr'];

const START_MS = 6000;
const STOP_MS = 2000;

/** gpu_intensity as a fraction of BzMiner's default (0 = default ≈ intensity 24) */
const gpuX = () => {
  const i = config.coins.prl?.gpu_intensity ?? 0;
  return i <= 0 ? 1 : clamp(i / 24, 0.1, 1.4);
};
/** gpu_intensity → hashrate factor: saturates near the default (the last few % of hashrate cost the most power) */
function gpuFactor(): number {
  const x = gpuX();
  const f = x <= 1 ? 1 - 0.9 * Math.pow(1 - x, 1.8) : 1 + 0.06 * (1 - Math.exp(-(x - 1) * 4));
  return f * (S.perfMode === 'turbo' ? 1.04 : S.perfMode === 'silent' ? 0.93 : 1) * ocFactors()[1];
}
/** gpu_intensity → power factor: convex, so trimming intensity saves more watts than hashrate */
function gpuPowerRaw(): number {
  return (0.35 + 0.65 * Math.pow(gpuX(), 1.3)) * (S.perfMode === 'turbo' ? 1.12 : S.perfMode === 'silent' ? 0.88 : 1);
}
/** Default board power limit (W) of the laptop 5080 and the draw at gpuPower() = 1. */
export const GPU_TDP_W = 175;
const GPU_DRAW_W = 118;
const GPU_MIN_PL_W = 60;
/** gpu_oc → [power factor, hashrate factor]: a cap below the natural draw clips power; hashrate falls
 *  sub-linearly (Pearl is core-bound, so ~0.35 exponent). A core-clock lock trims both a little;
 *  a memory offset adds a sliver of hashrate for a few watts. */
function ocFactors(): [number, number] {
  const oc = config.gpu_oc;
  let p = gpuPowerRaw();
  let h = 1;
  if (oc?.core_lock_mhz) {
    const r = clamp(oc.core_lock_mhz / 2100, 0.5, 1.1);
    p *= 0.55 + 0.45 * r * r;
    h *= 0.7 + 0.3 * r;
  }
  if (oc?.mem_offset_mhz) {
    p *= 1 + oc.mem_offset_mhz / 40000;
    h *= 1 + oc.mem_offset_mhz / 60000;
  }
  const cap = oc?.power_limit_w ? clamp(oc.power_limit_w, GPU_MIN_PL_W, GPU_TDP_W) / GPU_DRAW_W : Infinity;
  if (p > cap) {
    h *= Math.pow(cap / p, 0.35);
    p = cap;
  }
  return [p, h];
}
function gpuPower(): number {
  return ocFactors()[0];
}
const gpuTemp = () => round(S.gpuTemp - (1 - gpuPower()) * 40 + (scenario === 'cooling' ? 18 : 0), 0);

let scenario = '';
let scenarioSeen = '';
/** screenshot scenarios: when the miner stopped hashing before the page loaded (history goes flat from here) */
let stopSince: number | null = null;
/** projected net $/day used by the mock profit floor (3.42 gross − 128 W × 24 h × $0.16) */
const MOCK_NET_DAY = 2.93;
function readScenario() {
  const q = new URLSearchParams(location.hash.split('?')[1] ?? '').get('mock_miner') ?? '';
  if (!q || q === scenarioSeen) return;
  scenarioSeen = q;
  scenario = q;
  const p = RT.prl;
  if (q === 'starting') {
    setMiner(true);
    desired.add('prl');
    Object.assign(p, { phase: 'starting', at: now() - 2300, frozen: true, startedAt: null });
    stopSince = now() - 25 * 60e3; // stopped 25 min ago, started again just now
  } else if (q === 'external') {
    Object.assign(p, { external: true, phase: 'mining' });
  } else if (q === 'failed') {
    setMiner(false);
    Object.assign(p, { phase: 'failed', restarts: 5, frozen: true, error: 'BzMiner exited with code 1 — CUDA error 700: an illegal memory access was encountered (5 restarts in 10 min)' });
    crashLog();
    stopSince = now() - 545e3; // the first CUDA 700 crash in crashLog() (≈ t0 + 20 s)
  } else if (q === 'cooling') {
    Object.assign(p, { phase: 'cooling', at: now(), frozen: true });
  } else if (q === 'retrying') {
    setMiner(false);
    Object.assign(p, { phase: 'retrying', restarts: 2, nextRetry: now() + 40e3, frozen: true, error: 'Pool connection lost: pearl.herominers.com:1190 timed out' });
  } else if (q === 'unprofitable') {
    // profit floor: a TOU peak rate makes power cost more than Pearl earns
    setMiner(false);
    config.rules.profit_floor = { enabled: true, min_usd_day: 0.25 };
    Object.assign(p, { phase: 'paused', at: now() - 38 * 60e3, frozen: true });
    stopSince = now() - 38 * 60e3;
  } else if (q === 'held') {
    // a rule holds: desired coins show `paused` with rules.hold_reason (docs/MINER.md)
    setMiner(false);
    Object.assign(p, { phase: 'paused', at: now() - 14 * 60e3, frozen: true });
    stopSince = now() - 14 * 60e3; // ELDEN RING launched 14 min ago
  } else if (q === 'stopped') {
    setMiner(false);
    desired.clear();
    Object.assign(p, { phase: 'stopped', startedAt: null });
  }
}

// ---------------------------------------------------------------------------------- transitions

let ticker: ReturnType<typeof setInterval> | undefined;
function transitional() {
  return Object.values(RT).some((r) => !r.frozen && (r.phase === 'starting' || r.phase === 'stopping'));
}
function kick() {
  if (ticker) return;
  ticker = setInterval(() => {
    advance();
    publish('miner');
    if (!transitional()) {
      clearInterval(ticker);
      ticker = undefined;
      publish('system');
    }
  }, 1000);
}

function advance() {
  const t = now();
  for (const [id, r] of Object.entries(RT)) {
    if (r.frozen) continue;
    // mock_miner=failed: while the crashing overclock is still in the launch flags it dies again
    // (Log Doctor then offers the next fix); once the overclock is gone it recovers normally
    if (id === 'prl' && crashed && r.phase === 'starting' && t - r.at >= START_MS - 1500 && config.coins.prl.extra_args.some((x) => x.startsWith('--oc_'))) {
      Object.assign(r, { phase: 'failed', restarts: 5, frozen: true, startedAt: null, error: 'BzMiner exited with code 1 — CUDA error 700: an illegal memory access was encountered (5 restarts in 10 min)' });
      setMiner(false);
      pushLog(id, 'gpu0: CUDA error 700 (cudaErrorIllegalAddress): an illegal memory access was encountered', 'stderr');
      pushLog(id, 'bzminer exited with code 1', 'stderr');
      continue;
    }
    if (r.phase === 'starting' && t - r.at >= START_MS) {
      r.phase = 'mining';
      r.startedAt = t;
      if (id === 'prl') {
        // the line below is the first accepted share, so the session count starts at 1
        r.base = S.accepted - 1;
        r.rejBase = S.rejected;
      }
      pushLog(id, `${META[id].name}: first share accepted — mining`, 'stdout');
    }
    if (r.phase === 'stopping' && t - r.at >= STOP_MS) {
      r.phase = 'stopped';
      r.startedAt = null;
      pushLog(id, 'process exited cleanly (0)', 'stdout');
    }
  }
  // the index.ts miner.start / miner.stop actions flip S.minerOn directly: follow them
  const p = RT.prl;
  if (!p.frozen) {
    if (S.minerOn && (p.phase === 'stopped' || p.phase === 'paused')) startCoin('prl');
    else if (!S.minerOn && (p.phase === 'mining' || p.phase === 'starting')) Object.assign(p, { phase: 'stopped', startedAt: null });
  }
}

function startCoin(id: string, quick = false) {
  const r = RT[id];
  if (!r || !config.coins[id]?.enabled) return;
  if (r.phase === 'mining' || r.phase === 'starting') return;
  desired.add(id);
  paused.delete(id);
  Object.assign(r, { phase: 'starting', at: now() - (quick ? 3600 : 0), frozen: false, error: null, nextRetry: null, external: false });
  if (!quick) r.pid = 2000 + Math.floor(Math.random() * 6000);
  if (META[id].device === 'gpu') setMiner(true);
  if (id === 'xmr') r.acc = r.rej = 0;
  pushLog(id, quick ? 'resuming…' : `launching bzminer -a ${META[id].algo} -p ${config.coins[id].pool} --http_port ${config.coins[id].api_port}`, 'stdout');
  kick();
}
function stopCoin(id: string) {
  const r = RT[id];
  if (!r) return;
  desired.delete(id);
  paused.delete(id);
  if (r.phase === 'stopped') return;
  Object.assign(r, { phase: 'stopping', at: now(), frozen: false, error: null, nextRetry: null });
  if (META[id].device === 'gpu') setMiner(false);
  pushLog(id, 'stop requested — sending SIGINT', 'stdout');
  kick();
}
function pauseCoin(id: string) {
  const r = RT[id];
  if (!r || (r.phase !== 'mining' && r.phase !== 'starting')) return;
  paused.add(id);
  Object.assign(r, { phase: 'paused', at: now(), frozen: false });
  if (META[id].device === 'gpu') setMiner(false);
  pushLog(id, 'paused via API (process kept alive)', 'stdout');
}
function resumeCoin(id: string) {
  const r = RT[id];
  if (!r || r.phase !== 'paused') return;
  r.phase = 'stopped';
  startCoin(id, true);
}

const coinsArg = (b: Body): string[] => (Array.isArray(b.coins) && b.coins.length ? (b.coins as string[]) : null) ?? (desired.size ? [...desired] : config.default_coins);

function cmd(verb: string, ids: string[]) {
  readScenario();
  scenario = scenario === 'starting' || scenario === 'failed' || scenario === 'retrying' || scenario === 'cooling' ? '' : scenario;
  for (const id of ids) {
    if (!RT[id]) fail(404, `Unknown coin "${id}"`);
    RT[id].frozen = false;
    if (verb === 'start') {
      if (!config.coins[id].enabled) fail(409, `${META[id].name} is disabled — enable it in Miner Settings`, 'conflict');
      if (!config.coins[id].wallet) fail(409, `No wallet configured for ${META[id].name}`, 'conflict');
      if (RT[id].phase === 'failed' || RT[id].phase === 'retrying' || RT[id].phase === 'cooling') RT[id].phase = 'stopped';
      startCoin(id);
    } else if (verb === 'stop') stopCoin(id);
    else if (verb === 'pause') pauseCoin(id);
    else if (verb === 'resume') resumeCoin(id);
  }
  setTimeout(() => publish('miner'), 40);
  setTimeout(() => publish('system'), 60);
  return status();
}

function setCoins(ids: string[]) {
  for (const id of ORDER) if (!ids.includes(id)) stopCoin(id);
  for (const id of ids) if (RT[id] && config.coins[id]?.enabled && config.coins[id]?.wallet) startCoin(id);
  config.default_coins = [...ids];
  setTimeout(() => publish('miner'), 40);
  return status();
}

// ------------------------------------------------------------------------------------------ status

function rulesState(): MinerStatus['rules'] {
  const r = config.rules;
  const d = new Date();
  const mins = d.getHours() * 60 + d.getMinutes();
  const day = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][d.getDay()];
  const toM = (s: string) => {
    const [h, m] = s.split(':').map(Number);
    return h * 60 + (m || 0);
  };
  const active =
    !r.windows.length ||
    r.windows.some((w) => {
      if (w.days.length && !w.days.includes(day)) return false;
      const a = toM(w.start);
      const b = toM(w.end);
      return a <= b ? mins >= a && mins < b : mins >= a || mins < b;
    });
  let hold: string | null = null;
  // profit floor (backend gap `rules.profit_floor`): net at current prices − power at the current rate
  const pf = config.rules.profit_floor;
  const overridden = (overrideUntil != null && overrideUntil > now()) || (overrideApp != null && scenario === 'held');
  if (overridden) hold = null;
  else if (scenario === 'held') hold = 'Game running: eldenring.exe';
  else if (scenario === 'unprofitable') hold = 'Not profitable: net −$0.18/day at the peak rate (floor $0.25/day)';
  else if (r.enabled && !active) hold = `Outside mining hours (${r.windows.map((w) => `${w.start}–${w.end}`).join(', ')})`;
  else if (r.enabled && r.require_ac_power && !S.plugged) hold = 'On battery';
  else if (r.enabled && pf?.enabled && MOCK_NET_DAY < pf.min_usd_day) hold = `Not profitable: net $${MOCK_NET_DAY.toFixed(2)}/day (floor $${pf.min_usd_day.toFixed(2)}/day)`;
  // `override_until_ms` / `override_until_app` aren't in the real API yet (backend gap: POST /miner/override {minutes?|until?:'app_exit'})
  return { enabled: r.enabled, allowed: !hold, hold_reason: hold, idle_s: 1260 + Math.round((now() - LOAD) / 1000), on_ac: S.plugged, schedule_active: active, override_until_ms: overridden && !overrideApp ? overrideUntil : null, override_until_app: overridden ? overrideApp : null } as MinerStatus['rules'];
}

/** "Mine anyway" rule override (mock-only endpoint; see backend gaps): {minutes} or {until:'app_exit'} (until the game that holds the miner closes); {minutes:0} cancels */
let overrideUntil: number | null = null;
let overrideApp: string | null = null;
function override(b: Body) {
  readScenario();
  const untilExit = b.until === 'app_exit';
  const min = untilExit ? 0 : Number(b.minutes ?? 60);
  overrideApp = untilExit ? (/([\w.-]+\.exe)/i.exec(rulesState().hold_reason ?? '')?.[1] ?? 'eldenring.exe') : null;
  overrideUntil = min > 0 ? now() + min * 60e3 : null;
  if (overrideUntil || overrideApp) {
    for (const id of desired.size ? [...desired] : config.default_coins) {
      const r = RT[id];
      if (r && r.phase === 'paused') {
        r.frozen = false;
        r.phase = 'stopped';
        startCoin(id, true);
      }
    }
    pushLog('prl', overrideApp ? `rules overridden until ${overrideApp} exits — mining anyway` : `rules overridden for ${min} min — mining anyway`, 'stdout');
  }
  setTimeout(() => publish('miner'), 40);
  return status();
}

function restart(ids: string[] | null) {
  readScenario();
  const targets = ids ?? ORDER.filter((id) => desired.has(id) || RT[id].phase !== 'stopped');
  if (!targets.length) fail(409, 'Nothing is mining', 'conflict');
  if (scenario === 'starting' || scenario === 'failed' || scenario === 'retrying' || scenario === 'cooling') scenario = '';
  for (const id of targets) {
    const r = RT[id];
    if (!r) fail(404, `Unknown coin "${id}"`);
    if (!config.coins[id].enabled || !config.coins[id].wallet) continue;
    pushLog(id, 'restart requested — relaunching', 'stdout');
    Object.assign(r, { phase: 'stopped', frozen: false, restarts: 0, error: null, nextRetry: null });
    startCoin(id);
  }
  setTimeout(() => publish('miner'), 40);
  setTimeout(() => publish('system'), 60);
  return status();
}

function thermalOf(sensor: 'gpu' | 'cpu', temp: number): MinerThermal {
  const t = config.thermal;
  const reduce = sensor === 'gpu' ? t.gpu_reduce_c : t.cpu_reduce_c;
  const stop = sensor === 'gpu' ? t.gpu_stop_c : t.cpu_stop_c;
  if (sensor === 'gpu' && scenario === 'cooling') {
    const until = RT.prl.at + 48e3;
    return { state: 'cooling', sensor, level: 3, temp_c: temp, reduce_c: reduce, stop_c: stop, until_ms: until, message: `GPU hit ${stop}°C — paused until it cools to ${reduce - t.resume_margin_c}°C` };
  }
  if (!t.enabled) return { state: 'normal', sensor, level: 0, temp_c: temp, reduce_c: reduce, stop_c: stop, until_ms: null, message: null };
  if (temp >= stop) return { state: 'stopped', sensor, level: 3, temp_c: temp, reduce_c: reduce, stop_c: stop, until_ms: now() + t.cooldown_seconds * 1000, message: `${sensor.toUpperCase()} at ${temp}°C — stopped` };
  if (temp >= reduce) {
    const level = clamp(Math.ceil(((temp - reduce + 1) / (stop - reduce)) * 3), 1, 3);
    return { state: 'reducing', sensor, level, temp_c: temp, reduce_c: reduce, stop_c: stop, until_ms: null, message: `Duty-cycling stage ${level} to hold ${sensor.toUpperCase()} under ${reduce}°C` };
  }
  return { state: 'normal', sensor, level: 0, temp_c: temp, reduce_c: reduce, stop_c: stop, until_ms: null, message: null };
}

// live samples recorded while the demo runs → stitched onto the synthetic history
interface Sample {
  ts: number;
  prl: number;
  xmr: number;
  gpu: number;
  cpu: number;
  power: number;
}
const samples: Sample[] = [];

const todayBase = { prl: 6.82, xmr: 0 };
const sessionAtLoad = S.sessionPrl;

function coinHash(id: string): number | null {
  const r = RT[id];
  const t = now();
  if (r.phase === 'starting') {
    const e = t - r.at;
    if (e < 3500) return null;
    return Math.round(META[id].refHash * (id === 'prl' ? gpuFactor() : 1) * clamp((e - 3500) / 2500, 0.2, 0.9));
  }
  if (r.phase !== 'mining') return null;
  if (id === 'prl') return Math.round(S.prlHash * gpuFactor());
  if (id === 'xmr') return Math.round(6.2e3 * (1 - (config.coins.xmr.cpu_reserve_threads ?? 0) * 0.03) + (Math.random() - 0.5) * 180);
  return Math.round(META[id].refHash);
}

function buildCoin(id: string): MinerCoin {
  const m = META[id];
  const r = RT[id];
  const cc = config.coins[id];
  const t = now();
  const hash = coinHash(id);
  const mining = r.phase === 'mining';
  const running = mining || r.phase === 'starting' || r.phase === 'paused' || r.phase === 'cooling' || r.phase === 'stopping';
  const e = r.phase === 'starting' ? t - r.at : Infinity;
  const pidOk = r.external ? null : running && e >= 1500 ? r.pid : null;
  const connected = r.phase === 'starting' ? (e >= 3500 ? true : e >= 1500 ? false : null) : mining || r.phase === 'paused' || r.phase === 'cooling' ? true : r.phase === 'retrying' ? false : null;
  const accepted = id === 'prl' ? (mining || r.phase === 'paused' || r.phase === 'cooling' ? S.accepted - r.base : r.phase === 'starting' ? 0 : null) : mining ? r.acc : r.phase === 'starting' ? 0 : null;
  const rejected = id === 'prl' ? (accepted != null ? S.rejected - r.rejBase : null) : accepted != null ? r.rej : null;
  const scale = m.unit.startsWith('M') ? 1e6 : m.unit.startsWith('k') ? 1e3 : 1;
  const power = hash == null ? null : id === 'xmr' ? round(34 + Math.random() * 3) : round(118 * gpuPower() + (Math.random() - 0.5) * 3);
  const daily = hash == null ? null : round((hash / m.refHash) * m.dailyAt, 2);
  const state: MinerState = r.phase;
  const uptime = r.startedAt && (mining || r.phase === 'paused' || r.phase === 'cooling') ? Math.round((t - r.startedAt) / 1000) : null;
  let earnings: MinerCoin['earnings'] = null;
  if (id === 'prl') {
    const today = round(todayBase.prl + (S.sessionPrl - sessionAtLoad), 3);
    earnings = { session: r.startedAt ? round(S.sessionPrl, 3) : null, today, unpaid: round(S.unpaidPrl, 3), lifetime: round(1246.58 + S.unpaidPrl, 2), session_usd: r.startedAt ? round(S.sessionPrl * m.price, 2) : null, today_usd: round(today * m.price, 2), unpaid_usd: round(S.unpaidPrl * m.price, 2) };
  } else if (id === 'xmr' && cc.wallet) {
    const xs = r.startedAt ? ((t - r.startedAt) / 86400e3) * 0.00125 : 0;
    earnings = { session: r.startedAt ? round(xs, 6) : null, today: round(todayBase.xmr + xs, 6), unpaid: round(0.00412 + xs, 6), lifetime: 0.01884, session_usd: r.startedAt ? round(xs * m.price, 2) : null, today_usd: round((todayBase.xmr + xs) * m.price, 2), unpaid_usd: round((0.00412 + xs) * m.price, 2) };
  }
  return {
    id,
    symbol: m.symbol,
    name: m.name,
    algo: m.algo,
    device: m.device,
    state,
    running,
    external: r.external,
    pid: pidOk,
    desired: desired.has(id),
    paused: r.phase === 'paused',
    enabled: cc.enabled,
    wallet_configured: !!cc.wallet,
    hashrate: hash,
    hashrate_unit: 'H/s',
    hashrate_text: hash == null ? null : `${(hash / scale).toFixed(m.unit.startsWith('k') ? 2 : 1)} ${m.unit}`,
    display_unit: m.unit,
    accepted,
    rejected,
    stale: accepted == null ? null : id === 'prl' ? 1 : 0,
    pool: m.host,
    pool_url: cc.pool,
    connected,
    // slow drift (not per-request noise) so every view of the same tick agrees within a ms
    latency_ms: connected ? Math.round((id === 'xmr' ? 58 : 38) + 4 + Math.sin(t / 90e3 + (id === 'xmr' ? 1 : 0)) * 3) : null,
    worker: cc.worker,
    api_port: cc.api_port,
    power_w: power,
    temp_c: hash == null ? null : id === 'xmr' ? Math.round(S.cpuTemp) : gpuTemp(),
    efficiency: hash != null && power ? Math.round(hash / power) : null,
    efficiency_text: hash != null && power ? (id === 'xmr' ? `${(hash / power).toFixed(0)} H/W` : `${(hash / power / 1e3).toFixed(0)} kH/W`) : null,
    uptime_s: uptime,
    restarts: r.restarts,
    next_retry_ms: r.phase === 'retrying' ? r.nextRetry : null,
    error: r.error,
    hashrate_drop: false,
    hashrate_drop_info: null,
    price_usd: m.price,
    est_daily_usd: daily,
    // not in the real API (backend gap): $/day at the coin's last measured hashrate, even while idle
    ...({ projected_daily_usd: round(m.dailyAt * (id === 'prl' ? gpuFactor() : 1), 2) } as object),
    earnings,
  };
}

function overall(coins: MinerCoin[]): MinerState {
  const has = (s: MinerState) => coins.some((c) => c.state === s);
  for (const s of ['starting', 'stopping', 'cooling', 'mining', 'retrying', 'failed', 'paused'] as MinerState[]) if (has(s)) return s;
  return 'stopped';
}

const MSG: Partial<Record<MinerState, string>> = {
  starting: 'Starting BzMiner…',
  stopping: 'Stopping…',
  stopped: 'Stopped',
  paused: 'Paused',
  failed: 'Gave up after 5 restarts',
  retrying: 'Reconnecting to the pool',
  cooling: 'Cooling down — thermal guard',
};

function status(): MinerStatus {
  readScenario();
  advance();
  const coins = ORDER.map(buildCoin);
  const state = overall(coins);
  const mining = coins.filter((c) => c.state === 'mining');
  const gpuOn = coins.some((c) => c.device === 'gpu' && c.hashrate != null);
  const gT = gpuTemp();
  const cT = Math.round(S.cpuTemp);
  const coinPower = coins.reduce((s, c) => s + (c.power_w ?? 0), 0);
  const power = coinPower ? round(coinPower + config.extra_watts, 0) : null;
  const daily = round(coins.reduce((s, c) => s + (c.est_daily_usd ?? 0), 0), 2);
  const elec = power ? round((power * 24 * config.electricity_usd_per_kwh) / 1000, 2) : 0;
  const by_coin: MinerStatus['earnings']['by_coin'] = {};
  for (const c of coins)
    if (c.earnings)
      by_coin[c.id] = {
        session: c.earnings.session,
        session_usd: c.earnings.session_usd,
        today: c.earnings.today,
        today_usd: c.earnings.today_usd,
        unpaid: c.earnings.unpaid,
        unpaid_usd: c.earnings.unpaid_usd,
        lifetime: c.earnings.lifetime,
        lifetime_usd: c.earnings.lifetime != null && c.price_usd ? round(c.earnings.lifetime * c.price_usd, 2) : null,
        paid: c.earnings.lifetime != null && c.earnings.unpaid != null ? round(c.earnings.lifetime - c.earnings.unpaid, 3) : null,
        price_usd: c.price_usd,
        est_daily_usd: c.est_daily_usd,
        min_payout: c.id === 'prl' ? 50 : 0.01,
      };
  const sum = (k: 'session' | 'today' | 'unpaid') => Object.fromEntries(coins.filter((c) => c.earnings).map((c) => [c.id, c.earnings![k]]));
  const usd = (k: 'session_usd' | 'today_usd' | 'unpaid_usd') => round(coins.reduce((s, c) => s + (c.earnings?.[k] ?? 0), 0), 2);
  const first = mining.map((c) => RT[c.id].startedAt ?? now()).sort((a, b) => a - b)[0] ?? null;
  const tGpu = thermalOf('gpu', gT);
  const tCpu = thermalOf('cpu', cT);
  const tWorst = tGpu.state !== 'normal' ? tGpu : tCpu.state !== 'normal' ? tCpu : tGpu;
  const rules = rulesState();
  const t = now();
  // record a sample for history stitching (≈ every 2 s)
  if (!samples.length || t - samples[samples.length - 1].ts > 1800) {
    samples.push({ ts: t, prl: coins[0].hashrate ?? 0, xmr: coins[2].hashrate ?? 0, gpu: gT, cpu: cT, power: power ?? 12 });
    if (samples.length > 4000) samples.splice(0, 1000);
  }
  const p = coins[0];
  let message = MSG[state] ?? null;
  if (state === 'mining') message = `Mining ${mining.map((c) => c.name).join(' + ')}${p.external ? ' (external session)' : ''}`;
  if (state === 'failed') message = p.error;
  if (state === 'retrying') message = p.error;
  if (state === 'cooling') message = tGpu.message;
  return {
    state,
    message,
    coins,
    gpu: {
      name: 'RTX 5080 Laptop',
      temp_c: gT,
      hotspot_c: gT + 11,
      // GDDR7 junction (NVML memory temp, now reported by the agent): memory-hard algos run it warm
      mem_temp_c: Math.round(gT + (gpuOn ? 8 : 2)),
      power_w: gpuOn ? round(Math.min(GPU_DRAW_W * gpuPower() + (Math.random() - 0.5) * 3, config.gpu_oc?.power_limit_w ?? GPU_TDP_W)) : 9,
      power_limit_w: config.gpu_oc?.power_limit_w ?? GPU_TDP_W,
      fan_pct: Math.round(clamp((gT - 40) * 1.6, 0, 100)),
      usage: gpuOn ? Math.round(S.gpu) : 3,
      core_mhz: gpuOn ? Math.round(1785 * Math.min(1, gpuFactor() + 0.05)) : 420,
      mem_mhz: gpuOn ? 14001 : 405,
      vram_used_mib: gpuOn ? 9216 : 1300,
      vram_total_mib: 16303,
      temp_limit_c: 87,
      // not in the real API (backend gap): driver version, so Optimize can suggest a re-tune after updates
      ...({ driver_version: GPU_DRIVER } as object),
    },
    cpu: { temp_c: cT, temp_limit_c: 95 },
    power_w: power,
    earnings: {
      session: sum('session'),
      session_usd: usd('session_usd'),
      today: sum('today'),
      today_usd: usd('today_usd'),
      unpaid: Object.fromEntries(Object.entries(sum('unpaid')).map(([k, v]) => [k, v ?? 0])),
      unpaid_usd: usd('unpaid_usd'),
      lifetime_usd: round(coins.reduce((s, c) => s + (c.earnings?.lifetime ?? 0) * (c.price_usd ?? 0), 0), 2),
      price_usd: Object.fromEntries(ORDER.map((id) => [id, META[id].price])),
      daily_usd_estimate: daily,
      electricity_daily_usd: elec,
      net_daily_usd: round(daily - elec, 2),
      electricity_usd_per_kwh: config.electricity_usd_per_kwh,
      by_coin,
      pool_updated_ms: t - 74e3,
      price_updated_ms: t - 212e3,
      error: null,
    },
    uptime_s: first ? Math.round((t - first) / 1000) : null,
    session_started_ms: first,
    total_mining_seconds: Math.round(S.totalMining),
    can_start: coins.some((c) => c.enabled && c.wallet_configured && (c.state === 'stopped' || c.state === 'failed' || c.state === 'retrying')),
    can_stop: coins.some((c) => c.running || c.state === 'retrying' || c.state === 'cooling'),
    thermal: tWorst,
    thermal_gpu: tGpu,
    thermal_cpu: tCpu,
    rules,
    binary_ok: true,
    legacy: config.legacy.imported
      ? { imported: true, imported_ms: LOAD - 41 * 86400e3, mining_seconds: 1204380, history_points: 6120, fields: 7, coins: ['prl'] }
      : { imported: false, imported_ms: null, mining_seconds: null, history_points: null, fields: null, coins: null },
    updated_ms: t,
  };
}

// ------------------------------------------------------------------------------------------ history

const STEP: Record<MinerHistoryRange, [spanH: number, stepS: number]> = { '1h': [1, 30], '6h': [6, 30], '24h': [24, 30], '7d': [168, 300], '30d': [720, 300] };
const SESSION0 = S.minerStarted; // current session at load
const OUTAGE0 = SESSION0 - (2 * 3600 + 2 * 60) * 1000; // "gaming" before the current session
interface Ev {
  a: number;
  b: number;
  k: number; // hashrate factor
  heat: number; // °C added to GPU temp at the bottom
}
const EVENTS: Ev[] = [
  { a: LOAD - (3 * 3600 + 5 * 60) * 1000, b: LOAD - (2 * 3600 + 52 * 60) * 1000, k: 0.64, heat: 20 },
  { a: LOAD - 27 * 60e3, b: LOAD - 23 * 60e3, k: 0.77, heat: 0 },
  { a: LOAD - (2 * 24 + 2) * 3600e3, b: LOAD - (2 * 24 + 2) * 3600e3 + 22 * 60e3, k: 0.6, heat: 21 },
  { a: LOAD - (5 * 24 + 4) * 3600e3, b: LOAD - (5 * 24 + 4) * 3600e3 + 11 * 60e3, k: 0.7, heat: 0 },
  { a: LOAD - (11 * 24 + 6) * 3600e3, b: LOAD - (11 * 24 + 6) * 3600e3 + 30 * 60e3, k: 0.58, heat: 22 },
];

// Why mining was off at `ts` — for the history's proposed `hold` / `fg_app` point fields (backend gap):
// `hold` = the rules' hold_reason during that bucket (the stop is already handled by a rule),
// `fg_app` = the foreground app (so an unexplained stop can name the app to pause for).
type Off = { hold?: string; fg?: string };
function offAt(ts: number): Off | null {
  if (ts >= SESSION0) return null;
  if (ts >= OUTAGE0) return { hold: 'game running: eldenring.exe', fg: 'eldenring.exe' };
  const d = new Date(ts);
  const mins = d.getHours() * 60 + d.getMinutes();
  if (!(mins >= 450 || mins < 90)) return { hold: 'outside mining schedule' }; // 07:30–01:30
  const dayKey = Math.floor((ts - d.getTimezoneOffset() * 60e3 - (mins < 90 ? 86400e3 : 0)) / 86400e3);
  if (hr(dayKey * 3.1) < 0.09) return {}; // laptop away all day
  // evening gaming: already handled by Pause For These Apps
  if (hr(dayKey) < 0.4 && mins >= 1200 && mins < 1350) {
    const exe = hr(dayKey * 5.7) < 0.6 ? 'eldenring.exe' : 'cs2.exe';
    return { hold: `game running: ${exe}`, fg: exe };
  }
  // weekday video calls: the user stops mining by hand (fan noise) — no rule explains these
  if (hr(dayKey * 1.7) < 0.42 && mins >= 600 && mins < 690) return { fg: 'ms-teams.exe' };
  return null;
}
/** foreground app while mining carried on (Teams open on some days without stopping) */
function fgWhileOn(ts: number): string | undefined {
  const d = new Date(ts);
  const mins = d.getHours() * 60 + d.getMinutes();
  const dayKey = Math.floor((ts - d.getTimezoneOffset() * 60e3) / 86400e3);
  return hr(dayKey * 2.3) < 0.12 && mins >= 600 && mins < 660 ? 'ms-teams.exe' : undefined;
}

function synth(ts: number, stepS: number): MinerHistoryPoint {
  const off = offAt(ts);
  const on = !off && !(stopSince != null && ts >= stopSince);
  const ev = EVENTS.find((e) => ts + stepS * 500 >= e.a && ts < e.b);
  // for coarse buckets, blend the event in proportionally
  let k = 1;
  let heat = 0;
  if (ev && on) {
    const overlap = (Math.min(ts + stepS * 1000, ev.b) - Math.max(ts, ev.a)) / (stepS * 1000);
    const f = clamp(overlap, 0, 1);
    k = 1 - (1 - ev.k) * f;
    heat = ev.heat * f;
  }
  const day = Math.floor(ts / 86400e3);
  const noise = (hr(ts / 30000) - 0.5) * 0.028 + Math.sin(ts / 9e5) * 0.012;
  const base = 28.4e6 * (1 + (hr(day) - 0.5) * 0.04);
  const hash = on ? base * (1 + noise) * k : 0;
  const gpu = on ? 66 + (hr(ts / 60000 + 3) - 0.5) * 2.4 + Math.sin(ts / 3.6e6) * 1.5 + heat : 43 + hr(ts / 6e4) * 3;
  const cpu = 52 + hr(ts / 45000 + 9) * 9 + (on ? 4 : 0);
  const power = on ? 128 * (0.92 + 0.08 * k) + (hr(ts / 33000) - 0.5) * 3 : 12;
  const est = (hash / 28.4e6) * 3.42;
  const shares = on ? Math.round(stepS * 0.175 * k * (0.7 + hr(ts / 7000) * 0.6)) : 0;
  const pt: MinerHistoryPoint & { hold?: string; fg_app?: string } = { ts, hashrate: { prl: Math.round(hash) }, accepted: { prl: shares }, gpu_temp_c: round(gpu), cpu_temp_c: round(cpu), power_w: round(power), est_daily_usd: round(est, 2), net_daily_usd: round(est - (power * 24 * 0.16) / 1000, 2) };
  if (off?.hold) pt.hold = off.hold;
  const fg = off?.fg ?? (on ? fgWhileOn(ts) : undefined);
  if (fg) pt.fg_app = fg;
  return pt;
}

function liveAt(ts: number, stepS: number): MinerHistoryPoint | null {
  const end = ts + stepS * 1000;
  const inB = samples.filter((s) => s.ts >= ts && s.ts < end);
  const src = inB.length ? inB : samples.filter((s) => s.ts < ts).slice(-1);
  if (!src.length) return null;
  const avg = (f: (s: Sample) => number) => src.reduce((a, s) => a + f(s), 0) / src.length;
  const hash = avg((s) => s.prl);
  const power = avg((s) => s.power);
  const est = (hash / 28.4e6) * 3.42;
  const pt: MinerHistoryPoint = { ts, hashrate: { prl: Math.round(hash) }, accepted: { prl: hash ? Math.round(stepS * 0.175) : 0 }, gpu_temp_c: round(avg((s) => s.gpu)), cpu_temp_c: round(avg((s) => s.cpu)), power_w: round(power), est_daily_usd: round(est, 2), net_daily_usd: round(est - (power * 24 * 0.16) / 1000, 2) };
  const x = avg((s) => s.xmr);
  if (x) pt.hashrate!.xmr = Math.round(x);
  return pt;
}

function history(range: string): MinerHistory {
  readScenario();
  const r = (range in STEP ? range : '1h') as MinerHistoryRange;
  const [spanH, stepS] = STEP[r];
  const to = now();
  const stepMs = stepS * 1000;
  const from = Math.floor((to - spanH * 3600e3) / stepMs) * stepMs;
  const points: MinerHistoryPoint[] = [];
  for (let ts = from; ts < to; ts += stepMs) points.push((ts >= LOAD && liveAt(ts, stepS)) || synth(ts, stepS));
  // the agent stores accepted shares cumulatively per process session (reset when mining stops)
  let acc = 0;
  for (const p of points) {
    if (!totalHashOf(p)) acc = 0;
    else acc += p.accepted?.prl ?? 0;
    p.accepted = { prl: acc };
  }
  return { range: r, from_ms: from, to_ms: to, step_s: stepS, points };
}
const totalHashOf = (p: MinerHistoryPoint) => Object.values(p.hashrate ?? {}).reduce((s, v) => s + v, 0);

// ------------------------------------------------------------------------------------------ earnings

// usd / price_usd: proposed agent fields (backend gap) — the USD value and coin price recorded when the
// payout was first seen, so payout rows and the tax CSV don't use today's price.
const PAYMENTS: (MinerPayment & { usd?: number; price_usd?: number })[] = (() => {
  const out: (MinerPayment & { usd?: number; price_usd?: number })[] = [];
  let ts = Math.floor(LOAD / 1000) - 3600 * 31;
  for (let i = 0; i < 24; i++) {
    const hex = Array.from({ length: 64 }, (_, j) => '0123456789abcdef'[Math.floor(hr(i * 97 + j * 13.3) * 16)]).join('');
    const amount = round(50 + hr(i * 5.3) * 2.6, 4);
    // price drifts back in time: a gentle downtrend with noise (≈ ±12 %)
    const price = round(META.prl.price * (1 - i * 0.006 + (hr(i * 3.7) - 0.5) * 0.12), 4);
    out.push({ ts, tx: hex, amount, fee: 0.01, price_usd: price, usd: round(amount * price, 2) });
    ts -= Math.round(3600 * (110 + hr(i * 2.9) * 40));
  }
  return out;
})();

function earnings(): MinerEarningsReport {
  const t = now();
  const st = status();
  const prlPaid = round(PAYMENTS.reduce((s, p) => s + p.amount, 0), 3);
  const prlC = st.coins[0];
  const coins: MinerEarningsCoin[] = [
    {
      id: 'prl',
      symbol: 'PRL',
      name: 'Pearl',
      wallet_configured: true,
      pool: 'pearl.herominers.com',
      pool_api: 'https://pearl.herominers.com/api',
      price_usd: META.prl.price,
      network: { hashps: 412.6e9, block_seconds: 120, reward: 18.75, pool_fee: 0.009, min_payout: 50 },
      account: {
        balance: round(S.unpaidPrl, 4),
        paid: prlPaid,
        total: round(prlPaid + S.unpaidPrl, 3),
        hashrate: prlC.hashrate != null ? Math.round(prlC.hashrate * (0.94 + hr(Math.floor(t / 120e3)) * 0.1)) : null,
        last_share: prlC.hashrate != null ? Math.floor(t / 1000) - 7 : Math.floor(t / 1000) - 3600,
        shares_good: 48211 + (prlC.accepted ?? 0),
        workers: [
          { name: 'zephyrus', hashrate: prlC.hashrate != null ? Math.round(prlC.hashrate * 0.97) : null, last_share: Math.floor(t / 1000) - 7 },
          { name: 'desktop-3080', hashrate: null, last_share: Math.floor(t / 1000) - 19 * 86400 },
        ],
        payments: PAYMENTS,
      },
      balance_usd: round(S.unpaidPrl * META.prl.price, 2),
      paid_usd: round(prlPaid * META.prl.price, 2),
      total_usd: round((prlPaid + S.unpaidPrl) * META.prl.price, 2),
      fetched_ms: t - 74e3,
      error: null,
    },
    {
      id: 'xmr',
      symbol: 'XMR',
      name: 'Monero',
      wallet_configured: !!config.coins.xmr.wallet,
      pool: 'gulf.moneroocean.stream',
      pool_api: 'https://api.moneroocean.stream',
      price_usd: META.xmr.price,
      network: { hashps: 5.1e9, block_seconds: 120, reward: 0.6, pool_fee: 0, min_payout: 0.003 },
      account: { balance: 0.00412, paid: 0.01472, total: 0.01884, hashrate: st.coins[2].hashrate, last_share: Math.floor(t / 1000) - 4 * 86400, shares_good: 1822, workers: [{ name: 'zephyrus', hashrate: st.coins[2].hashrate, last_share: Math.floor(t / 1000) - 4 * 86400 }], payments: [{ ts: Math.floor(t / 1000) - 9 * 86400, tx: 'b7c2e4f19a0d3c5e8f7a6b4c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e', amount: 0.01472, fee: 0.0001 }] },
      balance_usd: round(0.00412 * META.xmr.price, 2),
      paid_usd: round(0.01472 * META.xmr.price, 2),
      total_usd: round(0.01884 * META.xmr.price, 2),
      fetched_ms: t - 74e3,
      error: null,
    },
    { id: 'erg', symbol: 'ERG', name: 'Ergo', wallet_configured: false, pool: 'erg.2miners.com', pool_api: 'https://erg.2miners.com/api', price_usd: META.erg.price, network: { hashps: 21.4e12, block_seconds: 120, reward: 6, pool_fee: 0.01, min_payout: 0.5 }, account: null, balance_usd: null, paid_usd: null, total_usd: null, fetched_ms: null, error: 'No wallet configured' },
  ];
  if (pricesDown()) {
    // ?mock_prices=down — price feed unreachable: amounts stay, USD goes null
    for (const c of coins) Object.assign(c, { price_usd: null, balance_usd: null, paid_usd: null, total_usd: null });
    return { coins, price_updated_ms: null, market_error: 'Price feed unavailable' } as unknown as MinerEarningsReport;
  }
  return { coins, price_updated_ms: t - 212e3, market_error: null };
}

/** auto_switch: best-paying enabled coin (with a wallet) per device. */
function autoPicks(): string[] {
  const best: Record<string, string> = {};
  for (const id of ORDER) {
    const c = config.coins[id];
    if (!c?.enabled || !c.wallet) continue;
    const d = META[id].device;
    if (!best[d] || META[id].dailyAt > META[best[d]].dailyAt) best[d] = id;
  }
  return Object.values(best);
}

/** GET /miner/switches (backend gap): what auto_switch did recently, newest first. `from`/`to` null =
 *  that device idled (electricity cost more than any coin paid). gain_usd_day = net/day gained. */
function switches() {
  const t = now();
  const h = 3600e3;
  return {
    switches: [
      { ts_ms: t - 3.2 * h, device: 'cpu', from: null, to: 'xmr', gain_usd_day: 0.08, reason: 'Off-peak rate started — Monero pays again' },
      { ts_ms: t - 9.6 * h, device: 'gpu', from: null, to: 'prl', gain_usd_day: 0.42, reason: 'Off-peak rate started' },
      { ts_ms: t - 14.1 * h, device: 'gpu', from: 'prl', to: null, gain_usd_day: 0.11, reason: 'Peak rate — Pearl cost more than it earned' },
      { ts_ms: t - 14.3 * h, device: 'cpu', from: 'xmr', to: null, gain_usd_day: 0.03, reason: 'Peak rate — Monero cost more than it earned' },
      { ts_ms: t - 51 * h, device: 'gpu', from: 'erg', to: 'prl', gain_usd_day: 0.31, reason: 'Pearl paid 9% more after a difficulty drop' },
    ],
  };
}

// ------------------------------------------------------------------------------------------ log

const LOG: MinerLogLine[] = [];
function pushLog(coin: string, line: string, stream: 'stdout' | 'stderr' = 'stdout', ts = now(), live = true) {
  const l: MinerLogLine = { ts, coin, stream, line };
  LOG.push(l);
  if (LOG.length > 2000) LOG.splice(0, LOG.length - 2000); // agent keeps 2000 lines
  if (live) publish('miner.log', l);
}

let jobN = 1284551;
function linesFor(coin: string, ts: number, i: number, hash: number, acc: number, rej: number): [string, 'stdout' | 'stderr'][] {
  const r = hr(ts / 997 + i);
  const host = META[coin].host;
  const port = config.coins[coin].pool.split(':').pop();
  const out: [string, 'stdout' | 'stderr'][] = [];
  if (coin === 'prl') {
    if (r < 0.3) out.push([`new job #${(jobN++).toString(16)} from ${host}:${port} diff 4.29G height ${jobN.toLocaleString('en-US')}`, 'stdout']);
    if (r > 0.25 && r < 0.75) out.push([`share accepted (${acc}/${rej}/1) diff 4.29G ${Math.round(36 + hr(ts) * 14)}ms`, 'stdout']);
    if (r > 0.993) out.push([`share rejected: low difficulty share (${acc}/${rej + 1}/1)`, 'stderr']);
    if (i % 5 === 0) out.push([`gpu0 ${(hash / 1e6).toFixed(2)} MH/s | ${Math.round(S.gpuTemp)}°C hot ${Math.round(S.gpuTemp + 11)}°C | fan ${Math.round(clamp((S.gpuTemp - 40) * 1.6, 0, 100))}% | ${Math.round(118 * gpuPower())} W | ${(hash / 68 / 1e3).toFixed(0)} kH/W`, 'stdout']);
  } else {
    if (r < 0.35) out.push([`new job from ${host}:${port} diff 120044 algo rx/0 height 3,541,${String(200 + i).padStart(3, '0')}`, 'stdout']);
    if (r > 0.6) out.push([`share accepted (${acc}/${rej}) diff 120044 ${Math.round(52 + hr(ts) * 14)}ms`, 'stdout']);
    if (i % 5 === 0) out.push([`cpu ${(hash / 1e3).toFixed(2)} kH/s | 20 threads | huge pages 100% | ${Math.round(S.cpuTemp)}°C`, 'stdout']);
  }
  return out;
}

// seed ~6 minutes of history
(() => {
  if (!S.minerOn) return;
  const t0 = LOAD - 360e3;
  // the 27-min-ago hashrate dip in the history EVENTS is a pool reconnect (DropSheet correlates it)
  pushLog('prl', 'stratum: connection to pearl.herominers.com:1190 lost (read timeout 30s) — reconnecting', 'stderr', LOAD - 27 * 60e3 + 20e3, false);
  pushLog('prl', 'stratum: reconnected to pearl.herominers.com:1190 — waiting for job', 'stdout', LOAD - 27 * 60e3 + 38e3, false);
  pushLog('prl', `stratum: connected to pearl.herominers.com:1190 (${config.coins.prl.worker})`, 'stdout', t0 - 4000, false);
  pushLog('prl', 'cuda: RTX 5080 Laptop GPU, 16303 MiB, compute 12.0, driver 581.42', 'stdout', t0 - 3000, false);
  let acc = S.accepted - 60;
  for (let i = 0; i < 180; i++) {
    const ts = t0 + i * 2000;
    if (hr(i * 3.3) < 0.35) acc++;
    for (const [line, stream] of linesFor('prl', ts, i, 28.4e6 + (hr(i) - 0.5) * 6e5, acc, S.rejected)) pushLog('prl', line, stream, ts, false);
    if (i === 96) pushLog('prl', 'stratum: pool latency spike 412ms — reconnecting socket', 'stderr', ts + 500, false);
    if (i === 97) pushLog('prl', 'stratum: connected to pearl.herominers.com:1190', 'stdout', ts + 900, false);
  }
})();

let logI = 0;
setInterval(() => {
  logI++;
  const t = now();
  for (const id of ORDER) {
    const r = RT[id];
    if (r.phase === 'starting' && !r.frozen) {
      const e = t - r.at;
      if (e >= 1500 && e < 3500 && logI % 2 === 0) pushLog(id, `stratum: connecting to ${config.coins[id].pool.replace('stratum+tcp://', '')}…`);
      if (e >= 3500 && e < 5500 && logI % 2 === 0) pushLog(id, `stratum: authorized worker ${config.coins[id].worker} — waiting for first job`);
    }
    if (r.phase !== 'mining') continue;
    if (id === 'xmr' && Math.random() < 0.4) r.acc++;
    const hash = coinHash(id) ?? 0;
    const acc = id === 'prl' ? S.accepted - r.base : r.acc;
    const rej = id === 'prl' ? S.rejected - r.rejBase : r.rej;
    for (const [line, stream] of linesFor(id, t, logI, hash, acc, rej)) pushLog(id, line, stream);
  }
}, 2000);

// ------------------------------------------------------------------------------------------ config PUT

const changedCoin = (a: MinerConfig['coins'][string], b: MinerConfig['coins'][string]) =>
  a.pool !== b.pool || a.wallet !== b.wallet || a.worker !== b.worker || a.gpu_intensity !== b.gpu_intensity || a.cpu_threads !== b.cpu_threads || a.cpu_reserve_threads !== b.cpu_reserve_threads || a.extra_args.join(' ') !== b.extra_args.join(' ');

function putConfig(b: Body) {
  const next = b as unknown as MinerConfig;
  if (!next || typeof next !== 'object' || !next.thermal || !next.coins) fail(400, 'Expected a full miner config');
  const th = next.thermal;
  if (th.gpu_stop_c <= th.gpu_reduce_c) fail(400, 'GPU stop temperature must be above the reduce temperature');
  if (th.cpu_stop_c <= th.cpu_reduce_c) fail(400, 'CPU stop temperature must be above the reduce temperature');
  if (th.gpu_stop_c > 95) fail(400, 'GPU stop temperature can be at most 95°C');
  // gpu_oc (proposed agent field): each override is null (= driver default) or a finite number in range
  const oc = (next as { gpu_oc?: Partial<MinerGpuOc> | null }).gpu_oc;
  if (oc != null) {
    const bad = (v: unknown, lo: number, hi: number) => v != null && (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi);
    if (typeof oc !== 'object') fail(400, 'gpu_oc must be an object');
    if (bad(oc.power_limit_w, 60, 175)) fail(400, 'GPU power limit must be 60–175 W');
    if (bad(oc.core_lock_mhz, 1000, 2700)) fail(400, 'Core clock lock must be 1000–2700 MHz');
    if (bad(oc.mem_offset_mhz, -1000, 2000)) fail(400, 'Memory offset must be between −1000 and +2000 MHz');
  }
  const restarted: string[] = [];
  for (const id of ORDER) {
    const a = config.coins[id];
    const c = next.coins[id];
    if (!a || !c) continue;
    if (changedCoin(a, c) && (RT[id].phase === 'mining' || RT[id].phase === 'starting')) restarted.push(id);
    if (!c.enabled && a.enabled) stopCoin(id);
  }
  const wasAuto = !!config.auto_switch;
  Object.assign(config, structuredClone(next));
  config.legacy = { ...config.legacy, ...(next.legacy ?? {}) };
  const running = ORDER.some((id) => RT[id].phase === 'mining' || RT[id].phase === 'starting');
  if (config.auto_switch && !wasAuto && running) setTimeout(() => setCoins(autoPicks()), 60);
  for (const id of restarted) {
    RT[id].restarts++;
    RT[id].phase = 'stopped';
    startCoin(id, true);
    pushLog(id, 'config changed — restarting with new settings');
  }
  setTimeout(() => publish('miner'), 40);
  return { ok: true, config: structuredClone(config), restarted };
}

// ------------------------------------------------------------------------------------------ AI

function explain(): string {
  const st = status();
  const p = st.coins[0];
  if (p.state === 'failed') return `Your miner **gave up** after ${p.restarts} restarts. The last error was a CUDA illegal memory access, which almost always means the GPU memory overclock or intensity is too aggressive — or the driver crashed.\n\n- Reset **GPU intensity** to default in Miner Settings\n- If you overclocked VRAM in Afterburner, back it off\n- Then start again; it'll retry automatically if it fails once more.`;
  if (p.state === 'cooling') return `The **thermal guard** paused mining because the GPU reached ${st.thermal_gpu.stop_c}°C. It resumes on its own once the GPU is back under ${st.thermal_gpu.reduce_c - config.thermal.resume_margin_c}°C — usually within a minute.\n\nIf this keeps happening, raise the laptop for airflow or switch to **Silent** mode (slightly lower hashrate, ~6°C cooler).`;
  if (p.state !== 'mining') return `The miner is **${p.state}**. ${st.rules.hold_reason ? `Your rules are holding it: *${st.rules.hold_reason}*.` : 'Nothing is holding it — start it whenever you like.'} At current prices Pearl would earn about **$3.40/day** before ~$0.50 of electricity.`;
  const rejPct = p.accepted ? ((p.rejected ?? 0) / p.accepted) * 100 : 0;
  return `Everything looks **healthy**. You're mining **Pearl** at **${p.hashrate_text}** on the RTX 5080 Laptop, with ${p.rejected} rejected shares out of ${p.accepted} (${rejPct.toFixed(2)}%) — that's a clean pool connection.\n\nThe GPU is at **${st.gpu.temp_c}°C** (hotspot ${st.gpu.hotspot_c}°C), well below the ${st.thermal_gpu.reduce_c}°C point where the thermal guard starts easing off. It's drawing about ${st.gpu.power_w} W of its ${st.gpu.power_limit_w} W limit.\n\nYou're making roughly **$${st.earnings.daily_usd_estimate.toFixed(2)}/day**, or **$${st.earnings.net_daily_usd.toFixed(2)}** after electricity at $${config.electricity_usd_per_kwh}/kWh. The unpaid balance is ${p.earnings?.unpaid?.toFixed(2)} PRL — about ${Math.max(0, (50 - (p.earnings?.unpaid ?? 0)) / 9.3).toFixed(1)} days from the 50 PRL payout.\n\nThe one blip today was a **thermal dip about 3 hours ago** — the GPU touched 86°C and the guard trimmed hashrate for ~13 minutes. Worth keeping an eye on in the afternoons.`;
}

function optimize(b: Body): string {
  type R = { intensity?: number; load_pct?: number | null; hashrate?: string; gpu_temp_c?: number; power_w?: number | null; fan_pct?: number | null; net_daily_usd?: number | null };
  type H = { peak_gpu_temp_c?: number | null; peak_at?: string | null; thermal_dips?: number; hottest_hours?: string | null; minutes_near_guard?: number; avg_gpu_temp_c?: number | null };
  const d = (b.data ?? {}) as { goal?: string; current?: R; recommended?: R | null; benchmark?: { measured?: string; points?: R[] } | null; history?: H | null; thermal?: { reduce_c?: number } };
  const goal = d.goal ?? 'balanced';
  const reduce = d.thermal?.reduce_c ?? config.thermal.gpu_reduce_c;
  const h = d.history ?? {};
  const cur = d.current ?? {};
  const rec = d.recommended;
  const peak = h.peak_gpu_temp_c ?? 86;
  const dips = h.thermal_dips ?? 0;
  const hot = h.hottest_hours ?? 'mid-afternoon';
  const week = dips
    ? `Over the past week the GPU peaked at **${peak}°C**${h.peak_at ? ` (${h.peak_at})` : ''} and the thermal guard stepped in **${dips} time${dips > 1 ? 's' : ''}**, mostly around ${hot}.`
    : `Over the past week the GPU peaked at **${peak}°C** and never tripped the guard — your cooling has headroom.`;
  if (!rec || !d.benchmark?.points?.length) {
    // history-only plan: no measurements yet, so suggest what to test
    const load = goal === 'profit' ? '~100%' : goal === 'quiet' ? '~60%' : '~85%';
    return `${week}\n\nWithout a benchmark I can only estimate, so here's a plan to test:\n\n- Start at **GPU load ${load}** for the ${goal === 'quiet' ? 'quiet' : goal} goal\n- ${dips ? `Watch ${hot} — that's when you get closest to the ${reduce}°C guard` : `Your temps stay well clear of ${reduce}°C, so there's room to push`}\n- Run the **benchmark** to measure the real curve — it takes about 5 minutes and puts everything back afterwards.`;
  }
  const dT = (cur.gpu_temp_c ?? rec.gpu_temp_c ?? 0) - (rec.gpu_temp_c ?? 0);
  const dW = (cur.power_w ?? 0) - (rec.power_w ?? 0);
  const same = (cur.intensity ?? 0) === (rec.intensity ?? 0);
  if (same) return `${week}\n\nYou're **already at the best point** for this goal. The measured curve agrees: ${rec.hashrate} at ${rec.gpu_temp_c}°C is where the trade-off settles. Nothing to change.`;
  const guard = (rec.gpu_temp_c ?? 0) + 6 < reduce ? `That leaves **${reduce - (rec.gpu_temp_c ?? 0)}°C** of headroom under the guard, so ${hot} should stay dip-free.` : `It runs within a few degrees of the ${reduce}°C guard, so expect the occasional dip on hot afternoons — the guard still protects the GPU.`;
  if (goal === 'profit')
    return `${week}\n\nThe benchmark agrees with **GPU load ${rec.load_pct ?? '—'}%**: ${rec.hashrate} at ${rec.gpu_temp_c}°C${rec.net_daily_usd != null ? `, netting about **$${rec.net_daily_usd.toFixed(2)}/day**` : ''}. Past that point extra watts earn less than they cost at $${config.electricity_usd_per_kwh}/kWh.\n\n${guard}`;
  if (goal === 'quiet')
    return `${week}\n\nDropping to **GPU load ${rec.load_pct ?? '—'}%** is a good call: you keep ${rec.hashrate} while the GPU runs about **${Math.max(0, Math.round(dT))}°C cooler**${dW > 0 ? ` and draws ${Math.round(dW)} W less` : ''}${rec.fan_pct != null ? `, with fans near ${rec.fan_pct}%` : ''}.\n\n${guard}`;
  return `${week}\n\n**GPU load ${rec.load_pct ?? '—'}%** is the knee of your curve — ${rec.hashrate} at ${rec.gpu_temp_c}°C. Above it each extra % of hashrate costs disproportionate heat${dT > 0 ? `; this point runs ${Math.round(dT)}°C cooler than now` : ''}.\n\n${guard}`;
}

function anomaly(b: Body): string {
  const d = (b.data ?? {}) as { kind?: string; depth_pct?: number; minutes?: number; gpu_peak_c?: number; reduce_c?: number; when?: string };
  const depth = Math.round(d.depth_pct ?? 30);
  if (d.kind === 'thermal')
    return `This **${depth}% drop** ${d.when ? `at ${d.when} ` : ''}lines up with the GPU reaching **${Math.round(d.gpu_peak_c ?? 86)}°C** — right at your ${d.reduce_c ?? config.thermal.gpu_reduce_c}°C reduce threshold. The thermal guard duty-cycled the miner for about ${Math.round(d.minutes ?? 13)} minutes until it cooled, which is exactly what it's for.\n\n**Likely cause:** afternoon ambient heat or a blocked intake. Raising the back of the laptop or using **Balanced** in Optimize would keep it under the line.`;
  // DropSheet asks only when nothing in the log/timeline/sensors explains the drop
  if ((b.data as { evidence_found?: boolean } | undefined)?.evidence_found === false)
    return `Nothing in the miner log or the PC timeline lines up with this **${depth}% ${d.kind === 'outage' ? 'outage' : 'dip'}** ${d.when ? `at ${d.when} ` : ''}— no pool reconnects, no driver errors and no rules pausing the miner. The GPU stayed ${d.gpu_peak_c != null ? `at **${Math.round(d.gpu_peak_c)}°C**, ` : ''}well under your ${d.reduce_c ?? config.thermal.gpu_reduce_c}°C guard, so it wasn't heat either.\n\n**Most likely:** another app briefly shared the GPU — a browser video, a game launcher updating or Windows' own GPU scheduling. Hashrate recovered on its own after ~${Math.round(d.minutes ?? 10)} minutes, so no action is needed. If it keeps happening at the same time of day, add that app to your **Mining Rules** so the miner steps aside cleanly.`;
  if (d.kind === 'outage') return `Hashrate went to **zero for ${Math.round(d.minutes ?? 10)} minutes** while the miner should have been running. The log shows a pool socket reconnect around then, so this was most likely a **pool or network hiccup** — the miner recovered on its own without a restart.`;
  return `A short **${depth}% dip** over ~${Math.round(d.minutes ?? 4)} minutes with normal temperatures. The log shows a **pool latency spike (412 ms) and a socket reconnect** at the same time, so shares were briefly delayed — a pool-side hiccup, not your PC. No action needed unless it becomes frequent.`;
}

const logDoctor: MockRaw = [
  'POST',
  /^\/ai\/log-doctor$/,
  (body, init) => {
    const lines = Array.isArray(body.lines) ? (body.lines as string[]) : [];
    const text = lines.join('\n');
    const rej = (text.match(/rejected/g) ?? []).length;
    const acc = (text.match(/accepted/g) ?? []).length;
    const spikes = (text.match(/latency spike|reconnect/gi) ?? []).length;
    const errs = (text.match(/error|CUDA|exited with code [1-9]/gi) ?? []).length;
    let out = `**Summary:** I read ${lines.length} lines of BzMiner output. `;
    if (errs) out += `There are **${errs} error lines** — the miner hit a GPU fault. Reset intensity/overclocks before restarting.\n\n`;
    else out += `The miner is **healthy**: ${acc} accepted vs ${rej} rejected shares${acc ? ` (${((rej / Math.max(1, acc)) * 100).toFixed(1)}% rejects)` : ''}.\n\n`;
    if (spikes) out += `- **Pool hiccup:** ${spikes} reconnect/latency line${spikes > 1 ? 's' : ''}. The socket recovered within a second, so no shares were lost.\n`;
    if (rej) out += `- **Rejected shares** are "low difficulty" — normal right after a new job arrives; nothing to fix at this rate.\n`;
    out += `- Hashrate and temps in the periodic stats lines are steady; no thermal throttling in this window.\n\n**Suggested fix:** none needed. If reconnects become frequent, try the pool's nearest region in Miner Settings → Coins → Pearl.`;
    if (/CUDA error|illegal memory|exited with code [1-9]/i.test(text)) return doctorCrash(lines, init.signal);
    return sseText(out, init.signal, { feature: 'log_doctor' });
  },
];

/** Crash diagnosis (CUDA 700 after an overclock) + `actions` as a bare Proposal[] like ao-ai sends. */
function doctorCrash(lines: string[], signal?: AbortSignal | null): Response {
  const text = lines.join('\n');
  // the client sends the supervisor's restart count as a context line (doctor.ts contextLine) so the
  // diagnosis quotes the same number as the hero; fall back to counting exit lines in the window
  const crashes = Number(/restart count (\d+)/.exec(text)?.[1] ?? 0) || (text.match(/exited with code [1-9]/gi) ?? []).length || 1;
  const coin = 'prl';
  const c = config.coins[coin];
  const oc = c.extra_args.filter((a, i, all) => a.startsWith('--oc_') || all[i - 1]?.startsWith('--oc_'));
  const mem = /--oc_mem_clock_offset\s+(\d+)/.exec(text)?.[1] ?? c.extra_args[c.extra_args.indexOf('--oc_mem_clock_offset') + 1];
  const cur = c.gpu_intensity || 24;
  const md =
    `**Diagnosis:** BzMiner crashed **${crashes} time${crashes > 1 ? 's' : ''}** with **CUDA error 700 (illegal memory access)** on the RTX 5080, each within a minute of starting. That error almost always means the GPU is unstable at its current settings — not a driver or pool problem.\n\n` +
    `- **Memory overclock:**${mem ? ` the miner launches with \`--oc_mem_clock_offset ${mem}\`, which` : ' the launch flags include an overclock that'} is past what this laptop's GDDR7 holds once it's hot (the last stats line shows the hotspot at 88°C).\n` +
    `- **Intensity:** it's at ${c.gpu_intensity ? cur : 'the default (≈24)'}; dropping to **16** costs ~4% hashrate but gives the memory controller headroom.\n` +
    `- The auto-restart gave up after ${Math.max(crashes, 5)} tries, so mining is stopped right now.\n\n` +
    `**Suggested fix:** reset the overclock and lower intensity, then restart. If it still crashes, update the NVIDIA driver.`;
  const props: Proposal[] = [
    // root cause first: the client shows the first safe proposal as the primary fix button
    ...(oc.length ? [registerProposal({ proposal_id: '', action: 'miner.set_config', title: 'Reset Overclock', args: { coin, extra_args: c.extra_args.filter((a) => !oc.includes(a)) }, reason: `Removes ${oc.filter((a) => a.startsWith('--')).join(', ')}`, dangerous: false, status: 'proposed', source: 'log-doctor', created_ms: Date.now() })] : []),
    ...(cur > 16 ? [registerProposal({ proposal_id: '', action: 'miner.set_config', title: 'Lower Intensity to 16', args: { coin, gpu_intensity: 16 }, reason: 'Less memory pressure; ~4% lower hashrate', dangerous: false, status: 'proposed', source: 'log-doctor', created_ms: Date.now() })] : []),
    registerProposal({ proposal_id: '', action: 'miner.restart', title: 'Restart miner', args: { coins: [coin] }, reason: 'Relaunch BzMiner with the new settings', dangerous: true, status: 'proposed', source: 'log-doctor', created_ms: Date.now() }),
  ];
  return sseStream(async function* (sig) {
    yield ['meta', { request_id: 'r' + Date.now(), model: 'gemini-3.8-flash-medium', feature: 'log_doctor', source: 'miner' }];
    await sleep(520, sig);
    const words = md.match(/\S+\s*/g) ?? [md];
    for (let i = 0; i < words.length; i += 2) {
      yield ['delta', { text: words.slice(i, i + 2).join('') }];
      await sleep(22 + Math.random() * 30, sig);
    }
    yield ['actions', props];
    yield ['done', { request_id: 'r' + Date.now(), text: md, model: 'gemini-3.8-flash-medium', latency_ms: 2400, warm: true, actions: props }];
  }, signal);
}

/** Per-coin config patch for AI fixes — backend gap: action `miner.set_config {coin, gpu_intensity?, extra_args?}`. */
function setCoinConfig(a: Body) {
  const id = String(a.coin ?? 'prl');
  if (!config.coins[id]) fail(404, `Unknown coin "${id}"`);
  const next = structuredClone(config);
  if (typeof a.gpu_intensity === 'number') next.coins[id].gpu_intensity = a.gpu_intensity;
  if (Array.isArray(a.extra_args)) next.coins[id].extra_args = (a.extra_args as unknown[]).map(String);
  return putConfig(next as unknown as Body);
}

/** `mock_miner=failed`: an overclock was applied and BzMiner keeps dying with CUDA 700. */
let crashed = false;
function crashLog() {
  if (crashed) return;
  crashed = true;
  const c = config.coins.prl;
  if (!c.extra_args.some((x) => x.startsWith('--oc_'))) c.extra_args = [...c.extra_args, '--oc_core_clock_offset', '150', '--oc_mem_clock_offset', '1500'];
  // 3 crash cycles spread over the last ~9 min (the supervisor gives up after 5 in 10 min)
  const t0 = now() - 565e3;
  pushLog('prl', 'config changed — restarting with new settings', 'stdout', t0);
  for (let k = 0; k < 3; k++) {
    const t = t0 + 2000 + k * 170e3;
    pushLog('prl', `launching bzminer -a pearl -p ${c.pool} --http_port ${c.api_port} ${c.extra_args.join(' ')}`, 'stdout', t);
    pushLog('prl', 'cuda: RTX 5080 Laptop GPU, 16303 MiB, compute 12.0, driver 581.42', 'stdout', t + 900);
    pushLog('prl', `stratum: connected to pearl.herominers.com:1190 (${c.worker})`, 'stdout', t + 2100);
    pushLog('prl', `new job #${(jobN++).toString(16)} from pearl.herominers.com:1190 diff 4.29G height ${jobN.toLocaleString('en-US')}`, 'stdout', t + 2600);
    pushLog('prl', `new job #${(jobN++).toString(16)} from pearl.herominers.com:1190 diff 4.29G height ${jobN.toLocaleString('en-US')}`, 'stdout', t + 9800);
    pushLog('prl', `gpu0 29.12 MH/s | 76°C hot 88°C | fan 58% | 124 W | 412 kH/W`, 'stdout', t + 12000);
    pushLog('prl', 'gpu0: CUDA error 700 (cudaErrorIllegalAddress): an illegal memory access was encountered', 'stderr', t + 17400);
    pushLog('prl', 'gpu0: kernel launch failed — device lost', 'stderr', t + 17500);
    pushLog('prl', 'bzminer exited with code 1', 'stderr', t + 17900);
    pushLog('prl', k < 2 ? `supervisor: restart ${k + 4}/5 in 10 s` : 'supervisor: 5 restarts in 10 min — giving up', 'stderr', t + 18200);
  }
}

// ------------------------------------------------------------------------------------------ benchmark + pool test (backend gaps)
// Agent-side sweep (Optimize page) over gpu_intensity AND gpu_oc (power limit / core lock / memory
// offset) so it keeps running while the phone is locked:
//   POST /miner/benchmark {coin, goal?, sweep?: [{gpu_intensity, power_limit_w, core_lock_mhz, mem_offset_mhz}]}
//     → {id}   GET /miner/benchmark → job   DELETE → cancel + restore
// Steps run on the agent's clock (quick timings here); the original intensity + gpu_oc are restored at the end.

interface BenchTune {
  gpu_intensity: number;
  power_limit_w: number | null;
  core_lock_mhz: number | null;
  mem_offset_mhz: number | null;
}
interface BenchJobPoint extends BenchTune {
  /** = gpu_intensity (older clients read this) */
  intensity: number;
  hashrate: number;
  temp_c: number;
  power_w: number;
  fan_pct: number | null;
  hotspot_c: number | null;
  throttled: boolean;
  samples: number;
}
interface BenchJob {
  id: string;
  state: 'running' | 'done' | 'error' | 'cancelled';
  coin: string;
  unit: string;
  goal: string | null;
  steps: BenchTune[];
  idx: number;
  stage: 'applying' | 'settling' | 'measuring' | 'restoring';
  stage_started_ms: number;
  stage_ends_ms: number;
  started_ms: number;
  finished_ms: number | null;
  baseline: BenchTune;
  perf_mode: string | null;
  power_limit_w: number | null;
  driver_version: string | null;
  points: BenchJobPoint[];
  error: string | null;
}
const BENCH_T = { applying: 2500, settling: 1500, measuring: 4000 };
const BENCH_STEP = BENCH_T.applying + BENCH_T.settling + BENCH_T.measuring;
let benchJob: BenchJob | null = null;
let benchTimer: ReturnType<typeof setInterval> | undefined;
const benchOc = (t: BenchTune): MinerGpuOc => ({ power_limit_w: t.power_limit_w, core_lock_mhz: t.core_lock_mhz, mem_offset_mhz: t.mem_offset_mhz });
const benchSame = (a: BenchTune, b: BenchTune) => a.gpu_intensity === b.gpu_intensity && a.power_limit_w === b.power_limit_w && a.core_lock_mhz === b.core_lock_mhz && a.mem_offset_mhz === b.mem_offset_mhz;
const benchLabel = (t: BenchTune) =>
  [t.power_limit_w ? `${t.power_limit_w} W cap` : 'default power', t.core_lock_mhz && `${t.core_lock_mhz} MHz`, t.mem_offset_mhz && `+${t.mem_offset_mhz} mem`, `intensity ${t.gpu_intensity || 'default'}`].filter(Boolean).join(' · ');
/** put a configuration on the GPU (intensity restarts the miner on a real agent; gpu_oc applies live) */
function benchSet(coin: string, t: BenchTune) {
  config.coins[coin].gpu_intensity = t.gpu_intensity;
  config.gpu_oc = benchOc(t);
}
const benchTuneOf = (raw: unknown): BenchTune => {
  const r = (raw ?? {}) as Partial<BenchTune>;
  const pl = Number(r.power_limit_w) || null;
  return { gpu_intensity: clamp(Math.round(Number(r.gpu_intensity) || 0), 0, 32), power_limit_w: pl && pl < GPU_TDP_W ? clamp(pl, GPU_MIN_PL_W, GPU_TDP_W) : null, core_lock_mhz: Number(r.core_lock_mhz) || null, mem_offset_mhz: Number(r.mem_offset_mhz) || null };
};

function benchSample(coin: string, t: BenchTune): BenchJobPoint {
  // measure with the step's intensity + gpu_oc in place (ocFactors() models the cap / lock / offset)
  const cc = config.coins[coin];
  const prev = cc.gpu_intensity;
  const prevOc = config.gpu_oc;
  benchSet(coin, t);
  const hs: number[] = [];
  const ps: number[] = [];
  for (let k = 0; k < 6; k++) {
    hs.push(coinHash(coin) ?? 0);
    ps.push(118 * gpuPower() + (Math.random() - 0.5) * 3 + config.extra_watts);
  }
  const temp = gpuTemp();
  cc.gpu_intensity = prev;
  config.gpu_oc = prevOc;
  return {
    ...t,
    intensity: t.gpu_intensity,
    hashrate: Math.round(hs.reduce((s, v) => s + v, 0) / hs.length),
    temp_c: round(temp + (Math.random() - 0.5), 1),
    power_w: Math.round(ps.reduce((s, v) => s + v, 0) / ps.length),
    fan_pct: Math.round(clamp((temp - 40) * 1.6, 0, 100)),
    hotspot_c: Math.round(temp + 11),
    throttled: temp >= config.thermal.gpu_reduce_c,
    samples: 6,
  };
}

function benchFinish(state: BenchJob['state'], error: string | null = null) {
  const j = benchJob;
  if (!j) return;
  clearInterval(benchTimer);
  benchSet(j.coin, j.baseline);
  Object.assign(j, { state, error, finished_ms: now(), stage: 'restoring', stage_started_ms: now(), stage_ends_ms: now() });
  pushLog(j.coin, state === 'done' ? `benchmark: finished ${j.points.length} steps — restored ${benchLabel(j.baseline)}` : `benchmark: ${state} — restored ${benchLabel(j.baseline)}`);
  publish('miner');
}

function benchTick() {
  const j = benchJob;
  if (!j || j.state !== 'running') return;
  if (RT[j.coin].phase !== 'mining' && RT[j.coin].phase !== 'starting') return benchFinish('error', `${META[j.coin].name} stopped during the benchmark`);
  const el = now() - j.started_ms;
  const step = Math.floor(el / BENCH_STEP);
  // record every step whose measurement window has closed
  while (j.points.length < Math.min(step, j.steps.length)) j.points.push(benchSample(j.coin, j.steps[j.points.length]));
  if (step >= j.steps.length) return benchFinish('done');
  const into = el - step * BENCH_STEP;
  const stage: BenchJob['stage'] = into < BENCH_T.applying ? 'applying' : into < BENCH_T.applying + BENCH_T.settling ? 'settling' : 'measuring';
  const t0 = j.started_ms + step * BENCH_STEP + (stage === 'applying' ? 0 : stage === 'settling' ? BENCH_T.applying : BENCH_T.applying + BENCH_T.settling);
  if (j.idx !== step || j.stage !== stage) {
    const cur: BenchTune = { gpu_intensity: config.coins[j.coin].gpu_intensity, ...(config.gpu_oc ?? { power_limit_w: null, core_lock_mhz: null, mem_offset_mhz: null }) };
    if (j.idx !== step || !benchSame(cur, j.steps[step])) {
      benchSet(j.coin, j.steps[step]);
      pushLog(j.coin, `benchmark: step ${step + 1}/${j.steps.length} — ${benchLabel(j.steps[step])}`);
    }
    Object.assign(j, { idx: step, stage, stage_started_ms: t0, stage_ends_ms: t0 + BENCH_T[stage] });
  }
}

function benchStart(b: Body): { id: string } {
  const coin = String(b.coin ?? 'prl');
  if (!config.coins[coin] || META[coin]?.device !== 'gpu') fail(400, 'The benchmark tunes GPU coins — pick a GPU coin');
  if (benchJob?.state === 'running') fail(409, 'A benchmark is already running');
  if (RT[coin].phase !== 'mining') fail(409, `${META[coin].name} isn't mining — start it first`);
  const baseline = benchTuneOf({ gpu_intensity: config.coins[coin].gpu_intensity, ...config.gpu_oc });
  // the client sends its sweep; otherwise: stock, memory offset, tightening power caps with a clock lock
  const steps: BenchTune[] = Array.isArray(b.sweep) && b.sweep.length
    ? (b.sweep as unknown[]).slice(0, 12).map(benchTuneOf)
    : [{}, { mem_offset_mhz: 1000 }, { power_limit_w: 105, mem_offset_mhz: 1000 }, { power_limit_w: 95, core_lock_mhz: 1950, mem_offset_mhz: 1000 }, { power_limit_w: 85, core_lock_mhz: 1800, mem_offset_mhz: 1000 }, { power_limit_w: 75, core_lock_mhz: 1650, mem_offset_mhz: 1000 }, { gpu_intensity: 18, power_limit_w: 70, core_lock_mhz: 1500, mem_offset_mhz: 1000 }].map(benchTuneOf);
  if (!steps.some((s) => benchSame(s, baseline))) steps.push(baseline);
  // demo/screenshot helper: start part-way through
  const skip = clamp(Number(b._demo_skip ?? 0) || 0, 0, steps.length - 1);
  const t = now() - skip * BENCH_STEP - (skip ? BENCH_T.applying + 600 : 0);
  benchJob = {
    id: `bench-${(t % 1e8).toString(36)}`,
    state: 'running',
    coin,
    unit: META[coin].unit,
    goal: typeof b.goal === 'string' ? b.goal : null,
    steps,
    idx: -1,
    stage: 'applying',
    stage_started_ms: t,
    stage_ends_ms: t + BENCH_T.applying,
    started_ms: t,
    finished_ms: null,
    baseline,
    perf_mode: S.perfMode ?? null,
    power_limit_w: 175,
    driver_version: GPU_DRIVER,
    points: [],
    error: null,
  };
  pushLog(coin, `benchmark: sweeping ${steps.length} configurations — power limit, clock lock, memory offset, intensity (agent-side)`);
  benchTick();
  clearInterval(benchTimer);
  benchTimer = setInterval(benchTick, 500);
  return { id: benchJob.id };
}

function benchGet() {
  benchTick();
  return benchJob ? structuredClone(benchJob) : { state: 'idle' };
}

function benchCancel() {
  if (benchJob?.state === 'running') benchFinish('cancelled');
  return { ok: true };
}

const KNOWN_POOLS = /(^|\.)(herominers\.com|2miners\.com|moneroocean\.stream|nanopool\.org|f2pool\.com|woolypooly\.com|kryptex\.network|hashvault\.pro|supportxmr\.com|k1pool\.com|pearlpool\.io)$/i;
async function poolTest(b: Body) {
  const url = String(b.url ?? '').trim();
  const m = /^stratum(?:\+(tcp|ssl|tls))?:\/\/([^\s:/]+):(\d{2,5})$/i.exec(url);
  if (!m) fail(400, 'Pool should look like stratum+tcp://host:port');
  const host = m![2].toLowerCase();
  const port = Number(m![3]);
  const lat = Math.round(24 + hr(host.length * 7 + port) * 70);
  if (!KNOWN_POOLS.test(host)) {
    await sleep(2400);
    return { ok: false, latency_ms: null, error: `No reply from ${host} — check the address and port` };
  }
  await sleep(250 + lat * 5);
  if (port < 1000) return { ok: false, latency_ms: lat, error: `${host} answered, but not on port ${port}` };
  return { ok: true, latency_ms: lat, tls: m![1] === 'ssl' || m![1] === 'tls', error: null };
}

(config.coins.prl as MinerConfig['coins'][string] & { backup_pool?: string }).backup_pool = 'stratum+tcp://de.pearl.herominers.com:1190';

// ------------------------------------------------------------------------------------------ exports

export const routes: MockRoute[] = [
  ['GET', /^\/miner$/, () => status()],
  ['POST', /^\/miner\/(start|stop|pause|resume)$/, (b, m) => cmd(m[1], coinsArg(b))],
  ['POST', /^\/miner\/coin\/([\w-]+)\/(start|stop|pause|resume)$/, (_b, m) => cmd(m[2], [m[1]])],
  ['POST', /^\/miner\/restart$/, (b) => restart(Array.isArray(b.coins) && b.coins.length ? (b.coins as string[]) : null)],
  ['POST', /^\/miner\/coin\/([\w-]+)\/restart$/, (_b, m) => restart([m[1]])],
  ['POST', /^\/miner\/override$/, (b) => override(b)],
  ['GET', /^\/miner\/history$/, (_b, _m, q) => history(q.get('range') ?? '1h')],
  ['GET', /^\/miner\/earnings$/, () => earnings()],
  // backend gap (Choose Coins sheet): recent auto_switch decisions
  ['GET', /^\/miner\/switches$/, () => switches()],
  // backend gaps (Earnings page): price history, legacy-import dry run
  ['GET', /^\/miner\/prices$/, (_b, _m, q) => earningsPrices(q.get('range') ?? '24h')],
  ['GET', /^\/miner\/import-legacy\/preview$/, () => legacyPreview(config.legacy.imported)],
  ['GET', /^\/miner\/config$/, () => structuredClone(config)],
  ['PUT', /^\/miner\/config$/, (b) => putConfig(b)],
  ['GET', /^\/miner\/log$/, (_b, _m, q) => {
    const n = Number(q.get('lines') ?? 200);
    const coin = q.get('coin');
    return { lines: LOG.filter((l) => !coin || l.coin === coin).slice(-n) };
  }],
  ['POST', /^\/miner\/import-legacy$/, (): MinerLegacyImport => {
    config.legacy.imported = true;
    return { found: true, coins: ['prl'], fields: 7, mining_seconds: 1204380, history_points: 6120 };
  }],
  // backend gap: installed games for the Miner Settings "Pause for apps" picker
  ['GET', /^\/apps\/installed$/, () => ({ apps: GAMES.map(([name, exe, source, bg, glyph, daysAgo]) => ({ id: `${source}:${exe}`, name, exe, source, icon_url: gameIcon(bg, glyph), last_played_ms: daysAgo == null ? null : now() - daysAgo * 86400e3 })) })],
  // backend gaps (Optimize + Miner Settings): agent-side benchmark, pool reachability test
  ['POST', /^\/miner\/benchmark$/, (b) => benchStart(b)],
  ['GET', /^\/miner\/benchmark$/, () => benchGet()],
  ['DELETE', /^\/miner\/benchmark$/, () => benchCancel()],
  ['POST', /^\/miner\/pool\/test$/, (b) => poolTest(b)],
];

// [name, exe, source, tile colour, glyph art (SVG, 64×64), last played (days ago)] — mock icon art only:
// flat emblem-style tiles so the picker reads like real store icons rather than letter monograms.
const GAMES: [string, string, 'steam' | 'xbox' | 'epic', string, string, number | null][] = [
  // golden intersecting rings
  ['ELDEN RING', 'eldenring.exe', 'steam', '#1f1b12', '<g fill="none" stroke="#d9b45a" stroke-width="2.6"><circle cx="32" cy="30" r="15"/><circle cx="32" cy="21" r="8"/><path d="M14 44c6-6 12-8 18-8s12 2 18 8"/><path d="M32 6v52"/></g>', 0.2],
  // orange crosshair on navy
  ['Counter-Strike 2', 'cs2.exe', 'steam', '#16202d', '<g fill="none" stroke="#f0a33a" stroke-width="3.2" stroke-linecap="round"><circle cx="32" cy="32" r="14"/><path d="M32 10v10M32 44v10M10 32h10M44 32h10"/></g><circle cx="32" cy="32" r="3" fill="#f0a33a"/>', 1],
  // glitch slashes on yellow
  ['Cyberpunk 2077', 'Cyberpunk2077.exe', 'steam', '#f3e600', '<path d="M12 40 30 14h10L22 40z" fill="#111"/><path d="M30 50 46 24h7L37 50z" fill="#00b7c7"/><rect x="10" y="46" width="18" height="3" fill="#111"/>', 6],
  // gold d20 on oxblood
  ["Baldur's Gate 3", 'bg3.exe', 'steam', '#4a1111', '<g fill="none" stroke="#e2b768" stroke-width="2.4" stroke-linejoin="round"><path d="M32 9 52 20v24L32 55 12 44V20z"/><path d="M32 18 44 40H20z"/><path d="M32 9v9M12 20l8 20M52 20l-8 20M20 40l-8 4M44 40l8 4M20 40l12 15 12-15"/></g>', 12],
  // hazard shield + chevron
  ['HELLDIVERS 2', 'helldivers2.exe', 'steam', '#141414', '<path d="M32 8 50 15v15c0 12-8 21-18 26-10-5-18-14-18-26V15z" fill="#f2c230"/><path d="M22 24l10 8 10-8v7l-10 8-10-8z" fill="#141414"/>', 3],
  // sun over a road
  ['Forza Horizon 5', 'ForzaHorizon5.exe', 'xbox', '#c2255c', '<circle cx="32" cy="26" r="11" fill="#ffd8a8"/><path d="M0 40h64v24H0z" fill="#7a1239"/><path d="M28 40h8l10 24H18z" fill="#fff" opacity=".9"/><path d="M31 44h2l1 6h-4z" fill="#7a1239"/>', 9],
  // ringed planet + star
  ['Starfield', 'Starfield.exe', 'xbox', '#0f1a2e', '<circle cx="30" cy="34" r="12" fill="#e9eef7"/><ellipse cx="30" cy="34" rx="21" ry="6" fill="none" stroke="#9fb4d8" stroke-width="2.2" transform="rotate(-18 30 34)"/><path d="M49 10l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="#fff"/>', 40],
  // lightning bolt
  ['Fortnite', 'FortniteClient-Win64-Shipping.exe', 'epic', '#4c2fc0', '<path d="M36 8 18 36h11l-3 20 20-30H35z" fill="#fff"/>', 2],
  // ball with a boost trail
  ['Rocket League', 'RocketLeague.exe', 'epic', '#0b5ed7', '<path d="M6 40l20-6v12z" fill="#ff8a3d"/><circle cx="38" cy="34" r="14" fill="#fff"/><path d="M38 20v28M24 34h28M28 24l20 20M48 24 28 44" stroke="#0b5ed7" stroke-width="1.6" opacity=".55"/>', null],
];
function gameIcon(bg: string, art: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><clipPath id="c"><rect width="64" height="64" rx="14"/></clipPath><g clip-path="url(#c)"><rect width="64" height="64" fill="${bg}"/>${art}</g></svg>`;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

// ---- Ask About My Miner (POST /ai/ask topic `miner`): a short state-aware answer that always ends
// with actionable proposals, like the real agent's `actions`. Other topics fall through.
let askBypass = false;
class MinerAskRe extends RegExp {
  [Symbol.match](s: string): RegExpMatchArray | null {
    return askBypass ? null : super[Symbol.match](s);
  }
}
function askForward(init: RequestInit): Promise<Response> {
  askBypass = true; // the mock's raw loop runs synchronously, so the flag only covers this call
  try {
    return transport().fetch('/api/v1/ai/ask', init);
  } finally {
    askBypass = false;
  }
}
const askProp = (action: string, title: string, args: Body, reason: string, dangerous = false): Proposal =>
  registerProposal({ proposal_id: '', action, title, args, reason, dangerous, status: 'proposed', source: 'ask', created_ms: Date.now() });

function minerAnswer(q: string): { text: string; actions: Proposal[] } {
  readScenario();
  const st = status();
  const p = st.coins.find((c) => c.id === 'prl') ?? st.coins[0];
  const cur = config.coins.prl.gpu_intensity || 24;
  const holdExe = /([\w.-]+\.exe)/i.exec(st.rules.hold_reason ?? '')?.[1] ?? null;
  const game = holdExe ? (GAMES.find((g) => g[1].toLowerCase() === holdExe.toLowerCase())?.[0] ?? holdExe) : null;
  if (p?.state === 'failed') {
    const c = config.coins.prl;
    const oc = c.extra_args.filter((a, i, all) => a.startsWith('--oc_') || all[i - 1]?.startsWith('--oc_'));
    return {
      text: `BzMiner crashed **${p.restarts} times** with a CUDA illegal memory access, so the supervisor stopped retrying. That almost always means the GPU is unstable at its current settings${oc.length ? ' — the memory overclock in the launch flags is the likely culprit' : ''}. Reset it, then restart; lowering intensity adds headroom if it still crashes.`,
      actions: [
        ...(oc.length ? [askProp('miner.set_config', 'Reset Overclock', { coin: 'prl', extra_args: c.extra_args.filter((a) => !oc.includes(a)) }, `Removes ${oc.filter((a) => a.startsWith('--')).join(', ')}`)] : []),
        ...(cur > 16 ? [askProp('miner.set_config', 'Lower Intensity to 16', { coin: 'prl', gpu_intensity: 16 }, 'Less memory pressure; ~4% lower hashrate')] : []),
        askProp('miner.restart', 'Restart Miner', { coins: ['prl'] }, 'Relaunch BzMiner with the current settings', true),
      ],
    };
  }
  if (st.rules.hold_reason && !st.rules.allowed) {
    const name = game ?? 'the game';
    const until = askProp('miner.override', `Mine Until ${name} Closes`, { until: 'app_exit' }, 'Ignores this rule once; it applies again next time');
    if (/gam|lower load|less load/i.test(q.split('\n')[0]))
      return {
        text: `Yes — at **intensity 12** the miner uses roughly 40% of the GPU, which most games won't notice at 60 fps. You'd earn about half the usual rate while ${name} runs. Lower the load first, then mine until the game closes.`,
        actions: [askProp('miner.set_config', 'Lower Intensity to 12', { coin: 'prl', gpu_intensity: 12 }, '~40% GPU load; about half the hashrate'), until],
      };
    return {
      text: `It's on hold because your rules pause mining while **${name}** is running, so the game gets the whole GPU. It resumes on its own as soon as ${name} closes — nothing is wrong. You can mine anyway for a while if you'd rather.`,
      actions: [askProp('miner.override', 'Mine Anyway for 1 Hour', { minutes: 60 }, 'The rule applies again after an hour'), until],
    };
  }
  if (p?.state === 'cooling' || st.thermal.state !== 'normal') {
    return {
      text: `The **thermal guard** paused mining because the GPU reached ${st.thermal_gpu.stop_c}°C; it resumes by itself below ${st.thermal_gpu.reduce_c - config.thermal.resume_margin_c}°C, usually within a minute. If it keeps happening, a lower intensity runs several degrees cooler for a small hashrate cost.`,
      actions: cur > 16 ? [askProp('miner.set_config', 'Lower Intensity to 16', { coin: 'prl', gpu_intensity: 16 }, '~6°C cooler; ~5% less hashrate')] : [askProp('miner.pause', 'Pause Until Cooler', {}, 'Stops the miner until you resume it')],
    };
  }
  if (p?.state === 'mining') {
    const next = Math.max(12, cur - 4);
    return {
      text: `Everything looks **healthy**: ${p.hashrate_text} with ${p.rejected} rejected of ${p.accepted} shares, and the GPU at ${st.gpu.temp_c}°C — under the ${st.thermal_gpu.reduce_c}°C guard. You're netting about **$${st.earnings.net_daily_usd.toFixed(2)}/day** after electricity. Dropping intensity a notch would run a few degrees cooler on hot afternoons.`,
      actions: next < cur ? [askProp('miner.set_config', `Lower Intensity to ${next}`, { coin: 'prl', gpu_intensity: next }, '~4°C cooler; ~5% less hashrate')] : [askProp('miner.restart', 'Restart Miner', { coins: ['prl'] }, 'Relaunch BzMiner', true)],
    };
  }
  return {
    text: `The miner is **${p?.state ?? 'stopped'}** and nothing is holding it. At current prices Pearl would earn about **$${st.earnings.daily_usd_estimate.toFixed(2)}/day** before ~$${st.earnings.electricity_daily_usd.toFixed(2)} of electricity — worth running while the PC is idle.`,
    actions: [askProp('miner.start', 'Start Mining', {}, 'Starts your saved coins')],
  };
}

const minerAsk: MockRaw = [
  'POST',
  new MinerAskRe('^/ai/ask$'),
  (b, init) => {
    if (String(b.topic ?? '') !== 'miner') return askForward(init);
    const { text, actions } = minerAnswer(String(b.question ?? b.prompt ?? ''));
    return sseStream(async function* (sig) {
      yield ['meta', { request_id: 'r' + Date.now(), model: 'gemini-3-flash', feature: 'ask', topic: 'miner' }];
      await sleep(480, sig);
      const words = text.match(/\S+\s*/g) ?? [text];
      for (let i = 0; i < words.length; i += 2) {
        yield ['delta', { text: words.slice(i, i + 2).join('') }];
        await sleep(24 + Math.random() * 32, sig);
      }
      yield ['actions', actions];
      yield ['done', { request_id: 'r' + Date.now(), text, model: 'gemini-3-flash', latency_ms: 1700, warm: true, actions }];
    }, init.signal);
  },
];

export const raw: MockRaw[] = [logDoctor, minerAsk];

export const topics = { miner: status };

export const actions: MockAction[] = [
  { id: 'miner.pause', title: 'Pause miner', args: null, dangerous: false, run: (a) => cmd('pause', coinsArg(a)) },
  { id: 'miner.resume', title: 'Resume miner', args: null, dangerous: true, run: (a) => cmd('resume', coinsArg(a)) },
  { id: 'miner.restart', title: 'Restart miner', args: { coins: 'string[]?' }, dangerous: true, run: (a) => restart(Array.isArray(a.coins) && a.coins.length ? (a.coins as string[]) : null) },
  { id: 'miner.set_config', title: 'Change coin settings', args: { coin: 'string', gpu_intensity: 'number?', extra_args: 'string[]?' }, dangerous: false, run: (a) => setCoinConfig(a) },
  { id: 'miner.set_coins', title: 'Choose coins to mine', args: { coins: 'string[]' }, dangerous: true, run: (a) => setCoins(Array.isArray(a.coins) ? (a.coins as string[]) : []) },
  // backend gap: the real API has no rule override yet (POST /miner/override {minutes?|until?:'app_exit'})
  { id: 'miner.override', title: 'Mine anyway', args: { minutes: 'number?', until: 'string?' }, dangerous: false, run: (a) => override(a) },
];

export const ask: Record<string, (b: Body) => string> = {
  miner: () => explain(),
  'miner.optimize': optimize,
  'miner.anomaly': anomaly,
};
