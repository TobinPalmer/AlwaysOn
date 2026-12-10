// Smooth typewriter for streamed AI text: deltas arrive in bursts, the visible text advances at an
// adaptive rate (faster when the backlog grows) so it reads like natural typing.
//
//   const tw = new Typewriter();  tw.push(delta) ...  tw.end();   {tw.shown}  {tw.done}
//   const tw = new Typewriter({ maxMs: 600 });   whatever has arrived is fully revealed within 600 ms of
//                                                the first delta (short summaries shouldn't make you wait)

import { onFrame } from './motion';
import { settings } from './settings.svelte.js';

export interface TypewriterOptions {
  /** cap on the total reveal time, measured from the first delta (ms) */
  maxMs?: number;
}

export class Typewriter {
  target = '';
  shown = $state('');
  streaming = $state(false);
  done = $state(false);
  #pos = 0;
  #stop: (() => void) | null = null;
  #maxMs: number | undefined;
  #startedAt = 0;

  constructor(opts: TypewriterOptions = {}) {
    this.#maxMs = opts.maxMs;
  }

  push(delta: string) {
    this.streaming = true;
    if (!this.target) this.#startedAt = performance.now();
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

  /** Show everything that has arrived right away. */
  flush() {
    this.#pos = this.target.length;
    this.shown = this.target;
    if (!this.streaming) this.done = true;
  }

  reset() {
    this.#stop?.();
    this.#stop = null;
    this.target = '';
    this.#pos = 0;
    this.shown = '';
    this.streaming = false;
    this.done = false;
    this.#startedAt = 0;
  }

  #step(dt: number) {
    const backlog = this.target.length - this.#pos;
    if (backlog <= 0) {
      this.#stop = null;
      if (!this.streaming) this.done = true;
      return false;
    }
    // ~55 chars/s baseline, catching up when far behind
    let rate = 55 + backlog * 4;
    if (this.#maxMs != null) {
      const left = this.#maxMs - (performance.now() - this.#startedAt);
      rate = left <= 16 ? Infinity : Math.max(rate, (backlog * 1000) / left);
    }
    this.#pos = Math.min(this.target.length, this.#pos + Math.max(1, Math.round((rate * dt) / 1000)));
    this.shown = this.target.slice(0, this.#pos);
  }
}
