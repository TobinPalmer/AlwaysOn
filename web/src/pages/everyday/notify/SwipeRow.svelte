<!--
  A list row with iOS-style swipe actions (leading and/or trailing). Only the foreground moves
  (transform), the actions sit behind it. A long trailing swipe runs the last trailing action.
  Actions are also reachable without swiping (the row's own tap / context menu), so they stay
  inert while hidden.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { rubber, VelocityTracker } from '$lib/core/motion';
  import { swipeOpen, type SwipeAction } from './swipe.svelte.js';

  interface Props {
    id: string;
    leading?: SwipeAction[];
    trailing?: SwipeAction[];
    /** a long trailing swipe runs the last trailing action */
    full?: boolean;
    disabled?: boolean;
    children: Snippet;
  }
  let { id, leading = [], trailing = [], full = true, disabled = false, children }: Props = $props();

  const W = 78;
  let x = $state(0);
  let dragging = $state(false);
  let width = $state(320);
  const lw = $derived(leading.length * W);
  const tw = $derived(trailing.length * W);
  /** past this a release runs the last trailing action */
  const fullAt = $derived(Math.max(tw + 60, width * 0.55));
  const armed = $derived(full && trailing.length > 0 && -x >= fullAt);

  let sx = 0;
  let sy = 0;
  let base = 0;
  let axis: 'x' | 'y' | null = null;
  let pid = -1;
  let moved = false;
  const vt = new VelocityTracker();

  // another row opened (or this one was asked to close)
  $effect(() => {
    if (swipeOpen.id !== id && !dragging && x !== 0) x = 0;
  });

  function down(e: PointerEvent) {
    if (disabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
    sx = e.clientX;
    sy = e.clientY;
    base = x;
    axis = null;
    pid = e.pointerId;
    moved = false;
    vt.reset();
    vt.add(e.clientX, e.clientY);
  }

  function move(e: PointerEvent) {
    if (e.pointerId !== pid) return;
    const dx = e.clientX - sx;
    const dy = e.clientY - sy;
    if (!axis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y';
      if (axis === 'x') {
        dragging = true;
        moved = true;
        swipeOpen.id = id;
        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      }
    }
    if (axis !== 'x') return;
    vt.add(e.clientX, e.clientY);
    let nx = base + dx;
    const max = lw;
    const min = full && trailing.length ? -width : -tw;
    if (nx > max) nx = max + rubber(nx - max, width);
    if (nx < min) nx = min + rubber(nx - min, width);
    x = nx;
  }

  function up(e: PointerEvent) {
    if (e.pointerId !== pid) return;
    pid = -1;
    if (axis !== 'x') return;
    dragging = false;
    const v = vt.velocity.x;
    if (armed && e.type === 'pointerup') {
      x = 0;
      swipeOpen.id = null;
      trailing[trailing.length - 1].run();
      return;
    }
    if (x < 0 && tw && (x < -tw / 2 || v < -500) && v < 300) x = -tw;
    else if (x > 0 && lw && (x > lw / 2 || v > 500) && v > -300) x = lw;
    else x = 0;
    if (x === 0 && swipeOpen.id === id) swipeOpen.id = null;
  }

  /** a swipe isn't a tap */
  function clickCapture(e: MouseEvent) {
    if (moved || x !== 0) {
      e.stopPropagation();
      e.preventDefault();
      moved = false;
      if (!dragging && x !== 0) close();
    }
  }

  function close() {
    x = 0;
    if (swipeOpen.id === id) swipeOpen.id = null;
  }

  function run(a: SwipeAction) {
    close();
    a.run();
  }
</script>

<div class="sw" bind:clientWidth={width}>
  {#if leading.length}
    <div class="side lead" style:background={leading[0].tone} style:opacity={x > 0 ? 1 : 0} inert={x <= 0}>
      {#each leading as a, i (a.label)}
        <Pressable class="act" style="left: {i * W}px; width: {W}px; background: {a.tone}" onclick={() => run(a)} haptic="tick">
          <Icon name={a.icon} size={20} />
          <span>{a.label}</span>
        </Pressable>
      {/each}
    </div>
  {/if}
  {#if trailing.length}
    <div class="side trail" style:background={trailing[trailing.length - 1].tone} style:opacity={x < 0 ? 1 : 0} inert={x >= 0}>
      {#each trailing as a, i (a.label)}
        {@const last = i === trailing.length - 1}
        <Pressable
          class="act {last ? 'last' : ''}"
          style="right: {(trailing.length - 1 - i) * W}px; width: {W}px; background: {a.tone}; opacity: {armed && !last ? 0 : 1}; {last && armed ? `transform: translateX(${x + W}px)` : ''}"
          onclick={() => run(a)}
          haptic={a.tone.includes('bad') ? 'warning' : 'tick'}
        >
          <Icon name={a.icon} size={20} />
          <span>{a.label}</span>
        </Pressable>
      {/each}
    </div>
  {/if}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="fg"
    class:drag={dragging}
    style:transform={x ? `translate3d(${x}px, 0, 0)` : undefined}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
    onclickcapture={clickCapture}
  >
    {@render children()}
  </div>
</div>

<style>
  .sw {
    position: relative;
    overflow: hidden;
    isolation: isolate;
  }
  .fg {
    position: relative;
    z-index: 1;
    background: var(--surface);
    touch-action: pan-y;
    transition: transform var(--dur-spring-snappy) var(--spring-snappy);
  }
  .fg.drag {
    transition: none;
  }
  .side {
    position: absolute;
    inset: 0;
    display: block;
    transition: opacity var(--dur-fast) var(--ease-out);
  }
  .side :global(.act) {
    position: absolute;
    top: 0;
    bottom: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--sp-1);
    color: var(--tile-on-bg);
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    transition:
      opacity var(--dur-fast) var(--ease-out),
      transform var(--dur-spring-snappy) var(--spring-snappy);
  }
  .side :global(.act:focus-visible) {
    outline: 2px solid var(--focus);
    outline-offset: -4px;
  }
  .trail :global(.act.last) {
    will-change: transform;
  }
  :global([data-motion='reduce']) .fg,
  :global([data-motion='reduce']) .side :global(.act) {
    transition: none;
  }
</style>
