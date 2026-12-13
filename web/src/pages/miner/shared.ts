// Shared helpers for the Miner area: labels/tones, hashrate units, downsampling and the
// client-side hashrate-drop detector used by the tab root and History.

import type { MinerCoin, MinerHistoryPoint, MinerState, MinerStatus } from '$lib/types/miner';
import { timeOfDay, dayDate } from '$lib/core/format';

export type Tone = 'good' | 'warn' | 'bad' | 'cool' | 'accent' | 'neutral';

export const STATE_LABEL: Record<MinerState, string> = {
  mining: 'Mining',
  stopped: 'Stopped',
  paused: 'Paused',
  starting: 'Starting',
  stopping: 'Stopping',
  retrying: 'Retrying',
  cooling: 'Cooling Down',
  failed: 'Failed',
  unavailable: 'Unavailable',
  offline: 'Offline',
};

export function stateTone(s: MinerState | undefined): Tone {
  switch (s) {
    case 'mining':
      return 'good';
    case 'starting':
    case 'stopping':
      return 'accent';
    case 'paused':
    case 'retrying':
      return 'warn';
    case 'cooling':
      return 'cool';
    case 'failed':
      return 'bad';
    default:
      return 'neutral';
  }
}

/** A highlighted x-range on a chart (0..1 positions). */
export interface Band {
  f0: number;
  f1: number;
  tone: Tone;
  label?: string;
}

export const toneVar = (t: Tone) => (t === 'neutral' ? 'var(--label-3)' : `var(--${t})`);

/** Transitional states poll faster and animate. */
export const isBusy = (s: MinerState | undefined) => s === 'starting' || s === 'stopping';
export const isActive = (s: MinerState | undefined) => s === 'mining' || s === 'starting' || s === 'cooling' || s === 'retrying' || s === 'paused';

export const COIN_COLOR: Record<string, string> = { prl: 'var(--warn)' };
export const coinColor = (id: string) => COIN_COLOR[id] ?? 'var(--accent)';

const SI_PREFIXES: [number, string][] = [
  [1e30, 'Q'],
  [1e27, 'R'],
  [1e24, 'Y'],
  [1e21, 'Z'],
  [1e18, 'E'],
  [1e15, 'P'],
  [1e12, 'T'],
  [1e9, 'G'],
  [1e6, 'M'],
  [1e3, 'k'],
];

export function unitScale(unit: string | undefined): number {
  const u = (unit ?? 'H/s').trim();
  const c = u[0];
  for (const [s, p] of SI_PREFIXES) {
    if (c === p || (p === 'k' && c === 'K')) return s;
  }
  return 1;
}

/** "28.4" for 28.4e6 H/s in MH/s; adaptive decimals. */
/** One precision rule for every on-screen hashrate (hero orb, device tiles, coin rows), so a stat has one value. */
export const hashFmt = (v: number) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2));
export function hashNum(hs: number | null | undefined, unit: string): string {
  if (hs == null) return '–';
  return hashFmt(hs / unitScale(unit));
}
export const hashText = (hs: number | null | undefined, unit: string) => (hs == null ? '–' : `${hashNum(hs, unit)} ${unit}`);

/** Pick a nice unit for an arbitrary H/s value (pool-side and network numbers). */
export function autoHash(hs: number | null | undefined): string {
  if (hs == null || !Number.isFinite(hs)) return '–';
  const a = Math.abs(hs);
  for (const [s, p] of SI_PREFIXES) {
    if (a >= s) {
      const v = hs / s;
      return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${p}H/s`;
    }
  }
  return `${Math.round(hs)} H/s`;
}

/** Step a base display unit up to PH/s, EH/s, ... when a rate exceeds 1000x the floor unit. */
export function autoHashUnit(hs: number | null | undefined, minUnit = 'H/s'): string {
  const floor = unitScale(minUnit);
  if (hs == null || !Number.isFinite(hs) || Math.abs(hs) < floor * 1000) return minUnit;
  for (const [s, p] of SI_PREFIXES) {
    if (Math.abs(hs) >= s && s >= floor) return `${p}H/s`;
  }
  return minUnit;
}

/** Coin amounts: more decimals for small values. */
export function coinAmt(v: number | null | undefined, symbol = ''): string {
  if (v == null) return '–';
  const a = Math.abs(v);
  const d = a === 0 ? 0 : a < 0.01 ? 5 : a < 1 ? 3 : a < 100 ? 2 : 1;
  return `${v.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d })}${symbol ? ` ${symbol}` : ''}`;
}

export function primaryCoin(m: MinerStatus | undefined): MinerCoin | undefined {
  return m?.coins.find((c) => c.id === 'prl');
}

/** Launch stepper: 0 launching, 1 connecting, 2 waiting for first share, 3 mining. */
export function startStep(c: MinerCoin | undefined): number {
  if (!c) return 0;
  if (c.state === 'mining') return 3;
  if (c.pid == null && !c.external) return 0;
  if (c.connected !== true) return 1;
  if ((c.accepted ?? 0) === 0) return 2;
  return 3;
}

export const totalHash = (p: MinerHistoryPoint, coin?: string) =>
  coin ? (p.hashrate?.[coin] ?? 0) : Object.values(p.hashrate ?? {}).reduce((s, v) => s + (v ?? 0), 0);

/** Bucket-average down to at most `n` points (keeps zero runs as zeros). */
export function downsample<T>(items: T[], n: number, pick: (t: T) => number): { v: number; i: number }[] {
  if (items.length <= n) return items.map((t, i) => ({ v: pick(t), i }));
  const out: { v: number; i: number }[] = [];
  const size = items.length / n;
  for (let b = 0; b < n; b++) {
    const a = Math.floor(b * size);
    const z = Math.max(a + 1, Math.floor((b + 1) * size));
    let s = 0;
    for (let i = a; i < z; i++) s += pick(items[i]);
    out.push({ v: s / (z - a), i: Math.floor((a + z - 1) / 2) });
  }
  return out;
}

export function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export type AnomalyKind = 'thermal' | 'dip' | 'outage';
export interface Anomaly {
  /** index range into the points array (inclusive) */
  i0: number;
  i1: number;
  start: number;
  end: number;
  /** 0..1 — how far below the baseline at the worst point */
  depth: number;
  baseline: number;
  low: number;
  kind: AnomalyKind;
  gpuPeak: number | null;
  minutes: number;
}

/**
 * Hashrate-drop detector. A point is anomalous when it's below `threshold` × the median of the
 * previous healthy points (window ≈ 10 min for 30 s data, 1 h for 5-min data). Short zero runs
 * inside a mining session count as outages; long ones are just "stopped" and ignored.
 * Thermal attribution: the GPU peaked within 2 °C of the reduce threshold during the event.
 */
export function detectAnomalies(points: MinerHistoryPoint[], stepS: number, reduceC = 85, threshold = 0.82, coin?: string): Anomaly[] {
  const win = stepS <= 60 ? 20 : 12;
  const maxOutagePts = Math.max(2, Math.round(900 / stepS)); // ≤ 15 min of zeros = outage
  const healthy: number[] = [];
  const flagged: { i: number; depth: number; base: number; zero: boolean }[] = [];
  const hs = points.map((p) => totalHash(p, coin));
  for (let i = 0; i < hs.length; i++) {
    const v = hs[i];
    if (v <= 0) {
      // zero run: only an outage if short and mining resumes right after
      let j = i;
      while (j < hs.length && hs[j] <= 0) j++;
      const len = j - i;
      if (healthy.length >= 3 && len <= maxOutagePts && j < hs.length) {
        const base = median(healthy.slice(-win));
        for (let k = i; k < j; k++) flagged.push({ i: k, depth: 1, base, zero: true });
      } else healthy.length = 0; // a real stop: reset the baseline
      i = j - 1;
      continue;
    }
    if (healthy.length < 3) {
      healthy.push(v);
      continue;
    }
    const base = median(healthy.slice(-win));
    if (v < base * threshold) flagged.push({ i, depth: 1 - v / base, base, zero: false });
    else {
      healthy.push(v);
      if (healthy.length > 60) healthy.shift();
    }
  }
  // group with one-point tolerance
  const out: Anomaly[] = [];
  let cur: typeof flagged = [];
  const flush = () => {
    if (!cur.length) return;
    const i0 = cur[0].i;
    const i1 = cur[cur.length - 1].i;
    const depth = Math.max(...cur.map((f) => f.depth));
    const zero = cur.every((f) => f.zero);
    if (cur.length === 1 && depth < 0.3 && !zero) {
      cur = [];
      return;
    }
    let gpuPeak: number | null = null;
    for (let k = Math.max(0, i0 - 1); k <= Math.min(points.length - 1, i1 + 1); k++) {
      const g = points[k].gpu_temp_c;
      if (g != null && (gpuPeak == null || g > gpuPeak)) gpuPeak = g;
    }
    const base = cur[0].base;
    const kind: AnomalyKind = zero ? 'outage' : gpuPeak != null && gpuPeak >= reduceC - 2 ? 'thermal' : 'dip';
    const start = points[i0].ts;
    const end = points[i1].ts + stepS * 1000;
    out.push({ i0, i1, start, end, depth, baseline: base, low: base * (1 - depth), kind, gpuPeak, minutes: Math.max(1, Math.round((end - start) / 60000)) });
    cur = [];
  };
  for (const f of flagged) {
    if (cur.length && f.i - cur[cur.length - 1].i > 2) flush();
    cur.push(f);
  }
  flush();
  return out;
}

export const ANOMALY_LABEL: Record<AnomalyKind, string> = { thermal: 'Thermal Dip', dip: 'Hashrate Dip', outage: 'Brief Outage' };
export const ANOMALY_TONE: Record<AnomalyKind, Tone> = { thermal: 'warn', dip: 'warn', outage: 'bad' };

/** x-axis labels by span */
export function xLabeler(from: number, to: number) {
  const span = to - from;
  return (ts: number) => (span > 36 * 3600e3 ? dayDate(ts) : timeOfDay(ts));
}

/** Compact digest for AI context (keeps payloads small). */
export function digest(m: MinerStatus) {
  return {
    state: m.state,
    message: m.message,
    coins: m.coins.map((c) => ({
      id: c.id,
      state: c.state,
      hashrate: c.hashrate_text,
      accepted: c.accepted,
      rejected: c.rejected,
      pool: c.pool,
      latency_ms: c.latency_ms,
      power_w: c.power_w,
      efficiency: c.efficiency_text,
      uptime_s: c.uptime_s,
      restarts: c.restarts,
      error: c.error,
      external: c.external,
      est_daily_usd: c.est_daily_usd,
    })),
    gpu: m.gpu,
    cpu: m.cpu,
    thermal_gpu: m.thermal_gpu,
    thermal_cpu: m.thermal_cpu,
    rules: m.rules,
    earnings: {
      today_usd: m.earnings.today_usd,
      daily_usd: m.earnings.daily_usd_estimate,
      net_daily_usd: m.earnings.net_daily_usd,
      electricity_daily_usd: m.earnings.electricity_daily_usd,
      unpaid: m.earnings.unpaid,
      unpaid_usd: m.earnings.unpaid_usd,
    },
    total_mining_seconds: m.total_mining_seconds,
  };
}

/** "07:30" → minutes; and the inverse. */
export const hmToMin = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};
export const minToHm = (n: number) => `${String(Math.floor((((n % 1440) + 1440) % 1440) / 60)).padStart(2, '0')}:${String(((n % 60) + 60) % 60).padStart(2, '0')}`;

const DAY_NAMES: Record<string, string> = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export function daysText(days: string[]): string {
  if (!days.length || days.length === 7) return 'Every day';
  const set = new Set(days);
  if (set.size === 5 && ['mon', 'tue', 'wed', 'thu', 'fri'].every((d) => set.has(d))) return 'Weekdays';
  if (set.size === 2 && set.has('sat') && set.has('sun')) return 'Weekends';
  return DAYS.filter((d) => set.has(d))
    .map((d) => DAY_NAMES[d])
    .join(', ');
}

/** 12/24h-aware display of "HH:MM". */
export function hmText(s: string): string {
  const d = new Date();
  const [h, m] = s.split(':').map(Number);
  d.setHours(h || 0, m || 0, 0, 0);
  return timeOfDay(d.getTime());
}

// ------------------------------------------------------------------------------ coin & state copy

/** $/day for a coin: the live estimate, else the agent's idle projection (mock-only field today). */
export function dailyOf(c: MinerCoin): number | null {
  return c.est_daily_usd ?? (c as MinerCoin & { projected_daily_usd?: number | null }).projected_daily_usd ?? null;
}

/** "GPU" or "GPU · RandomX" — the algorithm only when it says something the coin name doesn't. */
export function deviceAlgo(c: MinerCoin): string {
  const dev = c.device.toUpperCase();
  const a = c.algo.toLowerCase();
  if (!a || a === c.name.toLowerCase() || a === c.id.toLowerCase()) return dev;
  const nice: Record<string, string> = { randomx: 'RandomX', ergo: 'Autolykos', kawpow: 'KawPow', etchash: 'Etchash' };
  return `${dev} · ${nice[a] ?? c.algo}`;
}

/** Glyph for why the rules hold the miner. */
export function holdIcon(reason: string | null | undefined): import('$lib/ui/icons').IconName {
  const r = (reason ?? '').toLowerCase();
  if (/profit/.test(r)) return 'coin';
  if (/game|\.exe|app|running/.test(r)) return 'gamepad';
  if (/battery|power|ac\b|plugged/.test(r)) return 'battery';
  if (/idle|using|active|input/.test(r)) return 'user';
  if (/gpu busy|gpu load/.test(r)) return 'gpu';
  return 'clock';
}

/** "Paused while eldenring.exe runs" from the agent's hold reason. */
export function holdText(reason: string | null | undefined): string {
  if (!reason) return 'Paused by your mining rules';
  if (/profit/i.test(reason)) return 'Paused while mining loses money';
  const exe = reason.match(/([\w.-]+\.exe)/i)?.[1];
  if (exe) return `Paused while ${exe} runs`;
  const r = reason.toLowerCase();
  if (r.includes('battery')) return 'Paused while on battery';
  if (r.startsWith('outside')) {
    const w = reason.match(/\(([^)]+)\)/)?.[1];
    return w ? `Paused outside mining hours · ${w}` : 'Paused outside mining hours';
  }
  if (r.includes('idle') || r.includes('using')) return 'Paused while you use the PC';
  return `Paused · ${reason}`;
}

/** A human headline for a crash, plus the raw line for the Details disclosure. */
export function failSummary(error: string | null | undefined, restarts: number): { title: string; hint: string } {
  const e = (error ?? '').toLowerCase();
  const n = restarts > 1 ? `${restarts} times` : restarts === 1 ? 'once' : 'repeatedly';
  if (/cuda|illegal memory|opencl|gpu fault|xid/.test(e)) return { title: `The GPU crashed ${n}`, hint: 'Often an unstable overclock or graphics driver.' };
  if (/pool|connect|timed out|dns|stratum/.test(e)) return { title: `Couldn't reach the pool ${restarts > 1 ? `after ${restarts} tries` : ''}`.trim(), hint: 'The pool or your connection may be down.' };
  if (/wallet|address|auth/.test(e)) return { title: 'The pool rejected the wallet', hint: 'Check the wallet address in Miner Settings.' };
  if (/not found|no such file|binary/.test(e)) return { title: "BzMiner couldn't start", hint: 'Check the BzMiner path in Miner Settings.' };
  return { title: `The miner stopped ${n}`, hint: 'The log has the details.' };
}

/** Join meta fragments with a spaced middle dot, skipping empty ones: joinMeta('3 rejected', '0.15%') → "3 rejected · 0.15%". */
export const joinMeta = (...parts: (string | number | null | undefined | false)[]) =>
  parts.filter((p) => p !== null && p !== undefined && p !== false && p !== '').join(' · ');
