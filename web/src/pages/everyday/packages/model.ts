// Updates page model: optional fields the agent may add on top of `PackagesTopic` (see backend gaps in the
// page report), risk classification and the deterministic "safe to update" plan the AI explains.
import type { PackageManagerStatus, PackagesTopic, PackageUpdate } from '$lib/types/packages';

export interface PkgX extends PackageUpdate {
  /** release notes / changelog page (winget manifest `ReleaseNotesUrl`, npm/crates repo releases, KB article…) */
  notes_url?: string;
  /** installing needs a restart to finish (Windows Update, BIOS, some drivers) */
  reboot?: boolean;
  /** the miner must stop while this installs (GPU driver, the miner binary itself) */
  stops_miner?: boolean;
  /** BIOS / firmware — never part of a bulk update */
  firmware?: boolean;
  /** vendor-flagged security fix */
  security?: boolean;
  size_bytes?: number;
}

export type MgrKind = 'apps' | 'system' | 'driver' | 'firmware' | 'miner' | 'dev';
export interface MgrX extends PackageManagerStatus {
  updates: PkgX[];
  /** what this source updates, for the section label (e.g. "GPU driver") */
  kind?: MgrKind;
  blurb?: string;
}

export type Policy = 'security' | 'no_major' | 'off';
export interface Ignored {
  manager: string;
  id: string;
  name: string;
  /** ignored version; `null` = always skip this package */
  version: string | null;
  latest?: string;
  since_ms: number;
}
export interface MaintenanceStep {
  id: 'wait' | 'pause' | 'install' | 'restart' | 'resume';
  label: string;
  detail?: string;
}
export interface Maintenance {
  enabled: boolean;
  /** local "HH:MM" */
  at: string;
  /** wait until the PC has been idle this long */
  idle_min: number;
  scope: 'safe' | 'all';
  pause_miner: boolean;
  restart: 'if_needed' | 'never';
  next_ms: number | null;
  steps: MaintenanceStep[];
  /** how many updates the window would install with this scope */
  count?: number;
  last_run?: { ts: number; ok: boolean; summary: string } | null;
}
export interface RestartRequired {
  since_ms: number;
  reason: string;
  items: string[];
}
export interface TopicX extends PackagesTopic {
  managers: MgrX[];
  restart_required?: RestartRequired | null;
  policy?: Policy;
  ignored?: Ignored[];
  maintenance?: Maintenance | null;
}

// ------------------------------------------------------------------------------------ classification
const head = (v: string) => v.replace(/^\d+:/, '').replace(/^v/i, '').split(/[.\-+~]/)[0];
export function isMajor(u: PackageUpdate, m?: { kind?: MgrKind; id?: string }): boolean {
  // drivers / firmware use build numbers (581 → 591, BIOS 314 → 317): not semver
  if (m && (m.kind === 'driver' || m.kind === 'firmware' || m.id === 'winupdate')) return false;
  const a = head(u.current);
  const b = head(u.latest);
  if (!/^\d+$/.test(a) || !/^\d+$/.test(b) || a === b) return false;
  // 0.x → 0.y counts as major under semver; calendar-style versions (2025 → 2026) do not
  if (Number(a) > 1000) return false;
  return true;
}
export const isSecurity = (u: PkgX) => !!u.security || /security/i.test(u.source ?? '') || /security|defender/i.test(u.name);
export const needsRestart = (m: PackageManagerStatus, u: PkgX) => !!u.reboot || /restart required/i.test(u.detail ?? '') || (m.id === 'winupdate' && /cumulative/i.test(u.name));

export function majorLabel(u: PackageUpdate) {
  return `${head(u.current)} → ${head(u.latest)}`;
}

/** "143.0.7499.41" → "143.0…99.41" when longer than `max`. */
export function midTrunc(s: string, max = 11) {
  if (s.length <= max) return s;
  const keep = max - 1;
  const a = Math.ceil(keep / 2);
  return s.slice(0, a) + '…' + s.slice(s.length - (keep - a));
}

export function notesUrl(m: PackageManagerStatus, u: PkgX): string | null {
  if (u.notes_url) return u.notes_url;
  const id = encodeURIComponent(u.id);
  if (/^npm|^pnpm/.test(m.id)) return `https://www.npmjs.com/package/${id}?activeTab=versions`;
  if (/^cargo/.test(m.id)) return `https://crates.io/crates/${id}/versions`;
  if (m.id === 'apt') return `https://launchpad.net/ubuntu/+source/${id}/+changelog`;
  if (m.id === 'winupdate' && /^KB\d+/.test(u.id)) return `https://support.microsoft.com/help/${u.id.slice(2)}`;
  if (/^rustup/.test(m.id)) return 'https://blog.rust-lang.org/releases/';
  return null;
}

export const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

// ------------------------------------------------------------------------------------ safety plan
export interface PlanItem {
  m: MgrX;
  u: PkgX;
  reason?: string;
  tone?: 'warn' | 'bad' | 'neutral' | 'accent';
  notes?: string | null;
}
export interface Plan {
  run: PlanItem[];
  hold: PlanItem[];
  /** fine to install, but best in tonight's window (restart / pauses mining) */
  later: PlanItem[];
  security: number;
}

/** Deterministic: semver-major, pinned, firmware → hold; restart / miner-stopping → tonight; the rest runs now. */
export function buildPlan(managers: MgrX[]): Plan {
  const run: PlanItem[] = [];
  const hold: PlanItem[] = [];
  const later: PlanItem[] = [];
  for (const m of managers) {
    if (!m.available) continue;
    const mine: PlanItem[] = [];
    for (const u of m.updates) {
      const notes = notesUrl(m, u);
      if (u.firmware) hold.push({ m, u, reason: 'Firmware — install by hand', tone: 'bad', notes });
      else if (isMajor(u, m)) hold.push({ m, u, reason: `Major version (${majorLabel(u)})`, tone: 'warn', notes });
      else if (u.explicit) hold.push({ m, u, reason: 'Pinned', tone: 'neutral', notes });
      else if (needsRestart(m, u)) later.push({ m, u, reason: 'Needs a restart', tone: 'accent', notes });
      else if (u.stops_miner) later.push({ m, u, reason: 'Pauses mining', tone: 'accent', notes });
      else if (u.truncated) hold.push({ m, u, reason: 'Only with Update All', tone: 'neutral', notes });
      else mine.push({ m, u, notes });
    }
    // a manager that can't target single packages only runs when every update is low-risk
    if (!m.features.upgrade_selected && mine.length && mine.length !== m.updates.length) {
      for (const it of mine) hold.push({ ...it, reason: `${m.name} updates everything at once`, tone: 'neutral' });
    } else run.push(...mine);
  }
  return { run, hold, later, security: run.filter((i) => isSecurity(i.u)).length };
}

/** `{manager, ids?}` requests for a selection (ids omitted when the whole manager is selected). */
export function requestsFor(items: PlanItem[]): { manager: string; ids?: string[]; m: MgrX }[] {
  const by = new Map<string, PlanItem[]>();
  for (const it of items) by.set(it.m.id, [...(by.get(it.m.id) ?? []), it]);
  return [...by.values()].map((its) => {
    const m = its[0].m;
    const all = its.length === m.updates.length;
    return all && (!m.features.upgrade_selected || its.some((i) => i.u.truncated)) ? { manager: m.id, m } : { manager: m.id, ids: its.map((i) => i.u.id), m };
  });
}

export const KIND_LABEL: Record<MgrKind, string> = {
  apps: 'Apps',
  system: 'System',
  driver: 'GPU driver',
  firmware: 'Firmware',
  miner: 'Miner',
  dev: 'Developer',
};

/** seconds from now until the next local `hh:mm` */
export function secondsUntil(hh: number, mm = 0, from = Date.now()) {
  const d = new Date(from);
  d.setHours(hh, mm, 0, 0);
  if (d.getTime() <= from + 60_000) d.setDate(d.getDate() + 1);
  return Math.round((d.getTime() - from) / 1000);
}
// Rounded to the nearest minute: scheduled times are set as "now + delay_s", so request latency
// lands them a second or two before the intended minute (3:00 AM would otherwise read 2:59 AM).
export const clock = (ms: number) => new Date(Math.round(ms / 60_000) * 60_000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
export const hourLabel = (at: string) => {
  const [h, m] = at.split(':').map(Number);
  const d = new Date();
  d.setHours(h, m || 0, 0, 0);
  return d.toLocaleTimeString([], { hour: 'numeric', minute: m ? '2-digit' : undefined });
};
