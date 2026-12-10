// Svelte transitions for the Apps page, all gated on the Reduce Motion setting: with it on,
// movement (slides, scales, FLIP reflows) becomes a plain opacity cross-fade. Transform and
// opacity only, so they stay on the compositor.
import { cubicOut } from 'svelte/easing';
import type { TransitionConfig } from 'svelte/transition';
import { settings } from '$lib/core/settings.svelte.js';

export const reduced = () => settings.reducedMotion;

/** FLIP duration for `animate:flip`: 0 (instant reflow, the leaving row cross-fades) with Reduce Motion */
export const flipMs = (ms: number) => (reduced() ? 0 : ms);

/** a list row leaving (closed window, ended plan step): slides left and settles, or just fades */
export function rowOut(_n: Element, o: { duration?: number } = {}): TransitionConfig {
  if (reduced()) return { duration: 160, css: (t) => `opacity:${t}` };
  return { duration: o.duration ?? 260, easing: cubicOut, css: (t, u) => `opacity:${t};transform:translate3d(${(-u * 28).toFixed(2)}px,0,0) scale(${(1 - u * 0.03).toFixed(4)})` };
}

/** a tile appearing (before → after preview): pops in from 60 %, or fades */
export function tileIn(_n: Element, o: { delay?: number } = {}): TransitionConfig {
  if (reduced()) return { delay: o.delay ?? 0, duration: 160, css: (t) => `opacity:${t}` };
  return { delay: o.delay ?? 0, duration: 300, easing: cubicOut, css: (t) => `opacity:${t};transform:scale(${(0.6 + 0.4 * t).toFixed(4)})` };
}

/** a tile leaving: shrinks away, or fades */
export function tileOut(_n: Element): TransitionConfig {
  if (reduced()) return { duration: 140, css: (t) => `opacity:${t}` };
  return { duration: 200, easing: cubicOut, css: (t) => `opacity:${t};transform:scale(${(0.6 + 0.4 * t).toFixed(4)})` };
}

/** a block cross-fading in (narrative swapped for the step-derived summary, plan card) */
export function fadeIn(_n: Element, o: { duration?: number; y?: number } = {}): TransitionConfig {
  if (reduced() || !o.y) return { duration: o.duration ?? 200, css: (t) => `opacity:${t}` };
  const y = o.y;
  return { duration: o.duration ?? 280, easing: cubicOut, css: (t, u) => `opacity:${t};transform:translate3d(0,${(u * y).toFixed(2)}px,0)` };
}
