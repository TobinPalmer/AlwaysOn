// Do Not Disturb + Night Light for the Control tab (backend gap; see report):
//   GET  /desktop/dnd            → {enabled, until_ms|null}
//   POST /desktop/dnd            {enabled, minutes?} → same      (Windows Focus / DND, macOS Focus)
//   GET  /display/night-light    → {enabled, strength (0..1)}
//   POST /display/night-light    {enabled, strength?} → same      (Windows Night light, macOS Night Shift)
// Caps: `dnd`, `night_light`. Both are optimistic with rollback.
import { api } from '$lib/core/api';

export interface DndState {
  enabled: boolean;
  until_ms: number | null;
}
export interface NightState {
  enabled: boolean;
  strength: number;
}

class Quick {
  dnd = $state<DndState | null>(null);
  night = $state<NightState | null>(null);

  async load(has: (c: string) => boolean) {
    await Promise.all([
      has('dnd') ? api.get<DndState>('/desktop/dnd', { retries: 0 }).then((d) => (this.dnd = d)).catch(() => {}) : null,
      has('night_light') ? api.get<NightState>('/display/night-light', { retries: 0 }).then((n) => (this.night = n)).catch(() => {}) : null,
    ]);
  }

  async setDnd(enabled: boolean, minutes?: number) {
    const prev = this.dnd;
    this.dnd = { enabled, until_ms: enabled && minutes ? Date.now() + minutes * 60_000 : null };
    try {
      this.dnd = await api.post<DndState>('/desktop/dnd', { enabled, ...(minutes ? { minutes } : {}) });
    } catch (e) {
      this.dnd = prev;
      throw e;
    }
  }

  async setNight(enabled: boolean) {
    const prev = this.night;
    this.night = { strength: prev?.strength ?? 0.5, enabled };
    try {
      this.night = await api.post<NightState>('/display/night-light', { enabled });
    } catch (e) {
      this.night = prev;
      throw e;
    }
  }

  /** Night Light warmth (0..1) from the Display module's slider; turning it up also turns it on. */
  async setNightStrength(strength: number) {
    const prev = this.night;
    this.night = { enabled: true, strength };
    try {
      this.night = await api.post<NightState>('/display/night-light', { enabled: true, strength });
    } catch (e) {
      this.night = prev;
      throw e;
    }
  }
}

export const quick = new Quick();
