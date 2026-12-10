// Shapes the System page reads beyond lib/types/system.ts. Every extra field is optional: the agent
// doesn't send them yet (backend gaps, see the report); the mock does, and the UI hides what's absent.

import type { DiskSample, GpuInfo, SystemSample, TopProc } from '$lib/types/system';
import type { HistPointX } from '../history.svelte.js';

export interface CoreCluster {
  /** "Zen 5" / "Zen 5c" (AMD), "P-core" / "E-core" (Intel) */
  name: string;
  kind: 'performance' | 'efficiency';
  cores: number;
  /** logical-processor indices into cpu.per_core */
  threads: number[];
  max_mhz?: number | null;
}

export interface NpuInfo {
  name: string;
  usage: number; // %
  clock_mhz: number | null;
  power_w: number | null;
  tops: number | null;
}

export interface DisplayInfo {
  name: string;
  internal: boolean;
  width: number;
  height: number;
  refresh_hz: number;
  max_refresh_hz: number | null;
  hdr: boolean;
  vrr: 'gsync' | 'freesync' | 'vrr' | null;
  /** which GPU drives it */
  gpu: 'igpu' | 'dgpu' | null;
}

export interface SmartInfo {
  status: 'healthy' | 'warning' | 'failing';
  wear_pct: number | null;
  temp_c: number | null;
  power_on_hours: number | null;
  model: string | null;
}

export type GpuX = GpuInfo & { encoder_pct?: number | null; decoder_pct?: number | null };
export type DiskX = DiskSample & { smart?: SmartInfo | null };
export interface GpuProc {
  pid: number;
  name: string;
  gpu: number; // %
  vram: number | null; // bytes
}

export type SysX = Omit<SystemSample, 'cpu' | 'gpu' | 'disks' | 'top'> & {
  cpu: SystemSample['cpu'] & { per_core_mhz?: number[]; clusters?: CoreCluster[]; power_w?: number | null };
  gpu: GpuX[];
  disks: DiskX[];
  top: { cpu: TopProc[]; mem: TopProc[]; gpu?: GpuProc[] };
  npu?: NpuInfo | null;
  displays?: DisplayInfo[];
};

/** History point plus the per-fan fields the System page asks the agent for (backend gap). */
export type HistP = HistPointX & { fan_cpu?: number | null; fan_gpu?: number | null };
