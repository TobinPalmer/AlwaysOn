// Client-side shapes for Performance features the agent doesn't expose yet (mocked in
// pages/control/mock/perf.ts and listed as backend gaps). Kept local so lib/types stays the
// contract of what the Rust side actually serves today.
import type { CurvePoint, FanId, GpuMode, PerfState } from '$lib/types/system';
import type { Proposal } from '$lib/types/ai';
import type { RpmTable } from '../curve';

/** PerfState + the pending-on-restart GPU switch (Ultimate/MUX). */
export type PerfStateX = PerfState & {
  gpu_mode_pending?: GpuMode | null;
  pending_restart?: boolean;
  /** Eco queued until the apps holding the dGPU close (POST /perf/gpu-mode `when_free`) */
  gpu_mode_deferred?: GpuMode | null;
  gpu_mode_deferred_waiting?: string[];
};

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
  /** app icon (agent icon cache, e.g. /windows/icon?pid=) */
  icon_url?: string | null;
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
/** Undervolt / clock-offset knob (GET /perf/limits → `tuning[]`; POST /perf/limits takes `{[id]: value}`). */
export interface TuneKnob {
  id: 'cpu_uv' | 'gpu_core' | 'gpu_mem';
  label: string;
  hint: string;
  value: number;
  default: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  /** beyond this magnitude (signed toward the risky end) the change needs a hold */
  risky: number;
}
export type LimitPresetId = 'quiet' | 'stock' | 'max';
export interface LimitPreset {
  id: LimitPresetId;
  label: string;
  hint: string;
  limits: Partial<Record<PowerLimit['id'], number>>;
  tuning: Partial<Record<TuneKnob['id'], number>>;
}
/** Stability guard: reverts limits + tuning to stock after a crash, TDR or WHEA error. */
export interface StabilityGuard {
  enabled: boolean;
  last_revert?: { ts: number; reason: string } | null;
}
/** GET /perf/limits?mode= */
export interface PerfLimits {
  mode: string;
  cpu_boost: CpuBoost;
  cpu_boost_default: CpuBoost;
  cpu_boost_modes: CpuBoost[];
  limits: PowerLimit[];
  tuning?: TuneKnob[];
  presets?: LimitPreset[];
  guard?: StabilityGuard;
}

/** What the AI designer hands back to the page on Apply. */
export interface DesignResult {
  curves: Record<FanId, CurvePoint[]>;
  proposal: Proposal | null;
  /** predicted steady-state peak °C per fan (seeds the post-apply watch) */
  predicted: Partial<Record<FanId, number | null>>;
  /** predicted steady-state noise change per fan, dB (shown against the measured change while watching) */
  noise?: Partial<Record<FanId, number | null>>;
}
