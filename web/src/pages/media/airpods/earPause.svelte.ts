// Automatic Ear Detection for PC audio: pause the PC's media when an AirPod comes out of your ear,
// and resume it when it goes back in, like iOS. Client-side for now: it only runs while the
// Bluetooth page is open (backend gap: the agent should own the setting and react to `in_ear`
// changes itself, so it also works with the PWA closed).
//
//   const ear = earPause();          // shared singleton, persisted in localStorage
//   ear.enabled / ear.set(on)
//   $effect(() => ear.observe({ pods, playing: media?.playing, routed: podsOut?.default }));
//
// Rules: only acts when the AirPods are the PC's output and the media app is playing; pauses when
// the number of buds in ear drops; resumes only when *we* paused and the buds are back (and
// nobody pressed play/pause in between).

import { api } from '$lib/core/api';
import { toast } from '$lib/core/toast.svelte.js';
import type { Pods } from './types';

const KEY = 'ao.airpods.earPause';

function load(): boolean {
  try {
    const v = localStorage.getItem(KEY);
    return v == null ? true : v === '1';
  } catch {
    return true;
  }
}

export interface EarInput {
  pods: Pods | null;
  /** PC media is playing (MediaState.playing) */
  playing: boolean | undefined;
  /** the AirPods are the PC's default output */
  routed: boolean | undefined;
}

class EarPause {
  enabled = $state(load());
  /** we paused the PC and are waiting for the buds to go back in */
  pausedByUs = $state(false);
  #prev: number | null = null;
  /** buds in ear when we paused (resume once we're back to this many) */
  #want = 0;
  #busy = false;

  set(on: boolean) {
    this.enabled = on;
    if (!on) this.pausedByUs = false;
    try {
      localStorage.setItem(KEY, on ? '1' : '0');
    } catch {
      /* private mode: in-memory only */
    }
  }

  observe({ pods, playing, routed }: EarInput) {
    const e = pods?.connected ? pods.in_ear : null;
    if (!e) {
      // disconnected / no ear detection: forget the transition state
      this.#prev = null;
      this.pausedByUs = false;
      return;
    }
    const n = (e.left ? 1 : 0) + (e.right ? 1 : 0);
    const prev = this.#prev;
    this.#prev = n;

    // somebody played while the buds were out: it's theirs now
    if (this.pausedByUs && playing && n < this.#want) this.pausedByUs = false;

    if (prev == null || !this.enabled || this.#busy) return;
    if (n < prev && playing && routed) void this.#pause(prev, pods?.name);
    else if (n > prev && this.pausedByUs && n >= this.#want && !playing) void this.#resume();
  }

  async #pause(want: number, name?: string | null) {
    this.#busy = true;
    try {
      await api.post('/media/pause');
      this.pausedByUs = true;
      this.#want = want;
      toast.show(`Paused · ${name ?? 'AirPods'} out of your ear`, { icon: 'pause' });
    } catch {
      /* best effort: the user can still pause by hand */
    } finally {
      this.#busy = false;
    }
  }

  async #resume() {
    this.#busy = true;
    try {
      await api.post('/media/play');
    } catch {
      /* ignore */
    } finally {
      this.pausedByUs = false;
      this.#busy = false;
    }
  }
}

let inst: EarPause | null = null;
export const earPause = () => (inst ??= new EarPause());
