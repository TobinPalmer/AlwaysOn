// Physics helpers for gestures: an interruptible spring that keeps velocity, a velocity tracker,
// rubber-banding, plus a single shared rAF loop for live visuals (paused when the page is hidden).

import { settings } from './settings.svelte.js';

export interface SpringOptions {
  from: number;
  to: number;
  /** units per second */
  velocity?: number;
  /** stiffness k and damping c (mass 1). Defaults ≈ SwiftUI .snappy */
  stiffness?: number;
  damping?: number;
  /** settle thresholds */
  restDelta?: number;
  restSpeed?: number;
  onUpdate: (value: number, velocity: number) => void;
  onDone?: () => void;
}

/** Presets: response ≈ 0.5s with the given bounce (SwiftUI semantics). */
export const SPRINGS = {
  smooth: { stiffness: 158, damping: 25.1 },
  snappy: { stiffness: 158, damping: 21.4 },
  bouncy: { stiffness: 158, damping: 17.6 },
  sheet: { stiffness: 300, damping: 34 },
  press: { stiffness: 400, damping: 30 },
} as const;

/** Run a damped spring; returns a cancel fn that also reports the current state. */
export function spring(o: SpringOptions): { cancel: () => { value: number; velocity: number } } {
  const k = o.stiffness ?? SPRINGS.snappy.stiffness;
  const c = o.damping ?? SPRINGS.snappy.damping;
  const restDelta = o.restDelta ?? 0.5;
  const restSpeed = o.restSpeed ?? 5;
  let x = o.from;
  let v = o.velocity ?? 0;
  let raf = 0;
  let last = performance.now();
  if (settings.reducedMotion) {
    o.onUpdate(o.to, 0);
    o.onDone?.();
    return { cancel: () => ({ value: o.to, velocity: 0 }) };
  }
  const step = (now: number) => {
    let dt = Math.min(0.064, (now - last) / 1000);
    last = now;
    // sub-step for stability
    while (dt > 0) {
      const h = Math.min(dt, 1 / 240);
      const a = -k * (x - o.to) - c * v;
      v += a * h;
      x += v * h;
      dt -= h;
    }
    if (Math.abs(x - o.to) < restDelta && Math.abs(v) < restSpeed) {
      o.onUpdate(o.to, 0);
      o.onDone?.();
      return;
    }
    o.onUpdate(x, v);
    raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
  return {
    cancel: () => {
      cancelAnimationFrame(raf);
      return { value: x, velocity: v };
    },
  };
}

/** Tracks pointer samples and reports release velocity (px/s) over the last ~100ms. */
export class VelocityTracker {
  #s: { t: number; x: number; y: number }[] = [];
  reset() {
    this.#s = [];
  }
  add(x: number, y: number, t = performance.now()) {
    this.#s.push({ t, x, y });
    while (this.#s.length > 2 && t - this.#s[0].t > 100) this.#s.shift();
  }
  get velocity(): { x: number; y: number } {
    const s = this.#s;
    if (s.length < 2) return { x: 0, y: 0 };
    const a = s[0];
    const b = s[s.length - 1];
    const dt = (b.t - a.t) / 1000 || 1;
    return { x: (b.x - a.x) / dt, y: (b.y - a.y) / dt };
  }
}

/** iOS-style rubber band for overdrag beyond limits. */
export function rubber(overshoot: number, dimension: number, c = 0.55): number {
  const sign = Math.sign(overshoot);
  const x = Math.abs(overshoot);
  return sign * (1 - 1 / ((x * c) / dimension + 1)) * dimension;
}

// ---------------------------------------------------------------------------------------------
// One shared animation loop for live visuals (charts, rolling numbers). Callbacks get (now, dt).
// ---------------------------------------------------------------------------------------------
type FrameFn = (now: number, dt: number) => boolean | void; // return false to unregister
const frameFns = new Set<FrameFn>();
let loopRaf = 0;
let loopLast = 0;
function loop(now: number) {
  const dt = loopLast ? now - loopLast : 16;
  loopLast = now;
  for (const fn of frameFns) if (fn(now, dt) === false) frameFns.delete(fn);
  loopRaf = frameFns.size && document.visibilityState === 'visible' ? requestAnimationFrame(loop) : 0;
  if (!loopRaf) loopLast = 0;
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && frameFns.size && !loopRaf) loopRaf = requestAnimationFrame(loop);
  });
}
export function onFrame(fn: FrameFn): () => void {
  frameFns.add(fn);
  if (!loopRaf && document.visibilityState === 'visible') loopRaf = requestAnimationFrame(loop);
  return () => frameFns.delete(fn);
}

/** Svelte action: toggles `data-pressed` for press feedback (scale/dim via the .press class). */
export function pressable(node: HTMLElement, opts: { disabled?: boolean } = {}) {
  let disabled = opts.disabled ?? false;
  let startX = 0;
  let startY = 0;
  const down = (e: PointerEvent) => {
    if (disabled || e.button > 0) return;
    startX = e.clientX;
    startY = e.clientY;
    node.setAttribute('data-pressed', '');
  };
  const move = (e: PointerEvent) => {
    if (!node.hasAttribute('data-pressed')) return;
    if (Math.hypot(e.clientX - startX, e.clientY - startY) > 10) node.removeAttribute('data-pressed');
  };
  const up = () => node.removeAttribute('data-pressed');
  node.classList.add('press');
  node.addEventListener('pointerdown', down);
  node.addEventListener('pointermove', move, { passive: true });
  node.addEventListener('pointerup', up);
  node.addEventListener('pointercancel', up);
  node.addEventListener('pointerleave', up);
  return {
    update(o: { disabled?: boolean } = {}) {
      disabled = o.disabled ?? false;
    },
    destroy() {
      node.removeEventListener('pointerdown', down);
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', up);
      node.removeEventListener('pointercancel', up);
      node.removeEventListener('pointerleave', up);
    },
  };
}

/** Svelte action: move a node to <body> (sheets, menus, overlays escape transformed ancestors). */
export function portal(node: HTMLElement) {
  document.body.appendChild(node);
  return {
    destroy() {
      node.remove();
    },
  };
}

/** Svelte action: long-press (500ms) → callback; cancels on movement. */
export function longpress(node: HTMLElement, cb: ((e: PointerEvent) => void) | null | undefined) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sx = 0;
  let sy = 0;
  let handler = cb;
  let fired = false;
  const down = (e: PointerEvent) => {
    fired = false;
    if (!handler) return;
    sx = e.clientX;
    sy = e.clientY;
    clearTimeout(timer);
    timer = setTimeout(() => {
      fired = true;
      handler?.(e);
    }, 480);
  };
  const move = (e: PointerEvent) => {
    if (Math.hypot(e.clientX - sx, e.clientY - sy) > 8) clearTimeout(timer);
  };
  const cancel = () => clearTimeout(timer);
  const click = (e: MouseEvent) => {
    if (fired) {
      e.preventDefault();
      e.stopPropagation();
      fired = false;
    }
  };
  const ctx = (e: Event) => {
    if (handler) e.preventDefault();
  };
  node.addEventListener('pointerdown', down);
  node.addEventListener('pointermove', move, { passive: true });
  node.addEventListener('pointerup', cancel);
  node.addEventListener('pointercancel', cancel);
  node.addEventListener('click', click, true);
  node.addEventListener('contextmenu', ctx);
  return {
    update(next: ((e: PointerEvent) => void) | null | undefined) {
      handler = next;
    },
    destroy() {
      clearTimeout(timer);
      node.removeEventListener('pointerdown', down);
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', cancel);
      node.removeEventListener('pointercancel', cancel);
      node.removeEventListener('click', click, true);
      node.removeEventListener('contextmenu', ctx);
    },
  };
}
