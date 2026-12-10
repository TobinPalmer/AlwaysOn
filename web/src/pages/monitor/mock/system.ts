// Mock: System page extras.
//  - GET /system/static: the base PC plus where the agent runs (`os.runtime`, backend gap).
//  - GET /system/history: downsampled long-range history (the base mock only has the 2 s ring), with
//    disk and fan fields on every point.
//  - topic `system`: the base sample plus the fields the System page wants but the agent doesn't send
//    yet (backend gaps, see the report): NPU, per-core clocks + core clusters, NVENC/NVDEC load,
//    displays, SMART health (one drive needing attention), a removable drive, per-process GPU use. Spread over the base sample, so
//    every other page keeps working.
//  - `/ai/ask` text for `system` and `system.thermal` (the Sensors "Why is it hot?" action), plus
//    `askActions` proposals for it (merged by lib/mock/ext/monitor.ts).
// Helpers from $lib/mock/ext are only touched inside functions (ext.ts imports the monitor mock
// eagerly, so module-level use would hit the circular import).

import type { Body, MockRoute } from '$lib/mock/ext';
import * as X from '$lib/mock/ext';
import type { Proposal } from '$lib/types/ai';
import type { HistPoint } from '$lib/types/system';
import type { StaticX, SysX } from '../system/types';
import { S, system as baseSystem } from '$lib/mock/sim';
import { GB, rnd, round } from './shared';

type Pt = HistPoint & { disk_read: number; disk_write: number; fan_cpu?: number; fan_gpu?: number; npu?: number | null };

/** RTX 5080 Laptop GPU video memory, used by both the live sample and /system/static */
const VRAM = 16 * GB;

// Deterministic noise so the long-range chart doesn't reshuffle on every reload.
function noise(t: number, k: number) {
  const x = Math.sin(t * 12.9898 + k * 78.233) * 43758.5453;
  return x - Math.floor(x);
}
const smooth = (t: number, k: number, period: number) => {
  const a = Math.floor(t / period);
  const f = t / period - a;
  const e = f * f * (3 - 2 * f);
  return noise(a, k) * (1 - e) + noise(a + 1, k) * e;
};

const fanCpu = (t: number | null) => Math.round(clamp(((t ?? 40) - 40) * 110, 0, 6400));
const fanGpu = (t: number | null) => Math.round(clamp(((t ?? 40) - 40) * 120, 0, 6800));

/** A plausible minute-resolution sample for any time in the last week. */
function synth(ts: number): Pt {
  const d = new Date(ts);
  const h = d.getHours() + d.getMinutes() / 60;
  const m = ts / 60000;
  const night = h < 7.5 || h >= 23.5;
  const work = h >= 9 && h < 18.5;
  // The miner runs whenever the PC is idle (nights, and lunch) except a thermal pause around 04:10.
  const miner = (night || (h >= 12.5 && h < 13.4)) && !(h >= 4.1 && h < 4.17);
  const burst = smooth(m, 1, 9) > 0.78 ? 28 * smooth(m, 2, 3) : 0;
  const cpu = clamp((night ? 6 : work ? 18 : 11) + burst + smooth(m, 3, 4) * 8 + (miner ? 4 : 0), 2, 96);
  const gpu = miner ? 95 + smooth(m, 4, 3) * 4 : work ? 6 + smooth(m, 5, 6) * 14 : h >= 19 && h < 22 ? 30 + smooth(m, 6, 5) * 50 : 3;
  const cpuTemp = 44 + cpu * 0.42 + smooth(m, 7, 5) * 3 + (burst > 20 ? 18 : 0);
  const gpuTemp = miner ? 66 + smooth(m, 8, 7) * 6 + (h >= 4 && h < 4.1 ? 17 : 0) : 42 + gpu * 0.32;
  const rx = (miner ? 0.25e6 : 0.6e6) + (smooth(m, 9, 2) > 0.85 ? 30e6 * smooth(m, 10, 1) : 0) + (work ? 1.2e6 : 0);
  const tx = (miner ? 0.06e6 : 0.12e6) + (smooth(m, 11, 3) > 0.9 ? 6e6 : 0);
  // Docked at the 80% limit; one unplugged stretch each evening.
  const unplugged = h >= 19.25 && h < 20.6;
  const battery = unplugged ? 80 - (h - 19.25) * 30 : h >= 20.6 && h < 21.6 ? Math.min(S.chargeLimit, 39.5 + (h - 20.6) * 45) : S.chargeLimit;
  return {
    ts,
    cpu: round(cpu),
    mem: round(44 + (work ? 12 : 4) + smooth(m, 12, 30) * 8),
    cpu_temp: round(cpuTemp),
    gpu: Math.round(gpu),
    gpu_temp: Math.round(gpuTemp),
    gpu_power: Math.round(miner ? 68 + smooth(m, 13, 4) * 6 : 6 + gpu * 0.8),
    rx_bps: Math.round(rx),
    tx_bps: Math.round(tx),
    battery: round(battery),
    battery_w: unplugged ? -round(18 + smooth(m, 14, 3) * 9) : battery < S.chargeLimit ? round(62 + smooth(m, 15, 2) * 8) : 0,
    // bursts ease in and out (a hard threshold drew vertical walls that read as glitches)
    disk_read: Math.round(ramp(smooth(m, 16, 2), 0.78, 0.86) * 180e6 * smooth(m, 17, 1) + 0.4e6 + smooth(m, 18, 1) * 2e6),
    disk_write: Math.round(ramp(smooth(m, 19, 3), 0.83, 0.9) * 90e6 * smooth(m, 20, 1) + 0.2e6 + smooth(m, 21, 1) * 1.2e6),
    fan_cpu: fanCpu(cpuTemp),
    fan_gpu: fanGpu(gpuTemp),
    // NPU: near idle, with Studio Effects bursts during work calls
    npu: round(2 + (work && smooth(m, 22, 6) > 0.8 ? 24 * smooth(m, 23, 2) : smooth(m, 24, 3) * 2)),
  };
}

/** 0 below a, 1 above b, smoothstep between. */
function ramp(v: number, a: number, b: number) {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

function clamp(v: number, a: number, b: number) {
  return Math.max(a, Math.min(b, v));
}

/** The live 2 s ring, with disk/fan fields filled in (the base ring doesn't carry them). */
function ringPoint(p: HistPoint): Pt {
  const x = p as Partial<Pt>;
  const s = synth(p.ts);
  return { ...p, disk_read: x.disk_read ?? s.disk_read, disk_write: x.disk_write ?? s.disk_write, fan_cpu: fanCpu(p.cpu_temp), fan_gpu: fanGpu(p.gpu_temp), npu: x.npu ?? s.npu };
}

/** GET /system/history?points=&since=&window_ms= — the agent's contract (window ≤ 24 h). The mock also
 *  serves up to 7 d so the Battery page can show its weekly view (backend gap, see the report). */
function history(q: URLSearchParams) {
  const points = clamp(Number(q.get('points') ?? 150) || 150, 1, 1500);
  const windowMs = clamp(Number(q.get('window_ms') ?? 600000) || 600000, 10000, 7 * 86400e3);
  const since = Number(q.get('since') ?? 0) || 0;
  const now = Date.now();
  const from = Math.max(now - windowMs, since);
  if (windowMs <= 600000) {
    const ring = S.history.filter((p) => p.ts > from).map(ringPoint);
    const step = Math.max(1, Math.ceil(ring.length / points));
    const out: Pt[] = [];
    for (let i = 0; i < ring.length; i += step) {
      const g = ring.slice(i, i + step);
      const avg = (k: keyof Pt) => {
        const v = g.map((p) => p[k]).filter((x): x is number => typeof x === 'number');
        return v.length ? round(v.reduce((a, b) => a + b, 0) / v.length) : null;
      };
      out.push({ ...g.at(-1)!, cpu: avg('cpu') ?? 0, mem: avg('mem') ?? 0, gpu: avg('gpu'), cpu_temp: avg('cpu_temp'), gpu_temp: avg('gpu_temp'), npu: avg('npu') });
    }
    return { window_ms: windowMs, interval_ms: 2000 * step, points: out };
  }
  const interval = Math.max(60000, Math.ceil((now - from) / points / 60000) * 60000);
  const out: Pt[] = [];
  for (let t = from - (from % interval) + interval; t <= now - interval; t += interval) out.push(synth(t));
  // End on the live values so the chart meets the "now" sample.
  const live = S.history.at(-1);
  if (live) out.push({ ...synth(now), ...ringPoint(live), ts: now });
  return { window_ms: windowMs, interval_ms: interval, points: out };
}

/** GET /system/static: the base mock's PC plus `os.runtime` (backend gap): the agent on this Windows
 *  PC runs inside WSL 2, which the About card shows as its own row instead of "Windows … (WSL)". */
function systemStatic(): StaticX {
  return {
    hostname: 'ZEPHYRUS-G16',
    os: { family: 'windows', name: 'Windows 11 Pro', version: '24H2', build: '26100.2605', kernel: null, arch: 'x86_64', wsl: true, runtime: { kind: 'wsl', wsl_version: 2, distro: 'Ubuntu 24.04' } },
    machine: { vendor: 'ASUS', model: 'ROG Zephyrus G16', family: 'GU605MI', bios: 'GU605MI.312' },
    cpu: { name: 'AMD Ryzen AI 9 HX 370', vendor: 'AuthenticAMD', cores: 12, threads: 24 },
    memory: { total: 32 * GB, swap_total: 8 * GB },
    gpus: [{ name: 'NVIDIA GeForce RTX 5080 Laptop GPU', vram: VRAM, vendor: 'nvidia', source: 'nvml' }],
    boot_time_ms: Date.now() - 3 * 86400e3 - 4 * 3600e3,
    agent_pid: 18244,
  };
}

export const routes: MockRoute[] = [
  ['GET', /^\/system\/history$/, (_b, _m, q) => history(q)],
  ['GET', /^\/system\/static$/, () => systemStatic()],
];

// ------------------------------------------------------------------ topic `system` (extended)

const P_THREADS = 8; // 4 × Zen 5 (SMT) → threads 0-7; 8 × Zen 5c → threads 8-23
const load = { per: [] as number[], npu: 2, npuTarget: 2, enc: 11, dec: 2 };

function walk(v: number, target: number, lo: number, hi: number, jitter: number, pull = 0.3) {
  return clamp(v + (target - v) * pull + rnd(-jitter, jitter), lo, hi);
}

/** Per-thread load whose mean is the package usage (the base sim's isn't), P-cores busier. */
function perCore(usage: number, n: number): number[] {
  if (load.per.length !== n) load.per = Array.from({ length: n }, () => usage);
  const raw = load.per.map((v, i) => walk(v, usage * (i < P_THREADS ? 1.7 : 0.65) + (i % 2 ? -3 : 3), 0, 100, 7, 0.45));
  load.per = raw;
  const mean = raw.reduce((a, b) => a + b, 0) / n || 1;
  const k = usage / mean;
  return raw.map((v) => round(clamp(v * k, 0, 100)));
}

function step() {
  // NPU: mostly idle; Windows Studio Effects / Recall bursts now and then.
  if (Math.random() < 0.05) load.npuTarget = rnd(18, 46);
  else load.npuTarget += (2 - load.npuTarget) * 0.2;
  load.npu = walk(load.npu, load.npuTarget, 0, 100, 1.5, 0.4);
  // NVENC: the agent's own screen stream + the replay buffer; NVDEC: a video in Chrome.
  load.enc = walk(load.enc, 11, 4, 40, 2);
  load.dec = walk(load.dec, 3, 0, 30, 1.2);
}


export const topics = {
  system: (): SysX => {
    step();
    const b = baseSystem();
    const per = perCore(b.cpu.usage, b.cpu.per_core.length || 24);
    const mhz = per.map((v, i) => Math.round(i < P_THREADS ? 2000 + v * 31 : 1600 + v * 17));
    // Per-drive rates are split from the same synthetic curve the history uses, so the live point
    // meets the chart (no spike at "now") and the drives add up to `disk_io`. Big reads are a copy off
    // the T7; everyday traffic is mostly C:.
    const sy = synth(Date.now());
    const copy = sy.disk_read > 12e6;
    const rd = { C: copy ? 0.1 : 0.84, D: copy ? 0.04 : 0.16, E: copy ? 0.86 : 0 };
    const wr = { C: 0.88, D: 0.12, E: 0 };
    const share = (m: string) => (m.startsWith('C') ? 'C' : m.startsWith('D') ? 'D' : 'E') as 'C' | 'D' | 'E';
    const disks: SysX['disks'] = [
      ...b.disks.map((d) => ({
        ...d,
        read_bytes_s: Math.round(sy.disk_read * rd[share(d.mount)]),
        write_bytes_s: Math.round(sy.disk_write * wr[share(d.mount)]),
        smart:
          d.mount.startsWith('C')
            ? { status: 'healthy' as const, wear_pct: 3, temp_c: 41, power_on_hours: 2140, model: 'Samsung PM9A1 1TB', interface: 'NVMe', written_bytes: 18.4 * 1024 ** 4, spare_pct: 100, reallocated: 0, unsafe_shutdowns: 23 }
            : // the games drive: SMART's own verdict still passes, but media errors and wear say otherwise
              { status: 'healthy' as const, wear_pct: 84, temp_c: 44, power_on_hours: 19820, model: 'Samsung 970 EVO Plus 2TB', interface: 'NVMe', written_bytes: 1006 * 1024 ** 4, spare_pct: 71, reallocated: 12, unsafe_shutdowns: 148 },
      })),
      { name: 'T7 Shield', mount: 'E:\\', used: 388 * GB, total: 931 * GB, fs: 'exFAT', removable: true, read_bytes_s: Math.round(sy.disk_read * rd.E), write_bytes_s: 0, smart: null },
    ];
    const io = disks.reduce((a, d) => ({ read_bytes_s: a.read_bytes_s + (d.read_bytes_s ?? 0), write_bytes_s: a.write_bytes_s + (d.write_bytes_s ?? 0) }), { read_bytes_s: 0, write_bytes_s: 0 });
    const g = b.gpu[0];
    const gpuTop = [
      ...(S.minerOn ? [{ pid: 4120, name: 'bzminer', gpu: round(Math.max(0, (g?.usage ?? 0) - 6)), vram: 5.2 * GB }] : []),
      { pid: 2210, name: 'alwayson-agent', gpu: round(load.enc * 0.35), vram: 0.21 * GB },
      { pid: 7724, name: 'chrome', gpu: round(2 + load.dec * 0.4), vram: 0.42 * GB },
      { pid: 1488, name: 'dwm', gpu: 1.1, vram: 0.18 * GB },
    ];
    return {
      ...b,
      cpu: {
        ...b.cpu,
        per_core: per,
        per_core_mhz: mhz,
        clusters: [
          { name: 'Zen 5', kind: 'performance', cores: 4, threads: Array.from({ length: P_THREADS }, (_, i) => i), max_mhz: 5100 },
          { name: 'Zen 5c', kind: 'efficiency', cores: 8, threads: Array.from({ length: per.length - P_THREADS }, (_, i) => i + P_THREADS), max_mhz: 3300 },
        ],
        power_w: round(8 + b.cpu.usage * 0.55),
      },
      npu: { name: 'AMD XDNA 2', usage: round(load.npu), clock_mhz: load.npu > 4 ? 1800 : 400, power_w: round(0.3 + load.npu * 0.07), tops: 50 },
      // the RTX 5080 Laptop GPU has 16 GB (the base sim says 8); same figure as /system/static
      gpu: b.gpu.map((x) => ({ ...x, mem_total: VRAM, encoder_pct: Math.round(load.enc), decoder_pct: Math.round(load.dec) })),
      displays: [
        { name: 'Built-in display', internal: true, width: 2560, height: 1600, refresh_hz: 240, max_refresh_hz: 240, hdr: false, vrr: 'gsync', gpu: S.gpuMode === 'ultimate' ? 'dgpu' : 'igpu' },
        { name: 'LG UltraGear 27GP850', internal: false, width: 2560, height: 1440, refresh_hz: 165, max_refresh_hz: 180, hdr: true, vrr: 'gsync', gpu: S.gpuMode === 'eco' ? 'igpu' : 'dgpu' },
      ],
      disks,
      disk_io: io,
      top: { ...b.top, gpu: gpuTop },
    };
  },
};

// ------------------------------------------------------------------ AI

interface ThermalData {
  symptom?: 'loud' | 'hot';
  cpu_temp_c?: number | null;
  gpu_temp_c?: number | null;
  gpu_usage?: number | null;
  cpu_usage?: number | null;
  fans_rpm?: Record<string, number>;
  miner?: { state: string } | null;
  perf_mode?: string | null;
}

/** "Why is it loud / hot?": written from the exact readings the sheet sent (and shows), never from
 *  the live sim, so the answer quotes the same numbers as the reading strip above it. */
function thermalText(body: Body): string {
  const d = (body.data ?? {}) as ThermalData;
  const loud = d.symptom === 'loud' || /loud/i.test(String(body.question ?? ''));
  const cpu = d.cpu_temp_c ?? Math.round(S.cpuTemp);
  const gpu = d.gpu_temp_c ?? Math.round(S.gpuTemp);
  const load = d.gpu_usage ?? Math.round(S.gpu);
  const mining = d.miner ? d.miner.state === 'mining' : S.minerOn;
  const fans = Object.entries(d.fans_rpm ?? {}).sort((a, b) => b[1] - a[1]);
  const [fanName, fanRpm] = fans[0] ?? ['GPU', fanGpu(gpu)];
  const other = fans[1];
  const rpm = (n: number) => `${n.toLocaleString()} rpm`;
  const perf = d.perf_mode ?? S.perfMode;
  const mode = perf === 'silent' ? 'You are already in Silent mode, so the fans are capped.' : `You're in **${perf[0].toUpperCase() + perf.slice(1)}** mode, which lets the fans ramp up early.`;
  const fix = mining
    ? 'Pausing the miner drops the GPU about 25°C within a couple of minutes. Switching to Silent keeps it mining but caps the fans, costing roughly 8% hashrate.'
    : 'If it still sounds loud, Silent mode caps the fans at the cost of a little peak performance.';
  if (loud) {
    const src = fanName === 'GPU' ? (mining ? `the miner, which keeps the RTX 5080 at ${load}% load` : `the RTX 5080 at ${load}% load`) : `the CPU at ${d.cpu_usage ?? Math.round(S.cpu)}% load`;
    const lead = `**The ${fanName} fan is what you hear.** It's spinning at ${rpm(fanRpm)} to cool ${src}${other ? `; the ${other[0]} fan is quieter at ${rpm(other[1])}` : ''}.`;
    const temps = `Temperatures are fine — CPU ${cpu}°C, GPU ${gpu}°C, both well below the 80°C warm mark. The fans are working hard to keep it that way, so this is noise, not heat.`;
    return `${lead}\n\n${temps} ${mode}\n\n${fix}`;
  }
  const lead = mining
    ? `**The miner is the main source of heat.** It keeps the RTX 5080 near ${load}% load and ${gpu}°C, which spins the ${fanName} fan to ${rpm(fanRpm)}.`
    : `**Nothing heavy is running.** The GPU is at ${gpu}°C and ${load}% load.`;
  const cpuLine =
    cpu >= 80
      ? `The CPU is also warm at ${cpu}°C — a short burst from Code and Chrome, which usually settles within a minute.`
      : `The CPU is fine at ${cpu}°C; the shared heat pipe just carries some of the GPU's heat over.`;
  return `${lead}\n\n${cpuLine} ${mode}\n\n${Math.max(cpu, gpu) >= 90 ? 'Temperatures are at the throttle point, so act now. ' : ''}${fix}`;
}

export const ask: Record<string, (body: Body) => string> = {
  system: () =>
    `Your PC is **comfortably loaded**. CPU sits at ${Math.round(S.cpu)}% and ${Math.round(S.cpuTemp)}°C, well below the 95°C throttle point. The GPU is ${S.minerOn ? `pinned near ${Math.round(S.gpu)}% because the miner is running — that's expected` : 'idle'}, at ${Math.round(S.gpuTemp)}°C.\n\nMemory is ${Math.round(S.mem * 100)}% used with plenty available, and the C: drive has about 340 GB free. Nothing needs your attention.`,
  'system.thermal': (body) => thermalText(body),
};

/** Proposals for /ai/ask by topic prefix (merged by lib/mock/ext/monitor.ts; see the shared-issue note there). */
export const askActions: Record<string, (body: Body) => Proposal[]> = {
  'system.thermal': (body) => {
    const out: Proposal[] = [];
    const add = (action: string, title: string, args: Record<string, unknown>, reason: string, dangerous = false) =>
      out.push(X.registerProposal({ proposal_id: '', action, title, args, reason, dangerous, status: 'proposed', source: 'ask', created_ms: Date.now() }));
    if (S.minerOn) add('miner.pause', 'Pause Miner', {}, 'Cools the GPU by about 25°C and quiets its fan.');
    if (S.perfMode !== 'silent') add('perf.set_mode', 'Switch to Silent', { mode: 'silent' }, 'Caps fan speed; slightly lower peak performance.');
    const top = ((body.data as { top?: { pid: number; name: string; cpu: number }[] } | null)?.top ?? []).find((p) => p.name !== 'bzminer' && p.cpu >= 2);
    if (top) add('process.kill', `End ${top.name.replace(/\.exe$/i, '')}`, { pid: top.pid }, `Using ${top.cpu.toFixed(0)}% CPU right now.`, true);
    return out;
  },
};
