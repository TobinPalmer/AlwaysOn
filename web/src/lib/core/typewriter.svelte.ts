// Smooth typewriter for streamed AI text: deltas arrive in bursts, the visible text advances at an
// adaptive rate (faster when the backlog grows) so it reads like natural typing.
//
//   const tw = new Typewriter();  tw.push(delta) ...  tw.end();   {tw.shown}  {tw.done}

import { onFrame } from './motion';
import { settings } from './settings.svelte';

export class Typewriter {
  target = '';
  shown = $state('');
  streaming = $state(false);
  done = $state(false);
  #pos = 0;
  #stop: (() => void) | null = null;

  push(delta: string) {
    this.streaming = true;
    this.target += delta;
    if (settings.reducedMotion) {
      this.#pos = this.target.length;
      this.shown = this.target;
      return;
    }
    if (!this.#stop) this.#stop = onFrame((_t, dt) => this.#step(dt));
  }

  end() {
    this.streaming = false;
    if (this.#pos >= this.target.length) this.done = true;
  }

  reset() {
    this.#stop?.();
    this.#stop = null;
    this.target = '';
    this.#pos = 0;
    this.shown = '';
    this.streaming = false;
    this.done = false;
  }

  #step(dt: number) {
    const backlog = this.target.length - this.#pos;
    if (backlog <= 0) {
      this.#stop = null;
      if (!this.streaming) this.done = true;
      return false;
    }
    // ~55 chars/s baseline, catching up when far behind
    const rate = 55 + backlog * 4;
    this.#pos = Math.min(this.target.length, this.#pos + Math.max(1, Math.round((rate * dt) / 1000)));
    this.shown = this.target.slice(0, this.#pos);
  }
}
