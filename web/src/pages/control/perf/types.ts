// Client-side shapes for Performance features the agent doesn't expose yet (mocked in
// pages/control/mock/perf.ts and listed as backend gaps). Kept local so lib/types stays the
// contract of what the Rust side actually serves today.
import type { CurvePoint, FanId, GpuMode, PerfState } from '$lib/types/system';
import type { Proposal } from '$lib/types/ai';
import type { RpmTable } from '../curve';

/** PerfState + the pending-on-restart GPU switch (Ultimate/MUX). */
export type PerfStateX = PerfState & { gpu_mode_pending?: GpuMode | null; pending_restart?: boolean };

/** GET /perf/curves → also `rpm` (BIOS duty→RPM table per fan). */
export type RpmTables = Partial<Record<FanId, RpmTable>>;

/** topic `perf.sensors` (2 s): live package power and clocks. */
export interface PerfSensors {
  ts: number;
  cpu_w: number | null;
  cpu_mhz: number | null;
  gpu_w: number | null;
  gpu_mhz: number | null;
  gpu_hotspot_c: number | null;
}

/** A process holding the discrete GPU (structured 409 from POST /perf/gpu-mode). */
export interface DgpuApp {
  name: string;
  pid?: number;
  label?: string;
  kind?: 'miner' | 'game' | 'app';
  hint?: string;
}

export type CpuBoost = 'disabled' | 'efficient' | 'aggressive';
export interface PowerLimit {
  id: 'spl' | 'sppt' | 'fppt' | 'gpu_boost';
  label: string;
  short: string;
  hint: string;
  value: number;
  default: number;
  min: number;
  max: number;
  step: number;
  unit: string;
}
/** GET /perf/limits?mode= */
export interface PerfLimits {
  mode: string;
  cpu_boost: CpuBoost;
  cpu_boost_default: CpuBoost;
  cpu_boost_modes: CpuBoost[];
  limits: PowerLimit[];
}

/** What the AI designer hands back to the page on Apply. */
export interface DesignResult {
  curves: Record<FanId, CurvePoint[]>;
  proposal: Proposal | null;
  /** predicted steady-state peak °C per fan (seeds the post-apply watch) */
  predicted: Partial<Record<FanId, number | null>>;
}
