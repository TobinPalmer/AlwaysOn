// Keyboard lighting state for the Lighting page and the Performance entry rows: the `lighting`
// topic merged with GET /lighting, optimistic partial updates with rollback.
import { topic } from '$lib/core/live.svelte.js';
import { api } from '$lib/core/api';
import type { LidLighting, LightingState } from './types';

type Settable = Partial<Pick<LightingState, 'mode' | 'color' | 'brightness' | 'speed' | 'battery_off'>>;
type LidSettable = Partial<Pick<LidLighting, 'enabled' | 'animation' | 'brightness' | 'battery_off'>>;

export class LightingCtl {
  live = topic<LightingState>('lighting');
  fetched = $state.raw<LightingState | null>(null);
  error = $state<string | null>(null);
  /** 501 / 404 from GET /lighting: the agent has no lighting support */
  missing = $state(false);

  state = $derived<LightingState | null>(this.live.value ?? this.fetched);
  stale = $derived(this.live.value ? this.live.stale : false);

  async load() {
    try {
      this.fetched = await api.get<LightingState>('/lighting', { timeoutMs: 8000 });
      this.error = null;
      this.missing = false;
    } catch (e) {
      const st = (e as { status?: number }).status;
      if (st === 404 || st === 501) this.missing = true;
      else this.error = (e as Error).message || 'Couldn’t reach the PC';
    }
  }

  mutate(fn: (s: LightingState) => LightingState) {
    this.live.patch(fn);
    if (this.fetched) this.fetched = fn(this.fetched);
  }
  accept(r: LightingState | null | undefined) {
    if (!r || typeof r !== 'object' || !('mode' in r)) return;
    this.live.patch(() => r);
    this.fetched = r;
  }

  async set(p: Settable) {
    const s = this.state;
    if (!s) return;
    const prev: Settable = {};
    for (const k of Object.keys(p) as (keyof Settable)[]) (prev as Record<string, unknown>)[k] = s[k];
    this.mutate((x) => ({ ...x, ...p }));
    try {
      this.accept(await api.post<LightingState>('/lighting', p));
    } catch (e) {
      this.mutate((x) => ({ ...x, ...prev }));
      throw e;
    }
  }
  /** fire-and-forget colour while dragging the hue slider (no rollback; the release call has it) */
  sendColor(color: string) {
    return api.post<LightingState>('/lighting', { color });
  }

  async setLid(p: LidSettable) {
    const lid = this.state?.lid;
    if (!lid) return;
    const prev: LidSettable = {};
    for (const k of Object.keys(p) as (keyof LidSettable)[]) (prev as Record<string, unknown>)[k] = lid[k];
    this.mutate((x) => (x.lid ? { ...x, lid: { ...x.lid, ...p } } : x));
    try {
      this.accept(await api.post<LightingState>('/lighting/lid', p));
    } catch (e) {
      this.mutate((x) => (x.lid ? { ...x, lid: { ...x.lid, ...prev } } : x));
      throw e;
    }
  }
}
