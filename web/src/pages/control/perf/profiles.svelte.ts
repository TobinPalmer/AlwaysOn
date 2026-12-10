// Performance profiles: per-app/game and scheduled bundles of mode + fan curve + GPU mode + power
// limits preset. The agent switches to a profile when one of its apps starts (highest priority),
// during one of its schedule blocks, and back to the base mode when nothing matches.
//
// Agent API (docs/API.md · perf; mocked in pages/control/mock/perf.ts):
//   GET    /perf/profiles        → ProfilesState
//   POST   /perf/profiles        ProfileInput → PerfProfile
//   PUT    /perf/profiles/{id}   Partial<ProfileInput> → PerfProfile
//   DELETE /perf/profiles/{id}   → { ok: true }
//   topic  `perf.profiles`       ProfilesState (on change / when the active profile switches)
//   POST   /perf/profiles/override  { minutes (1-720), mode? } → ProfilesState: pause automatic
//          profiles (the PC stays on `mode`, or the current mode) until `override.until`
//   DELETE /perf/profiles/override  → ProfilesState: hand control back to profiles now
import { api } from '$lib/core/api';
import type { GpuMode, PerfMode } from '$lib/types/system';
import { MODE_META, PRESETS, type Pair } from '../curve';
import type { LimitPresetId } from './types';

export interface ProfileApp {
  exe: string;
  name: string;
  icon_url?: string | null;
}
/** Minutes from midnight; `end < start` wraps past midnight. `days` 0 = Sunday; empty/absent = every day. */
export interface ScheduleBlock {
  id: string;
  start: number;
  end: number;
  days?: number[];
}
export interface PerfProfile {
  id: string;
  name: string;
  icon: 'gamepad' | 'moon' | 'pickaxe' | 'film' | 'coffee' | 'trending-up' | 'bolt' | 'gauge';
  mode: PerfMode;
  /** fan-curve preset id from curve.ts PRESETS, `custom` (see `curves`) or null = the mode's own curve */
  curve: string | null;
  curves?: { cpu: Pair[]; gpu: Pair[] } | null;
  gpu_mode: GpuMode | null;
  limits: LimitPresetId | null;
  apps: ProfileApp[];
  schedule: ScheduleBlock[];
  /** schedule blocks only apply while the miner is running */
  when_mining?: boolean;
  enabled: boolean;
}
export type ProfileInput = Omit<PerfProfile, 'id'>;
export interface ProfilesState {
  profiles: PerfProfile[];
  /** `until` = ms epoch when the profile stops applying (end of its schedule block); null for apps */
  active: { profile_id: string | null; source: 'app' | 'schedule' | null; reason: string | null; until?: number | null };
  base_mode: PerfMode;
  /** manual override: profiles are paused until `until` (ms epoch); `profile_id` = the one it paused */
  override?: { until: number; profile_id: string | null; mode: PerfMode } | null;
}

export const PROFILE_ICONS: PerfProfile['icon'][] = ['gamepad', 'moon', 'pickaxe', 'film', 'coffee', 'trending-up'];
export const DAY_SHORT = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
export const DAY_NAME = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Glue a time together ("11:00 PM" never wraps before PM): every space → no-break space. */
const glue = (s: string) => s.replace(/[\s\u202f]+/g, '\u00a0');
export function hhmm(min: number): string {
  const m = ((min % 1440) + 1440) % 1440;
  const d = new Date(2000, 0, 1, Math.floor(m / 60), m % 60);
  return glue(d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }));
}
/** A wall-clock time from an epoch ms ("7:00 AM"). */
export const clockAt = (ms: number) => glue(new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }));
/** "11:00 PM – 7:00 AM": the whole range stays on one line. */
export const span = (b: ScheduleBlock) => `${hhmm(b.start)}\u00a0\u2060–\u2060\u00a0${hhmm(b.end)}`;
export function daysLabel(days?: number[]): string {
  if (!days?.length || days.length === 7) return 'Every day';
  const k = [...days].sort().join('');
  if (k === '12345') return 'Weekdays';
  if (k === '06') return 'Weekends';
  return [...days].sort().map((d) => DAY_NAME[d]).join(', ');
}
/** One-line description of when a profile applies. */
export function whenLabel(p: PerfProfile): string {
  const parts: string[] = [];
  if (p.apps.length) parts.push(p.apps.length === 1 ? `When ${p.apps[0].name} is open` : `When ${p.apps[0].name} or ${p.apps.length - 1} more is open`);
  if (p.schedule.length) parts.push(`${p.schedule.map(span).join(', ')}${p.when_mining ? ' while mining' : ''}`);
  return parts.join(' · ') || 'Manual only';
}
/** "Turbo · Cool fans · Max limits" — what a profile applies, in one line. */
export function profileSummary(p: Pick<ProfileInput, 'mode' | 'curve' | 'gpu_mode' | 'limits'>): string {
  const curve = p.curve === 'custom' ? 'AI fans' : p.curve ? `${PRESETS.find((x) => x.id === p.curve)?.label ?? p.curve} fans` : null;
  const gpu = p.gpu_mode ? `${p.gpu_mode === 'eco' ? 'Eco' : 'Standard'} GPU` : null;
  const lim = p.limits ? `${p.limits[0].toUpperCase()}${p.limits.slice(1)} limits` : null;
  return [MODE_META[p.mode].label, curve, gpu, lim].filter(Boolean).join(' · ');
}

// ------------------------------------------------------------------ per-profile colour
// Each profile gets its own tint (list tile, timeline block, "On now"), so Gaming and Mining —
// both Turbo — stay distinguishable. Preferred by icon; clashes take the next free colour.
const PALETTE = [
  'oklch(0.64 0.2 25)', // red
  'oklch(0.72 0.15 65)', // amber
  'oklch(0.6 0.16 275)', // indigo
  'oklch(0.65 0.19 350)', // pink
  'oklch(0.66 0.14 160)', // green
  'oklch(0.64 0.13 235)', // blue
  'oklch(0.62 0.09 50)', // brown
  'oklch(0.68 0.13 200)', // teal
];
const ICON_COLOR: Partial<Record<PerfProfile['icon'], number>> = { gamepad: 0, pickaxe: 1, moon: 2, film: 3, coffee: 6, 'trending-up': 5, gauge: 4, bolt: 1 };
export function profileColors(list: Pick<PerfProfile, 'id' | 'icon'>[]): Map<string, string> {
  const used = new Set<number>();
  const out = new Map<string, string>();
  for (const p of list) {
    let i = ICON_COLOR[p.icon] ?? 0;
    for (let k = 0; k < PALETTE.length && used.has(i); k++) i = (i + 1) % PALETTE.length;
    used.add(i);
    out.set(p.id, PALETTE[i]);
  }
  return out;
}
/** Preferred colour for an icon alone (the New Profile sheet, before the profile has an id). */
export const iconColor = (icon: PerfProfile['icon']) => PALETTE[ICON_COLOR[icon] ?? 0];
/** `--tc` / `--tb` custom properties for a tinted tile or block. */
export const tintStyle = (c: string, mix = 18) => `--tc:${c};--tb:color-mix(in srgb, ${c} ${mix}%, transparent)`;

// ------------------------------------------------------------------ overrides
/** Morning boundary for "until tomorrow". */
const MORNING = 6 * 60;
const MAX_OVERRIDE = 720; // agent cap (POST /perf/profiles/override minutes 1-720)
export interface OverrideChoice {
  label: string;
  minutes: number;
  /** "until 7:00 AM" */
  detail: string;
}
/** The two ways to take over: for an hour, or until tomorrow morning (capped by the agent's
 *  12 h limit — past that it's offered as "For 12 Hours"). Overrides never run open-ended. */
export function overrideChoices(now = new Date()): OverrideChoice[] {
  const t = new Date(now);
  t.setHours(Math.floor(MORNING / 60), MORNING % 60, 0, 0);
  if (t.getTime() <= now.getTime()) t.setDate(t.getDate() + 1);
  const toMorning = Math.ceil((t.getTime() - now.getTime()) / 60000);
  const at = (m: number) => clockAt(now.getTime() + m * 60000);
  const out: OverrideChoice[] = [{ label: 'For 1 Hour', minutes: 60, detail: `until ${at(60)}` }];
  if (toMorning <= MAX_OVERRIDE && toMorning > 90) out.push({ label: t.getDate() === now.getDate() ? `Until ${clockAt(t.getTime())}` : 'Until Tomorrow', minutes: toMorning, detail: `until ${clockAt(t.getTime())}` });
  else out.push({ label: 'For 12 Hours', minutes: MAX_OVERRIDE, detail: `until ${at(MAX_OVERRIDE)}` });
  return out;
}

// ------------------------------------------------------------------ next scheduled switch
export interface NextSwitch {
  at: number;
  /** the profile that starts, or null when a block ends and the base mode returns */
  profile: PerfProfile | null;
  /** the profile whose block ends (when `profile` is null) */
  ends: PerfProfile | null;
}
/** The next time the schedule changes what's applied (within the next 2 days). Apps are
 *  unpredictable and ignored; `when_mining` blocks count (they're labelled by the caller). */
export function nextSwitch(list: PerfProfile[], now = new Date()): NextSwitch | null {
  const t0 = now.getTime();
  const mid = new Date(now);
  mid.setHours(0, 0, 0, 0);
  let best: NextSwitch | null = null;
  const consider = (c: NextSwitch) => {
    if (c.at <= t0) return;
    if (!best || c.at < best.at || (c.at === best.at && c.profile && !best.profile)) best = c;
  };
  for (const p of list) {
    if (!p.enabled) continue;
    for (const b of p.schedule) {
      for (let d = -1; d <= 1; d++) {
        const day = new Date(mid);
        day.setDate(day.getDate() + d);
        if (b.days?.length && !b.days.includes(day.getDay())) continue;
        const start = day.getTime() + b.start * 60000;
        const end = day.getTime() + (b.end > b.start ? b.end : b.end + 1440) * 60000;
        consider({ at: start, profile: p, ends: null });
        consider({ at: end, profile: null, ends: p });
      }
    }
  }
  return best;
}

export const blockId = () => 'b' + Math.random().toString(36).slice(2, 8);

/** Shared store so the Performance page summary and the Profiles page stay in sync. */
class ProfilesStore {
  state = $state<ProfilesState | null>(null);
  error = $state<string | null>(null);
  loading = $state(false);

  async load() {
    this.loading = true;
    try {
      this.state = await api.get<ProfilesState>('/perf/profiles');
      this.error = null;
    } catch (e) {
      this.error = e instanceof Error ? e.message : 'Couldn’t load profiles';
    } finally {
      this.loading = false;
    }
  }
  async create(p: ProfileInput): Promise<PerfProfile> {
    const r = await api.post<PerfProfile>('/perf/profiles', p);
    await this.load();
    return r;
  }
  async update(id: string, p: Partial<ProfileInput>): Promise<PerfProfile> {
    if (this.state) this.state = { ...this.state, profiles: this.state.profiles.map((x) => (x.id === id ? { ...x, ...p } : x)) };
    try {
      return await api.put<PerfProfile>(`/perf/profiles/${id}`, p);
    } finally {
      void this.load();
    }
  }
  /** Pause automatic profiles for `minutes` (optionally switching to `mode`). */
  async override(minutes: number, mode?: PerfMode) {
    this.state = await api.post<ProfilesState>('/perf/profiles/override', mode ? { minutes, mode } : { minutes });
    return this.state;
  }
  /** Hand control back to the profiles now. */
  async resume() {
    this.state = await api.del<ProfilesState>('/perf/profiles/override');
    return this.state;
  }
  async remove(id: string) {
    if (this.state) this.state = { ...this.state, profiles: this.state.profiles.filter((x) => x.id !== id) };
    try {
      await api.del(`/perf/profiles/${id}`);
    } finally {
      void this.load();
    }
  }
}
export const profiles = new ProfilesStore();
