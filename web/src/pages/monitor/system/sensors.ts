// Sensors on the System page: one model shared by the list rows and their detail sheets.

import { bytes } from '$lib/core/format';
import type { IconName } from '$lib/ui/icons';
import { LIMITS, tone, type Tone } from './metrics';
import { friendlyName } from '../processes/signatures';
import type { HistP, SysX } from './types';

export interface Sensor {
  id: string;
  title: string;
  sub?: string;
  kind: 'temp' | 'fan' | 'power' | 'volt';
  value: number | null;
  /** formatted value */
  text: string;
  unit: string;
  tone: Tone;
  /** [warm, hot] for temperature sensors */
  limits?: readonly [number, number];
  icon: IconName;
  /** seconds per fan turn */
  spin?: number;
  /** field in /system/history that carries this sensor (range-aware chart), else the local buffer */
  hist?: keyof HistP;
  /** hub metric path for an automation trigger */
  path?: string;
  /** shown up front (fans); the rest repeat the hero and cards and sit under "All sensors" */
  primary?: boolean;
}

const fmtW = (w: number) => `${w.toFixed(w < 10 ? 1 : 0)} W`;

export function sensorsOf(s: SysX | undefined): Sensor[] {
  if (!s) return [];
  const out: Sensor[] = [];
  const temp = (id: string, title: string, icon: IconName, v: number, limits: readonly [number, number], extra: Partial<Sensor> = {}) =>
    out.push({ id, title, kind: 'temp', value: v, text: `${Math.round(v)}°`, unit: '°C', tone: tone(v, limits[0], limits[1]), limits, icon, ...extra });
  if (s.cpu.temp_c != null) temp('cpu-t', 'CPU package', 'cpu', s.cpu.temp_c, LIMITS.cpu, { hist: 'cpu_temp', path: 'system.cpu.temp_c' });
  s.gpu.forEach((g, i) => {
    if (g.temp_c != null) temp(`gpu-t-${g.index}`, s.gpu.length > 1 ? `GPU ${g.index + 1}` : 'GPU core', 'gpu', g.temp_c, LIMITS.gpu, { hist: i === 0 ? 'gpu_temp' : undefined, path: `system.gpu.${i}.temp_c` });
  });
  s.disks.forEach((d, i) => {
    const t = d.smart?.temp_c;
    if (t != null) temp(`ssd-t-${i}`, `${d.mount.replace(/\\$/, '')} SSD`, 'disk', t, LIMITS.ssd, { sub: d.smart?.model ?? undefined });
  });
  if (s.battery?.temp_c != null) temp('bat-t', 'Battery', 'battery', s.battery.temp_c, LIMITS.battery, { path: 'system.battery.temp_c' });
  s.fans.forEach((f) => {
    const key = f.name.toLowerCase();
    out.push({
      id: `fan-${key}`,
      title: `${f.name} fan`,
      kind: 'fan',
      value: f.rpm,
      text: f.rpm > 0 ? `${f.rpm.toLocaleString()} rpm` : 'Off',
      unit: 'rpm',
      tone: 'normal',
      icon: 'fan',
      primary: true,
      // one turn takes 2400/rpm s (∝ 1/rpm), clamped to 0.25–3 s and quantised to 0.05 s so the
      // CSS duration (which restarts the turn when it changes) only moves on a real speed change
      spin: f.rpm > 0 ? Math.round(Math.max(0.25, Math.min(3, 2400 / f.rpm)) * 20) / 20 : 0,
      hist: key === 'cpu' ? 'fan_cpu' : key === 'gpu' ? 'fan_gpu' : undefined,
    });
  });
  if (s.cpu.power_w != null) out.push({ id: 'cpu-p', title: 'CPU power', kind: 'power', value: s.cpu.power_w, text: fmtW(s.cpu.power_w), unit: 'W', tone: 'normal', icon: 'cpu' });
  s.gpu.forEach((g, i) => {
    if (g.power_w != null)
      out.push({
        id: `gpu-p-${g.index}`,
        title: 'GPU power',
        sub: g.power_limit_w ? `Limit ${Math.round(g.power_limit_w)} W` : undefined,
        kind: 'power',
        value: g.power_w,
        text: fmtW(g.power_w),
        unit: 'W',
        tone: g.power_limit_w && g.power_w / g.power_limit_w > 0.95 ? 'warm' : 'normal',
        icon: 'gpu',
        hist: i === 0 ? 'gpu_power' : undefined,
      });
  });
  if (s.npu?.power_w != null) out.push({ id: 'npu-p', title: 'NPU power', kind: 'power', value: s.npu.power_w, text: fmtW(s.npu.power_w), unit: 'W', tone: 'normal', icon: 'sparkle' });
  if (s.battery?.power_w != null && s.battery.power_w > 0)
    out.push({ id: 'bat-p', title: s.battery.state === 'charging' ? 'Charging rate' : 'Battery drain', kind: 'power', value: s.battery.power_w, text: fmtW(s.battery.power_w), unit: 'W', tone: 'normal', icon: s.battery.state === 'charging' ? 'battery-charging' : 'battery' });
  if (s.battery?.voltage_v != null) out.push({ id: 'bat-v', title: 'Battery voltage', kind: 'volt', value: s.battery.voltage_v, text: `${s.battery.voltage_v.toFixed(2)} V`, unit: 'V', tone: 'normal', icon: 'bolt' });
  return out;
}

/** Fans above this while every temperature is below the warm threshold: the PC is loud, not hot. */
export const LOUD_RPM = 3000;

export interface Symptom {
  kind: 'loud' | 'hot';
  question: string;
  /** loudest fan */
  fan: { name: string; rpm: number } | null;
  /** hottest of CPU / GPU */
  hottest: { name: 'CPU' | 'GPU'; temp: number } | null;
}

/** Name the actual symptom: fans spinning hard at moderate temperatures read as "loud", else "hot". */
export function symptomOf(s: SysX | undefined): Symptom {
  if (!s) return { kind: 'hot', question: 'Why is it hot?', fan: null, hottest: null };
  const fan = s.fans.length ? s.fans.reduce((a, b) => (b.rpm > a.rpm ? b : a)) : null;
  const ct = s.cpu.temp_c;
  const gt = s.gpu[0]?.temp_c ?? null;
  const hottest = ct == null && gt == null ? null : (gt ?? -1) > (ct ?? -1) ? { name: 'GPU' as const, temp: Math.round(gt!) } : { name: 'CPU' as const, temp: Math.round(ct!) };
  const cpuOk = ct == null || ct < LIMITS.cpu[0];
  const gpuOk = gt == null || gt < LIMITS.gpu[0];
  const loud = !!fan && fan.rpm >= LOUD_RPM && cpuOk && gpuOk;
  return { kind: loud ? 'loud' : 'hot', question: loud ? 'Why is it loud?' : 'Why is it hot?', fan: fan ? { name: fan.name, rpm: fan.rpm } : null, hottest };
}

/** Short summary for the AI: temps and fans, rounded exactly as the sheet shows them. */
export function thermalSummary(s: SysX) {
  const r = (v: number | null | undefined) => (v == null ? null : Math.round(v));
  return {
    cpu_temp_c: r(s.cpu.temp_c),
    gpu_temp_c: r(s.gpu[0]?.temp_c),
    gpu_usage: r(s.gpu[0]?.usage),
    gpu_power_w: r(s.gpu[0]?.power_w),
    fans_rpm: Object.fromEntries(s.fans.map((f) => [f.name, Math.round(f.rpm)])),
    cpu_usage: Math.round(s.cpu.usage),
    top: s.top.cpu.slice(0, 5).map((p) => ({ pid: p.pid, name: p.name, app: friendlyName(p.name, { short: true }), cpu: p.cpu, mem: bytes(p.mem, 1) })),
    top_gpu: (s.top.gpu ?? []).slice(0, 3).map((p) => ({ pid: p.pid, name: p.name, app: friendlyName(p.name, { short: true }), gpu: p.gpu })),
  };
}
