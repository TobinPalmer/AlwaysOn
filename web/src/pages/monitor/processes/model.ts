// Shared shapes and pure helpers for the Processes page (rows, grouping, ordering, formatting).
// Fields marked "gap" are not served by the real agent yet: the UI hides them when absent.

import type { IconName } from '$lib/ui/icons';
import type { ProcInfo } from '$lib/types/system';
import { friendlyName, signatureFor } from './signatures';

export type SortKey = 'cpu' | 'mem' | 'gpu' | 'disk' | 'name';
export const SORTS: SortKey[] = ['cpu', 'mem', 'gpu', 'disk', 'name'];
export const SORT_LABEL: Record<SortKey, string> = { cpu: 'CPU', mem: 'Memory', gpu: 'GPU', disk: 'Disk', name: 'Name' };

export type Priority = 'idle' | 'below_normal' | 'normal' | 'above_normal' | 'high' | 'realtime';
/** full names (pickers, detail rows, toasts) */
export const PRIORITY_LABEL: Record<Priority, string> = {
  idle: 'Idle',
  below_normal: 'Below normal',
  normal: 'Normal',
  above_normal: 'Above normal',
  high: 'High',
  realtime: 'Realtime',
};
/** one-word names for tight spots (the detail sheet's action tile) */
export const PRIORITY_SHORT: Record<Priority, string> = {
  idle: 'Low',
  below_normal: 'Below',
  normal: 'Normal',
  above_normal: 'Above',
  high: 'High',
  realtime: 'Realtime',
};
/** one step down for "Lower priority" (null = already as low as it goes) */
export function lowerPriority(p: Priority | null): Priority | null {
  if (p === 'idle') return null;
  if (p === 'below_normal') return 'idle';
  return 'below_normal';
}

/** /processes entry plus the optional per-process GPU / disk / priority fields (gap). */
export interface ProcInfoX extends ProcInfo {
  gpu?: number | null;
  disk_read_bytes_s?: number | null;
  disk_write_bytes_s?: number | null;
  priority?: Priority | null;
  /** the exe's FileDescription / product name ("Steam Web Helper") (gap) */
  description?: string | null;
  /** app icon as a data: URL (gap; usually served once per exe by GET /processes/icons instead) */
  icon?: string | null;
  /** Windows efficiency mode (EcoQoS + idle priority) is on (gap) */
  efficiency?: boolean | null;
  /** who suspended it: 'system' = Windows parked a Store/UWP app (Start, Search…), 'user' = someone
   *  pressed Suspend (gap; without it, shell apps under Windows\SystemApps and a few known Store
   *  hosts count as Windows-managed) */
  suspended_by?: 'user' | 'system' | null;
}

/** POST /processes/{pid}/efficiency {on} (gap) */
export interface EfficiencyResult {
  pid: number;
  name: string;
  efficiency: boolean;
}

export interface ProcListX {
  total: number;
  grouped: false;
  processes: ProcInfoX[];
}

/** GET/POST /processes/{pid}/priority */
export interface PriorityResult {
  pid: number;
  name: string;
  priority: Priority | null;
}

/** the three classes offered in menus (the agent also accepts above_normal / high) */
export const MENU_PRIORITIES: Priority[] = ['normal', 'below_normal', 'idle'];

/** GET /processes/{pid} (gap) */
export interface ProcDetails {
  pid: number;
  name: string;
  parent: number | null;
  parent_name?: string | null;
  cmdline?: string | null;
  exe?: string | null;
  user?: string | null;
  start_time_ms?: number | null;
  status?: string | null;
  threads?: number | null;
  handles?: number | null;
  gpu?: number | null;
  disk_read_bytes_s?: number | null;
  disk_write_bytes_s?: number | null;
  net_rx_bytes_s?: number | null;
  net_tx_bytes_s?: number | null;
  /** Authenticode signer; null = unsigned binary */
  signer?: string | null;
  description?: string | null;
  version?: string | null;
  priority?: Priority | null;
}

/** GET /processes/baselines (gap): rolling per-app percentiles, keyed by lower-case exe name. */
export interface Baseline {
  cpu_p50: number;
  cpu_p95: number;
  mem_p50: number;
  gpu_p50?: number | null;
  samples?: number;
}

/** GET /processes/{pid}/history?window_ms= (gap) */
export interface HistPoint {
  ts: number;
  cpu: number;
  mem: number;
  gpu?: number | null;
}
export interface ProcHistory {
  interval_ms: number;
  points: HistPoint[];
}

export interface Anomaly {
  kind: 'cpu' | 'mem';
  /** the typical value as shown: "under 1%", "3.4%", "1.1 GB" */
  typical: string;
  /** "usually under 1% CPU" / "usually about 1.1 GB" (same statistic as `ratio`) */
  usual: string;
  /** the app's typical value the ratio divides by (CPU %, or memory bytes; median of its history) */
  base: number;
  /** now ÷ base (≥ 1.5 whenever this is flagged) */
  ratio: number;
}

export interface Row {
  key: string;
  name: string;
  /** exe name without .exe ("steamwebhelper") */
  label: string;
  /** friendly product name ("Steam Web Helper"): FileDescription, else the local table, else `label` */
  title: string;
  /** backend FileDescription, when sent */
  desc: string | null;
  /** data: URL from the list entry (rare; GET /processes/icons is the normal path) */
  icon: string | null;
  /** efficiency mode; null = the agent doesn't report it */
  eco: boolean | null;
  count: number;
  cpu: number;
  mem: number;
  /** null when the agent doesn't report per-process GPU */
  gpu: number | null;
  /** disk read + write, bytes/s; null when unknown */
  disk: number | null;
  pids: number[];
  exe: string | null;
  user: string | null;
  prot: string | null;
  start: number | null;
  status: string | null;
  parent: number | null;
  system: boolean;
  suspended: boolean;
  /** suspended by Windows itself (a parked Store/UWP app), not by the user: no Resume offered */
  winSuspended: boolean;
  priority: Priority | null;
  /** per-PID rows of an app group (grouped mode, count > 1) */
  children: Row[] | null;
  /** 1 = a child PID shown under its expanded group */
  depth: 0 | 1;
  /** the group's main process */
  main?: boolean;
}

/** a recognisable glyph + tint for common apps; falls back to the initial */
const APP: [RegExp, IconName, string][] = [
  [/^(chrome|msedge|firefox|brave|opera|arc|vivaldi)/, 'window', 'accent'],
  [/^(code|devenv|idea|rider|pycharm|webstorm|windowsterminal|openconsole|wt|powershell|pwsh|cmd|conhost|node|python|cargo|rustc|git|rust-analyzer)/, 'terminal', 'neutral'],
  [/^(spotify|vlc|musicbee|itunes|foobar)/, 'music', 'good'],
  [/^(discord|slack|teams|ms-teams|msteams|telegram|whatsapp|signal|zoom)/, 'send', 'cool'],
  [/^(bzminer|nicehash|t-rex|lolminer|xmrig|gminer|nbminer)/, 'pickaxe', 'warn'],
  [/^(steam|epicgames|battle\.net|eadesktop|gog)/, 'gamepad', 'cool'],
  [/^explorer/, 'folder', 'accent'],
  [/^(nvcontainer|nvidia|nvdisplay)/, 'gpu', 'good'],
  [/^(msmpeng|nissrv|securityhealth|mpdefender)/, 'shield', 'good'],
  [/^(alwayson|ao-agent)/, 'server', 'accent'],
  [/^obs(64)?(\.exe)?$/, 'camera', 'bad'],
  [/^(onedrive|dropbox|googledrive)/, 'cloud', 'cool'],
  [/^(vmmem|wsl|docker|com\.docker|vmcompute)/, 'server', 'neutral'],
  [/^(audiodg|voicemeeter)/, 'volume', 'neutral'],
  [/^(1password|keepass|bitwarden)/, 'key', 'cool'],
  [/^(tailscale)/, 'tailscale', 'neutral'],
  [/^(obsidian|notion)/, 'pencil', 'accent'],
  [/^(hwinfo|cpuz|gpu-z)/, 'gauge', 'neutral'],
  [/^(armourycrate|asus)/, 'fan', 'neutral'],
  [/^(svchost|services|lsass|csrss|wininit|winlogon|smss|system|registry|memory compression|dwm|fontdrvhost)/, 'settings', 'neutral'],
];
export function glyph(name: string): { icon: IconName | null; tint: string } {
  const sig = signatureFor(name)?.glyph;
  if (sig) return { icon: sig[0], tint: sig[1] };
  const n = name.toLowerCase();
  for (const [re, icon, tint] of APP) if (re.test(n)) return { icon, tint };
  return { icon: null, tint: 'neutral' };
}

export const procLabel = (n: string) => n.replace(/\.exe$/i, '');
export const keyName = (n: string) => n.toLowerCase();

const SYS_USERS = /^(system|local service|network service|dwm-\d+|umfd-\d+)$/i;
export const isSystemProc = (p: { user: string | null; exe: string | null; name: string }) =>
  !p.user || SYS_USERS.test(p.user) || /^c:\\windows\\system32\\/i.test(p.exe ?? '');

export const isSuspended = (status: string | null | undefined) => status === 'stop' || status === 'stopped' || status === 'suspended';

/** Store / UWP packages Windows suspends on its own while their window is closed */
// (only the shell's own SystemApps folder: Store apps under WindowsApps, like Windows Terminal, are
// ordinary apps a user may well have suspended)
const UWP_PATH = /\\windows\\systemapps\\/i;
const UWP_NAME = /^(startmenuexperiencehost|shellexperiencehost|searchhost|searchapp|textinputhost|lockapp|phoneexperiencehost|widgets|gamebar|yourphone)(\.exe)?$/i;
/** suspended by Windows (not by the user): the agent's `suspended_by`, else a UWP path / name heuristic */
export function isWinSuspended(p: { status: string | null | undefined; exe: string | null | undefined; name: string; suspended_by?: 'user' | 'system' | null }): boolean {
  if (!isSuspended(p.status)) return false;
  if (p.suspended_by) return p.suspended_by === 'system';
  return UWP_PATH.test(p.exe ?? '') || UWP_NAME.test(p.name);
}

// ------------------------------------------------------------------ formatting

const MB = 1024 ** 2;
const GB = 1024 ** 3;

/** compact memory for a narrow column: "812 MB", "1.2 GB" */
export function memShort(b: number): string {
  if (b >= 1000 * MB) return `${(b / GB).toFixed(b >= 10 * GB ? 0 : 1)}\u202fGB`;
  if (b >= 10 * MB) return `${Math.round(b / MB)}\u202fMB`;
  return `${(b / MB).toFixed(1)}\u202fMB`;
}
export function memParts(b: number): { n: number; f: (n: number) => string } {
  if (b >= 1000 * MB) return { n: b / GB, f: (n) => `${n.toFixed(n >= 10 ? 0 : 1)}\u202fGB` };
  return { n: b / MB, f: (n) => `${Math.round(n)}\u202fMB` };
}
export const pctShort = (p: number) => (p >= 9.95 ? `${Math.round(p)}%` : `${p.toFixed(1)}%`);
/** disk / network rate for a narrow column: "0", "84 K/s", "4.2 M/s" */
export function rateShort(bps: number | null | undefined): string {
  if (bps == null) return '–';
  if (bps < 1024) return '0';
  if (bps < MB) return `${Math.round(bps / 1024)}\u202fK/s`;
  return `${(bps / MB).toFixed(bps >= 100 * MB ? 0 : 1)}\u202fM/s`;
}
export function rateLong(bps: number | null | undefined): string {
  if (bps == null) return '–';
  if (bps < 1024) return `${Math.round(bps)}\u202fB/s`;
  if (bps < MB) return `${Math.round(bps / 1024)}\u202fKB/s`;
  return `${(bps / MB).toFixed(bps >= 100 * MB ? 0 : 1)}\u202fMB/s`;
}

// ------------------------------------------------------------------ rows

export function toRow(p: ProcInfoX, prot: string | null, depth: 0 | 1 = 0): Row {
  const r = (p.disk_read_bytes_s ?? null) as number | null;
  const w = (p.disk_write_bytes_s ?? null) as number | null;
  const desc = p.description?.trim() || null;
  return {
    key: `p:${p.pid}`,
    name: p.name,
    label: procLabel(p.name),
    title: friendlyName(p.name, { description: desc }),
    desc,
    icon: p.icon || null,
    eco: p.efficiency ?? null,
    count: 1,
    cpu: isSuspended(p.status) ? 0 : p.cpu,
    mem: p.mem,
    gpu: p.gpu ?? null,
    disk: r == null && w == null ? null : (r ?? 0) + (w ?? 0),
    pids: [p.pid],
    exe: p.exe,
    user: p.user,
    prot,
    start: p.start_time_ms,
    status: p.status,
    parent: p.parent,
    system: isSystemProc(p),
    suspended: isSuspended(p.status),
    winSuspended: isWinSuspended(p),
    priority: p.priority ?? null,
    children: null,
    depth,
  };
}

function earliest(list: Row[]): number | null {
  const t = Math.min(...list.map((r) => r.start ?? Infinity));
  return Number.isFinite(t) ? t : null;
}

const sumN = (xs: (number | null)[]) => (xs.every((x) => x == null) ? null : xs.reduce<number>((a, b) => a + (b ?? 0), 0));

/** Group per-PID rows by executable name (same rule as the agent's group=true). */
export function groupRows(rows: Row[]): Row[] {
  const m = new Map<string, Row[]>();
  for (const r of rows) {
    const k = keyName(r.name);
    const a = m.get(k);
    if (a) a.push(r);
    else m.set(k, [r]);
  }
  const out: Row[] = [];
  for (const [k, list] of m) {
    if (list.length === 1) {
      out.push(list[0]);
      continue;
    }
    const pids = new Set(list.map((r) => r.pids[0]));
    const main = list.find((r) => r.parent == null || !pids.has(r.parent)) ?? list[0];
    const kids = [main, ...list.filter((r) => r !== main)].map((r) => ({ ...r, depth: 1 as const, main: r === main }));
    out.push({
      key: `g:${k}`,
      name: main.name,
      label: main.label,
      title: main.title,
      desc: main.desc,
      icon: list.map((r) => r.icon).find(Boolean) ?? null,
      eco: list.some((r) => r.eco != null) ? list.every((r) => r.eco) : null,
      count: list.length,
      cpu: Math.round(list.reduce((a, r) => a + r.cpu, 0) * 10) / 10,
      mem: list.reduce((a, r) => a + r.mem, 0),
      gpu: sumN(list.map((r) => r.gpu)),
      disk: sumN(list.map((r) => r.disk)),
      pids: kids.map((r) => r.pids[0]),
      exe: main.exe,
      user: main.user,
      prot: list.map((r) => r.prot).find(Boolean) ?? null,
      start: earliest(list),
      status: main.status,
      parent: main.parent,
      system: main.system,
      suspended: list.every((r) => r.suspended),
      winSuspended: list.every((r) => r.winSuspended),
      priority: main.priority,
      children: kids,
      depth: 0,
    });
  }
  return out;
}

/** a percentage at the precision the row shows it (pctShort; under 0.1 reads as idle), so two rows
 *  that look equal tie-break on memory and every idle row sorts below every busy one */
const shownPct = (p: number) => (p < 0.05 ? 0 : p >= 9.95 ? Math.round(p) : Math.round(p * 10) / 10);

export function sortValue(r: Row, s: SortKey): number {
  return s === 'mem' ? r.mem : s === 'gpu' ? shownPct(r.gpu ?? 0) : s === 'disk' ? (r.disk ?? 0) : shownPct(r.cpu);
}

/** Minimum absolute gap before a row may overtake its neighbour (on top of the 15% relative rule). */
const EPS: Record<SortKey, number> = { cpu: 0.6, gpu: 0.6, mem: 12 * MB, disk: 96 * 1024, name: 0 };

function fullCompare(s: SortKey) {
  const byName = (a: Row, b: Row) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) || a.pids[0] - b.pids[0];
  if (s === 'name') return byName;
  return (a: Row, b: Row) => sortValue(b, s) - sortValue(a, s) || b.mem - a.mem || byName(a, b);
}

/**
 * Stable ordering with rank hysteresis: rows keep their previous position unless their sort key beats
 * the neighbour above by more than 15 % (and a small absolute margin). New rows are inserted in place.
 * `hyst=false` (sort / filter changed by the user) gives a plain full sort.
 */
export function reorder(prev: readonly string[], rows: Map<string, Row>, s: SortKey, hyst: boolean): string[] {
  const cmp = fullCompare(s);
  if (!hyst || s === 'name' || !prev.length) return [...rows.values()].sort(cmp).map((r) => r.key);
  const keep = prev.filter((k) => rows.has(k));
  const seen = new Set(keep);
  const fresh = [...rows.values()].filter((r) => !seen.has(r.key)).sort(cmp);
  for (const r of fresh) {
    const i = keep.findIndex((k) => cmp(r, rows.get(k)!) < 0);
    if (i < 0) keep.push(r.key);
    else keep.splice(i, 0, r.key);
  }
  const eps = EPS[s];
  const beats = (b: Row, a: Row) => {
    const vb = sortValue(b, s);
    const va = sortValue(a, s);
    return vb > va * 1.15 && vb - va > eps;
  };
  // insertion pass with the hysteresis comparator (terminates: every swap moves a strictly larger value up)
  for (let i = 1; i < keep.length; i++) {
    let j = i;
    while (j > 0 && beats(rows.get(keep[j])!, rows.get(keep[j - 1])!)) {
      [keep[j - 1], keep[j]] = [keep[j], keep[j - 1]];
      j--;
    }
  }
  return keep;
}

/** Anomaly vs the app's own baseline. Thresholds are deliberately generous (no crying wolf). */
/**
 * Anomaly vs the app's own baseline. The trigger is deliberately generous (well past its 95th
 * percentile, no crying wolf); what's *shown* (typical, usual, ratio) all comes from one number, the
 * median, so "12× its usual" and "usually under 1%" always agree.
 */
export function anomalyOf(r: Row, b: Baseline | undefined): Anomaly | null {
  if (!b || r.suspended) return null;
  const cpuLimit = Math.max(b.cpu_p95 * 1.5, b.cpu_p50 + 5);
  if (r.cpu > cpuLimit) {
    // a median under 1% is shown (and divided) as 1%, so the ratio never exceeds what the words imply
    const under = b.cpu_p50 < 1;
    const base = under ? 1 : shownPct(b.cpu_p50);
    const typical = under ? 'under 1%' : pctShort(base);
    return { kind: 'cpu', typical, usual: `usually ${under ? '' : 'about '}${typical} CPU`, base, ratio: r.cpu / base };
  }
  if (b.mem_p50 > 0 && r.mem > b.mem_p50 * 2 && r.mem - b.mem_p50 > 300 * MB) {
    const typical = memShort(b.mem_p50);
    return { kind: 'mem', typical, usual: `usually about ${typical}`, base: b.mem_p50, ratio: r.mem / b.mem_p50 };
  }
  return null;
}

/** "2×", "11×", "2.5×" */
export const times = (x: number) => `${x >= 10 ? Math.round(x) : Math.round(x * 2) / 2}×`;

/** browsers: their busy child processes are tabs */
export const isBrowser = (name: string) => /^(chrome|msedge|firefox|brave|opera|arc|vivaldi)(\.exe)?$/i.test(name);
