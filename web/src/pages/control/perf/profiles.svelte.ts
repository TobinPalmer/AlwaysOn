// Performance profiles: per-app/game and scheduled bundles of mode + fan curve + GPU mode + power
// limits preset. The agent switches to a profile when one of its apps starts (highest priority),
// during one of its schedule blocks, and back to the base mode when nothing matches.
//
// Backend gap (mocked in pages/control/mock/perf.ts):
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
import type { Pair } from '../curve';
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
