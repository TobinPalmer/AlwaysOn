// AI context for the Control tab's "Explain" actions: a compact snapshot of live telemetry so
// /ai/ask can answer "Why is the fan loud?" from real numbers (temps, fan RPM, top processes,
// performance mode, boost, miner).
import type { AskContext } from '$lib/core/ai';
import type { PerfState, SystemSample } from '$lib/types/system';
import type { MinerStatus } from '$lib/types/miner';

export interface FanSnapshot {
  perf_mode: string | null;
  fan_boost: boolean;
  custom_curve: boolean;
  fans: { name: string; rpm: number }[];
  cpu: { usage_pct: number; temp_c: number | null } | null;
  gpu: { name: string; usage_pct: number | null; temp_c: number | null; power_w: number | null } | null;
  top_cpu: { name: string; cpu_pct: number }[];
  miner: { state: string; hashrate: string | null } | null;
}

export function fanSnapshot(sys: SystemSample | undefined, perf: PerfState | undefined, boosting: boolean, miner: MinerStatus | undefined): FanSnapshot {
  const g = sys?.gpu?.[0];
  return {
    perf_mode: perf?.mode ?? null,
    fan_boost: boosting,
    custom_curve: !!(perf?.curves?.cpu.custom || perf?.curves?.gpu.custom),
    fans: (sys?.fans ?? []).map((f) => ({ name: f.name, rpm: f.rpm })),
    cpu: sys ? { usage_pct: Math.round(sys.cpu.usage), temp_c: sys.cpu.temp_c } : null,
    gpu: g ? { name: g.name, usage_pct: g.usage ?? null, temp_c: g.temp_c ?? null, power_w: g.power_w ?? null } : null,
    top_cpu: (sys?.top.cpu ?? []).slice(0, 5).map((p) => ({ name: p.name, cpu_pct: Math.round(p.cpu * 10) / 10 })),
    miner: miner ? { state: miner.state, hashrate: miner.coins.find((c) => c.running)?.hashrate_text ?? null } : null,
  };
}

export const fanContext = (snap: FanSnapshot): AskContext => ({ topic: 'fans.control', title: 'Fans', data: snap });
export const perfContext = (snap: FanSnapshot): AskContext => ({ topic: 'perf.control', title: 'Performance', data: snap });
