<!--
  First-run coach mark: a small callout bubble pointing at a control people wouldn't otherwise
  discover (e.g. long-press the tab bar for the command bar). Shown once per id — the flag lives in
  settings.coach[id] — and never under automation (navigator.webdriver) unless the URL has `coach=1`,
  so screenshots of other pages stay clean.

    <CoachMark id="tabbar-longpress" anchor={bar} title="Ask or jump anywhere"
      body="Touch and hold the tab bar." action="Try It" onaction={open} />

  `markCoach(id)` (module export) records a hint as learned when the user finds the gesture alone.
-->
<script lang="ts" module>
  import { settings } from '$lib/core/settings.svelte.js';

  export function coachSeen(id: string): boolean {
    return !!settings.current.coach?.[id];
  }
  export function markCoach(id: string) {
    if (coachSeen(id)) return;
    settings.set('coach', { ...settings.current.coach, [id]: true });
  }
  /** Coach marks are suppressed under automation unless the URL opts in with `coach=1`. */
  export function coachAllowed(): boolean {
    if (typeof navigator === 'undefined') return false;
    const forced = /[?&]coach=1\b/.test(location.hash) || /[?&]coach=1\b/.test(location.search);
    return forced || !navigator.webdriver;
  }
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { portal } from '$lib/core/motion';
  import { haptic } from '$lib/core/haptics';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons';

  interface Props {
    id: string;
    title: string;
    body?: string;
    icon?: IconName;
    /** element the bubble points at */
    anchor?: HTMLElement | null;
    /** bubble above (default) or below the anchor */
    placement?: 'top' | 'bottom';
    /** primary action label (e.g. "Try It"); the secondary is always "Got It" */
    action?: string;
    onaction?: () => void;
    ondismiss?: () => void;
    /** wait this long after mount before showing (ms) */
    delay?: number;
  }
  let { id, title, body, icon = 'sparkle', anchor, placement = 'top', action, onaction, ondismiss, delay = 1200 }: Props = $props();

  let show = $state(false);
  let leaving = $state(false);
  let pos = $state({ x: 0, y: 0, arrow: 0 });
  let bubble = $state<HTMLElement>();
  const titleId = `coach-${Math.random().toString(36).slice(2, 8)}`;

  function place() {
    if (!anchor) return;
    const r = anchor.getBoundingClientRect();
    const w = Math.min(320, innerWidth - 32);
    const cx = r.left + r.width / 2;
    const x = Math.max(16, Math.min(innerWidth - 16 - w, cx - w / 2));
    pos = { x, y: placement === 'top' ? innerHeight - r.top + 12 : r.bottom + 12, arrow: Math.max(22, Math.min(w - 22, cx - x)) };
  }

  onMount(() => {
    if (coachSeen(id) || !coachAllowed()) return;
    const t = setTimeout(() => {
      if (coachSeen(id)) return;
      place();
      show = true;
      haptic('light');
    }, delay);
    const onResize = () => show && place();
    addEventListener('resize', onResize);
    return () => {
      clearTimeout(t);
      removeEventListener('resize', onResize);
    };
  });

  // learned elsewhere (e.g. the user found the gesture) → fade out
  $effect(() => {
    if (show && coachSeen(id) && !leaving) finish();
  });

  function finish(cb?: () => void) {
    markCoach(id);
    leaving = true;
    setTimeout(() => {
      show = false;
      leaving = false;
      cb?.();
    }, settings.reducedMotion ? 0 : 160);
  }

  function dismiss() {
    haptic('tick');
    finish(ondismiss);
  }
  function act() {
    haptic('tick');
    finish(onaction);
  }
</script>

{#if show}
  <div
    class="coach material {placement}"
    class:leaving
    use:portal
    bind:this={bubble}
    role="dialog"
    aria-labelledby={titleId}
    style="left:{pos.x}px;{placement === 'top' ? `bottom:${pos.y}px` : `top:${pos.y}px`};--arrow:{pos.arrow}px"
  >
    <div class="head">
      <span class="ic" aria-hidden="true"><Icon name={icon} size={18} stroke={2} /></span>
      <div class="txt">
        <strong id={titleId}>{title}</strong>
        {#if body}<p>{body}</p>{/if}
      </div>
    </div>
    <div class="btns">
      <button class="btn ghost" onclick={dismiss}>Got It</button>
      {#if action}<button class="btn primary" onclick={act}>{action}</button>{/if}
    </div>
    <span class="arrow" aria-hidden="true"></span>
  </div>
{/if}

<style>
  .coach {
    position: fixed;
    z-index: calc(var(--z-tabbar) + 2);
    width: min(320px, calc(100vw - 32px));
    padding: var(--sp-3) var(--sp-3) var(--sp-2);
    border-radius: var(--r-card, 18px);
    box-shadow:
      var(--shadow-float),
      inset 0 0 0 0.5px var(--hairline);
    animation: coach-in var(--dur-spring-snappy) var(--spring-snappy) both;
  }
  .coach.leaving {
    animation: coach-out 160ms var(--ease-exit) both;
  }
  @keyframes coach-in {
    from {
      opacity: 0;
      transform: translateY(calc(10px * var(--dur-move))) scale(calc(1 - 0.06 * var(--dur-move)));
    }
  }
  @keyframes coach-out {
    to {
      opacity: 0;
      transform: translateY(calc(6px * var(--dur-move)));
    }
  }
  .head {
    display: flex;
    gap: var(--sp-3);
    align-items: flex-start;
  }
  .ic {
    flex-shrink: 0;
    width: 32px;
    height: 32px;
    border-radius: 9px;
    display: grid;
    place-items: center;
    background: var(--accent);
    color: var(--on-accent);
  }
  .txt strong {
    display: block;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .txt p {
    margin-top: 2px;
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-2);
  }
  .btns {
    display: flex;
    justify-content: flex-end;
    gap: var(--sp-1);
    margin-top: var(--sp-1);
  }
  .btn {
    min-height: 44px;
    padding: 0 var(--sp-3);
    border-radius: var(--r-pill);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .btn.ghost {
    color: var(--label-2);
  }
  .btn.primary {
    color: var(--accent);
  }
  .btn:active {
    background: var(--fill);
  }
  .arrow {
    position: absolute;
    left: var(--arrow);
    width: 14px;
    height: 14px;
    margin-left: -7px;
    background: inherit;
    -webkit-backdrop-filter: inherit;
    backdrop-filter: inherit;
    transform: rotate(45deg);
    box-shadow: inset -0.5px -0.5px 0 0 var(--hairline);
  }
  .top .arrow {
    bottom: -7px;
    clip-path: polygon(100% 0, 100% 100%, 0 100%);
  }
  .bottom .arrow {
    top: -7px;
    clip-path: polygon(0 0, 100% 0, 0 100%);
    box-shadow: inset 0.5px 0.5px 0 0 var(--hairline);
  }
  @media (prefers-reduced-motion: reduce) {
    .coach,
    .coach.leaving {
      animation-duration: 1ms;
    }
  }
  :global([data-motion='reduce']) .coach {
    animation-duration: 1ms;
  }
</style>
