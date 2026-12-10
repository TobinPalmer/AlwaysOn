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
  /** why this one is risky, in plain words ("Global npm packages may need reinstalling") */
  risk?: string;
  /** a driver the agent can roll back to the previous version */
  rollback?: boolean;
  /** how long the miner stays paused while this installs (agent estimate, seconds) */
  pause_s?: number;
  /** CVEs this release fixes, worst first (winget/MSRC/USN metadata) */
  cves?: Cve[];
  /** a widely reported regression in this exact version, in plain words: holds it back */
  regression?: string;
}
export interface Cve {
  id: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  /** short plain-words title ("V8 type confusion") */
  title?: string;
  /** exploited in the wild */
  exploited?: boolean;
}
export const SEVERITY_LABEL: Record<Cve['severity'], string> = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };
/** "2 CVEs · worst High" style summary for a security update (null when the agent sent none) */
export function cveSummary(u: PkgX): { count: number; worst: Cve['severity']; exploited: boolean } | null {
  const list = u.cves ?? [];
  if (!list.length) return null;
  const order: Cve['severity'][] = ['critical', 'high', 'medium', 'low'];
  const worst = order.find((s) => list.some((c) => c.severity === s)) ?? 'low';
  return { count: list.length, worst, exploited: list.some((c) => c.exploited) };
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
  /** safe = low-risk apps only · all = every app update · drivers = all + GPU / chipset drivers (never BIOS) */
  scope: 'safe' | 'all' | 'drivers';
  pause_miner: boolean;
  restart: 'if_needed' | 'never';
  next_ms: number | null;
  steps: MaintenanceStep[];
  /** how many updates the window would install with this scope */
  count?: number;
  /** how long mining would pause tonight with this scope (agent estimate, minutes) */
  pause_min?: number;
  /** last finished window; `job` is its package job (opens the log from the morning notification) */
  last_run?: LastRun | null;
  /** auto-update policy for the window (on top of `scope`) */
  policy?: Policy;
  /** don't start while a game is in the foreground */
  skip_gaming?: boolean;
  /** don't start while the miner is running (instead of pausing it) */
  skip_mining?: boolean;
  /** push a notification to the phone when the window finishes */
  notify_done?: boolean;
}
export interface LastRun {
  ts: number;
  ok: boolean;
  summary: string;
  job?: string | null;
  count?: number;
  /** updates that installed (backend gap: `maintenance.last_run.installed`) */
  installed?: number;
  /** updates that failed, by name (backend gap: `maintenance.last_run.failed`) */
  failed?: { id: string; name: string; reason?: string }[];
  restarted?: boolean;
  /** minutes the miner was paused */
  paused_min?: number;
}
/** "12 installed, 1 failed · Discord" (falls back to the agent's summary on older agents) */
export function lastRunLine(r: LastRun): string {
  if (r.installed == null && !r.failed) return r.summary;
  const f = r.failed ?? [];
  const head = [`${r.installed ?? 0} installed`, f.length ? `${f.length} failed` : ''].filter(Boolean).join(', ');
  return f.length ? `${head} · ${f.map((x) => x.name).join(', ')}` : head;
}
/** last run started within the past ~day: it reads as "Last night" */
export const isLastNight = (r: LastRun, now = Date.now()) => now - r.ts < 30 * 3_600_000;
export interface RestorePoint {
  supported: boolean;
  last_ms: number | null;
}
export interface DiskInfo {
  /** free bytes on the system drive */
  free_bytes: number;
  /** drive label, e.g. "C:" */
  drive: string;
}
export interface InstalledApp {
  id: string;
  name: string;
  version: string;
  source?: string | null;
}
export interface VersionEntry {
  version: string;
  installed_ms: number;
  current?: boolean;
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
  restore_point?: RestorePoint | null;
  disk?: DiskInfo | null;
  /** Windows Update paused until (epoch ms) */
  winupdate_paused_until_ms?: number | null;
}

// ------------------------------------------------------------------------------------ versions
const SEG = /([.\-+~:])/;
/**
 * The part of an update a person needs to see. Short versions read in full ("1.2 → 1.3"); long ones keep
 * only the segment that changed plus one before it ("…7499.41 → …7499.69") so the difference is never the
 * part an ellipsis eats.
 */
export function verChange(cur: string, lat: string, max = 20): { from: string; to: string; cut: boolean } {
  if (cur.length + lat.length <= max) return { from: cur, to: lat, cut: false };
  const a = cur.split(SEG);
  const b = lat.split(SEG);
  let k = 0;
  while (k < a.length && k < b.length && a[k] === b[k]) k++;
  // keep one stable segment before the change for context (segments sit at even indexes)
  let start = k - (k % 2);
  if (start >= 2) start -= 2;
  if (start === 0) return { from: cur, to: lat, cut: false };
  return { from: '…' + a.slice(start).join(''), to: '…' + b.slice(start).join(''), cut: true };
}
/**
 * Version change for a row: the common leading part once, then only what differs, so a long version never
 * hides the part that changed. `143.0.7499.41 → 143.0.7499.110` → `{ base: '143.0.7499', from: '41', to: '110' }`.
 * Short pairs read in full (`base` empty); pairs with no shared head are middle-truncated.
 */
export function verDiff(cur: string, lat: string, max = 18): { base: string; from: string; to: string } {
  if (cur.length + lat.length <= max) return { base: '', from: cur, to: lat };
  const a = cur.split(SEG);
  const b = lat.split(SEG);
  let k = 0;
  while (k < a.length && k < b.length && a[k] === b[k]) k++;
  const start = k - (k % 2); // first differing value (values sit at even indexes)
  const base = a.slice(0, Math.max(0, start - 1)).join('');
  if (start >= 2 && base.length >= 3) return { base, from: a.slice(start).join('') || '—', to: b.slice(start).join('') || '—' };
  return { base: '', from: midTrunc(cur, 12), to: midTrunc(lat, 12) };
}
/** KB number for a Windows Update entry (from the id or the title). */
export function kbOf(u: PackageUpdate): string | null {
  const m = /KB\d{6,8}/i.exec(u.id) ?? /KB\d{6,8}/i.exec(u.name) ?? /KB\d{6,8}/i.exec(u.detail ?? '');
  return m ? m[0].toUpperCase() : null;
}
/** Plain-words risk for a held/later item: the agent's note when it has one, else a generic reason. */
export function riskNote(m: MgrX, u: PkgX): string | null {
  if (u.risk) return u.risk;
  if (u.firmware) return 'A failed flash can stop the PC from starting. Install it by hand with the vendor tool.';
  if (isMajor(u, m)) return `Major release: settings, plugins or scripts that depend on ${u.name} may change.`;
  if (u.stops_miner) return 'Mining pauses for a few minutes while it installs.';
  if (needsRestart(m, u)) return 'Finishes after a restart.';
  return null;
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

/** seconds the miner pauses for one update (agent's `pause_s`, else a conservative guess by source) */
export function pauseSecs(m: MgrX, u: PkgX): number {
  if (!u.stops_miner) return 0;
  if (u.pause_s) return u.pause_s;
  return m.kind === 'driver' ? 240 : m.kind === 'miner' ? 30 : 90;
}
/** "~4 min" / "~30 s" */
export const approx = (s: number) => (s < 60 ? `~${Math.max(10, Math.round(s / 10) * 10)} s` : `~${Math.round(s / 60)} min`);

/** What a bulk update means for the PC, before it starts: restarts, mining pause, download. */
export interface Impact {
  restart: PkgX[];
  pauseS: number;
  bytes: number;
}
export function impactOf(items: { m: MgrX; u: PkgX }[]): Impact {
  const restart: PkgX[] = [];
  let pauseS = 0;
  let bytes = 0;
  for (const { m, u } of items) {
    if (needsRestart(m, u)) restart.push(u);
    pauseS += pauseSecs(m, u);
    bytes += u.size_bytes ?? 0;
  }
  return { restart, pauseS, bytes };
}
export const sizeLabel = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1024 ** 2))} MB`);

/** Why a pinned (winget "explicit targeting") app is held, in plain words. */
export function pinReason(u: PkgX): string {
  if (u.firmware) return 'Firmware never installs with Update All. Run it from here while you’re at the PC.';
  if (u.risk) return u.risk;
  return 'It’s on winget’s pinned list, so Update All and overnight updates leave it alone. Update it here when it suits you.';
}

export const SCOPE_LABEL: Record<Maintenance['scope'], string> = { safe: 'Safe only', all: 'All apps', drivers: 'Apps + drivers' };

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
  /** one plain-words line behind a hold ("Global npm packages may need reinstalling") */
  why?: string;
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

/**
 * Deterministic: firmware, known regressions, semver-major, pinned and GPU drivers → hold; restart /
 * miner-stopping → tonight; the rest runs now. Held items carry a one-line `why` in plain words.
 */
export function buildPlan(managers: MgrX[]): Plan {
  const run: PlanItem[] = [];
  const hold: PlanItem[] = [];
  const later: PlanItem[] = [];
  for (const m of managers) {
    if (!m.available) continue;
    const mine: PlanItem[] = [];
    for (const u of m.updates) {
      const notes = notesUrl(m, u);
      if (u.firmware) hold.push({ m, u, reason: 'Firmware', why: 'Needs AC power and a restart. Install it while you’re at the PC', tone: 'bad', notes });
      else if (u.regression) hold.push({ m, u, reason: 'Known regression', why: u.regression, tone: 'bad', notes });
      else if (isMajor(u, m)) hold.push({ m, u, reason: `Major version ${majorLabel(u)}`, why: u.risk ? shortRisk(u.risk) : 'May change settings, plugins or scripts', tone: 'warn', notes });
      else if (u.explicit) hold.push({ m, u, reason: 'Pinned', why: u.risk ? shortRisk(u.risk) : 'You pinned it, so it waits for you', tone: 'neutral', notes });
      else if (m.kind === 'driver') hold.push({ m, u, reason: 'GPU driver', why: 'The screen flickers and mining pauses while it installs', tone: 'accent', notes });
      else if (needsRestart(m, u)) later.push({ m, u, reason: 'Needs a restart', tone: 'accent', notes });
      else if (u.stops_miner) later.push({ m, u, reason: 'Pauses mining', tone: 'accent', notes });
      else if (u.truncated) hold.push({ m, u, reason: 'Only with Update All', why: 'winget shortened its ID, so it can’t install on its own', tone: 'neutral', notes });
      else mine.push({ m, u, notes });
    }
    // a manager that can't target single packages only runs when every update is low-risk
    if (!m.features.upgrade_selected && mine.length && mine.length !== m.updates.length) {
      for (const it of mine) hold.push({ ...it, reason: 'All at once', why: `${m.name} can only update everything together`, tone: 'neutral' });
    } else run.push(...mine);
  }
  return { run, hold, later, security: run.filter((i) => isSecurity(i.u)).length };
}
/** first clause of an agent risk note, for a one-line reason ("Node 22 → 24 is a major release: global …" → "Global …") */
function shortRisk(s: string) {
  const tail = s.includes(': ') ? s.slice(s.indexOf(': ') + 2) : s;
  const one = tail.split(/(?<=\.)\s/)[0].replace(/\.$/, '');
  return one.charAt(0).toUpperCase() + one.slice(1);
}

// ------------------------------------------------------------------------------------ buckets
/**
 * The one split of every pending update the page talks about. The hero breakdown, "Only the safe ones",
 * the plan sheet, the overnight count and the mock agent all derive from this, so the numbers always add up:
 * `safe + tonight + held = total`, and Update All = total − Windows Update − pinned.
 */
export interface Buckets {
  plan: Plan;
  total: number;
  /** low-risk, no restart, no mining pause (plan.run) */
  safe: PlanItem[];
  /** low-risk but restarts the PC or pauses mining (plan.later) */
  tonight: PlanItem[];
  /** majors, regressions, pinned, drivers, firmware (plan.hold) */
  held: PlanItem[];
  /** Windows Update entries: they install from their own section, never with Update All */
  winupdate: number;
  /** pinned apps + firmware: never part of Update All */
  pinned: number;
  /** what Update All installs */
  updateAll: number;
}
export function bucketsOf(managers: MgrX[]): Buckets {
  const plan = buildPlan(managers);
  const live = managers.filter((m) => m.available);
  const total = live.reduce((n, m) => n + m.updates.length, 0);
  const winupdate = live.filter((m) => m.id === 'winupdate').reduce((n, m) => n + m.updates.length, 0);
  const pinned = live.filter((m) => m.id !== 'winupdate').reduce((n, m) => n + m.updates.filter((u) => u.explicit).length, 0);
  return { plan, total, safe: plan.run, tonight: plan.later, held: plan.hold, winupdate, pinned, updateAll: total - winupdate - pinned };
}
/** "19 safe · 3 best tonight · 6 held back" */
export function bucketLine(b: Buckets): string {
  return [b.safe.length ? `${b.safe.length} safe` : '', b.tonight.length ? `${b.tonight.length} best tonight` : '', b.held.length ? `${b.held.length} held back` : ''].filter(Boolean).join(' · ');
}
/** What the overnight window installs for a scope: safe + best tonight; `all` adds held apps; `drivers` adds GPU drivers. Never pinned / firmware. */
export function overnightItems(b: Buckets, scope: Maintenance['scope'], policy?: Policy): PlanItem[] {
  const extra = scope === 'safe' ? [] : b.held.filter((i) => !i.u.firmware && !i.u.explicit && (scope === 'drivers' || i.m.kind !== 'driver'));
  const items = [...b.safe, ...b.tonight, ...extra];
  return policy === 'security' ? items.filter((i) => isSecurity(i.u)) : items;
}
/** "19 safe + 3 best tonight" for the overnight window, in the hero's bucket words */
export function overnightParts(b: Buckets, scope: Maintenance['scope'], policy?: Policy): string {
  const items = new Set(overnightItems(b, scope, policy));
  const n = (l: PlanItem[]) => l.filter((i) => items.has(i)).length;
  const parts = [
    [n(b.safe), 'safe'],
    [n(b.tonight), 'best tonight'],
    [n(b.held), 'held back'],
  ] as const;
  return parts
    .filter(([k]) => k)
    .map(([k, l]) => `${k} ${l}`)
    .join(' + ');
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

export interface SwipeAction {
  label: string;
  icon: import('$lib/ui/icons').IconName;
  tone: 'accent' | 'gray' | 'warn';
  run: () => void;
}
