<!-- Mail-style swipe actions for one update row. Drag right reveals the leading action (Update), drag left the
     trailing one (Skip version); a long drag past ~55% commits it. Transform-only, vertical scroll keeps working
     (touch-action: pan-y + intent detection), a drag never turns into a tap, and the actions are also in the
     row's long-press menu so nothing is swipe-only. -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import type { SwipeAction } from './model';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte.js';

  interface Props {
    leading?: SwipeAction | null;
    trailing?: SwipeAction | null;
    disabled?: boolean;
    children: Snippet;
  }
  let { leading = null, trailing = null, disabled = false, children }: Props = $props();

  const OPEN = 88;
  let host = $state<HTMLDivElement>();
  let x = $state(0);
  let dragging = $state(false);
  let open = $state<0 | 1 | -1>(0);
  let sx = 0;
  let sy = 0;
  let base = 0;
  let decided: 'h' | 'v' | null = null;
  let pid = -1;
  let suppress = false;
  let width = 1;

  const armed = $derived(Math.abs(x) > width * 0.55);

  function rubber(v: number) {
    const lim = width * 0.92;
    return Math.abs(v) <= lim ? v : Math.sign(v) * (lim + (Math.abs(v) - lim) * 0.25);
  }

  function down(e: PointerEvent) {
    if (disabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
    sx = e.clientX;
    sy = e.clientY;
    base = open * OPEN;
    decided = null;
    pid = e.pointerId;
    width = host?.offsetWidth || 320;
  }
  function move(e: PointerEvent) {
    if (e.pointerId !== pid || decided === 'v') return;
    const dx = e.clientX - sx;
    const dy = e.clientY - sy;
    if (!decided) {
      if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx)) {
        decided = 'v';
        return;
      }
      if (Math.abs(dx) < 8) return;
      decided = 'h';
      dragging = true;
      host?.setPointerCapture(e.pointerId);
    }
    let v = base + dx;
    if (!leading && v > 0) v = v * 0.15;
    if (!trailing && v < 0) v = v * 0.15;
    const was = armed;
    x = rubber(v);
    // Android-only buzz (iOS haptics need a real tap): marks the commit threshold like Mail
    if (armed !== was) haptic('tick', false);
  }
  function up(e: PointerEvent) {
    if (e.pointerId !== pid) return;
    pid = -1;
    if (decided !== 'h') return;
    suppress = true;
    dragging = false;
    const act = x > 0 ? leading : trailing;
    if (act && armed) {
      x = Math.sign(x) * width;
      open = 0;
      setTimeout(() => {
        act.run();
        x = 0;
      }, settings.reducedMotion ? 0 : 220);
    } else if (act && Math.abs(x) > 40) {
      open = x > 0 ? 1 : -1;
      x = open * OPEN;
    } else close();
  }
  function close() {
    open = 0;
    x = 0;
  }
  function clickCapture(e: MouseEvent) {
    // the click that ends a drag, or a tap on an open row, only closes it
    if (suppress || open) {
      const inAction = (e.target as Element).closest('.sw-act');
      if (!inAction || suppress) {
        e.stopPropagation();
        e.preventDefault();
        if (!suppress) close();
      }
    }
    suppress = false;
  }

  $effect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (host && !host.contains(e.target as Node)) close();
    };
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  });
  $effect(() => {
    if (disabled) close();
  });
</script>

<div
  class="sw"
  class:dragging
  bind:this={host}
  onpointerdown={down}
  onpointermove={move}
  onpointerup={up}
  onpointercancel={up}
  onclickcapture={clickCapture}
  role="presentation"
>
  {#if leading && x > 0}
    <div class="sw-act lead {leading.tone}" style:--w="{Math.max(x, 0)}px">
      <Pressable class="sw-btn" feedback="none" label={leading.label} onclick={() => (close(), leading.run())}>
        <span class="sw-in" class:armed><Icon name={leading.icon} size={20} stroke={2.2} /><span class="sw-l">{leading.label}</span></span>
      </Pressable>
    </div>
  {/if}
  {#if trailing && x < 0}
    <div class="sw-act trail {trailing.tone}" style:--w="{Math.max(-x, 0)}px">
      <Pressable class="sw-btn" feedback="none" label={trailing.label} onclick={() => (close(), trailing.run())}>
        <span class="sw-in" class:armed><Icon name={trailing.icon} size={20} stroke={2.2} /><span class="sw-l">{trailing.label}</span></span>
      </Pressable>
    </div>
  {/if}
  <div class="sw-fg" style:transform={x ? `translate3d(${x}px,0,0)` : undefined}>
    {@render children()}
  </div>
</div>

<style>
  .sw {
    position: relative;
    overflow: hidden;
    touch-action: pan-y;
  }
  .sw-fg {
    position: relative;
    background: var(--surface);
    transition: transform var(--dur-spring-snappy) var(--spring-snappy);
  }
  .dragging .sw-fg {
    transition: none;
  }
  .sw-act {
    position: absolute;
    top: 0;
    bottom: 0;
    width: var(--w);
    display: flex;
    overflow: hidden;
  }
  .sw-act.lead {
    left: 0;
    justify-content: flex-start;
  }
  .sw-act.trail {
    right: 0;
    justify-content: flex-end;
  }
  .sw-act.accent {
    background: var(--accent);
    color: var(--on-accent);
  }
  .sw-act.gray {
    background: var(--label-3);
    color: var(--on-accent);
  }
  .sw-act.warn {
    background: var(--warn);
    color: var(--on-accent);
  }
  .sw-act :global(.sw-btn) {
    width: 100%;
    min-width: 88px;
    height: 100%;
    display: flex;
    align-items: center;
  }
  .lead :global(.sw-btn) {
    justify-content: flex-start;
  }
  .trail :global(.sw-btn) {
    justify-content: flex-end;
  }
  .sw-in {
    width: 88px;
    flex: none;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    transition: transform var(--dur-fast) var(--ease-out);
  }
  .sw-in.armed {
    transform: scale(1.06);
  }
  .sw-l {
    white-space: nowrap;
  }
</style>
