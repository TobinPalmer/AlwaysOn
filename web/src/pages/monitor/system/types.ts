// Shapes the System page reads beyond lib/types/system.ts. Every extra field is optional: the agent
// sends per_core_mhz / clusters / encoder_pct / decoder_pct / smart / top.gpu where the OS reports
// them (docs/API.md `system` topic); npu and displays are still backend gaps. The UI hides what's absent.

import type { DiskSample, GpuInfo, SystemSample, SystemStatic, TopProc } from '$lib/types/system';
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
  /** % of rated life used (NVMe "Percentage Used") */
  wear_pct: number | null;
  temp_c: number | null;
  /** reallocated sectors / NVMe media errors; anything above 0 is worth a look */
  reallocated?: number | null;
  power_on_hours: number | null;
  model: string | null;
  /** "NVMe" / "SATA" */
  interface?: string | null;
  /** host writes over the drive's life, bytes */
  written_bytes?: number | null;
  /** NVMe "Available Spare", % */
  spare_pct?: number | null;
  unsafe_shutdowns?: number | null;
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
export type HistP = HistPointX & { fan_cpu?: number | null; fan_gpu?: number | null; npu?: number | null };

/** Where the agent process itself runs, separate from the PC's OS (backend gap: `/system/static`
 *  `os.runtime`). A Windows PC can run the agent natively or inside a WSL distro. */
export interface AgentRuntime {
  kind: 'native' | 'wsl' | 'container';
  /** WSL generation (1 | 2) */
  wsl_version?: number | null;
  /** distro / image, e.g. "Ubuntu 24.04" */
  distro?: string | null;
}

/** GET /system/static plus the optional fields the About card reads. When the agent runs inside WSL
 *  the base `os` describes the Linux guest; `host_os` then names the Windows host. */
export type StaticX = SystemStatic & {
  os: SystemStatic['os'] & { runtime?: AgentRuntime | null; host_os?: { name: string | null; version: string | null; build: string | null } | null };
};
