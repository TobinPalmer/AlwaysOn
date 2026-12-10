<!--
  (Weather copy of everyday/files/SwipeRow — kept local so page dirs stay independent.)
  iOS Mail/Files style swipe actions around a list row.
  Leading swipe (→) reveals one action (Favorite); trailing swipe (←) reveals up to two (Share,
  Delete). A full trailing swipe past ~60% runs the last (destructive) action. Vertical scrolling
  is untouched (touch-action: pan-y + axis lock). One open row at a time via the shared store.
-->
<script lang="ts" module>
  import type { IconName } from '$lib/ui/icons';
  export interface SwipeAction {
    label: string;
    icon: IconName;
    tone: 'bad' | 'accent' | 'warn' | 'gray' | 'good';
    run: () => void;
    /** filled glyph (e.g. a starred star) */
    filled?: boolean;
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { rubber } from '$lib/core/motion';
  import { swipe } from './swipe.svelte.js';

  interface Props {
    id: string;
    leading?: SwipeAction | null;
    trailing?: SwipeAction[];
    disabled?: boolean;
    children: Snippet;
  }
  let { id, leading = null, trailing = [], disabled = false, children }: Props = $props();

  const W = 76; // px per action button
  const LW = 84;
  const TW = $derived(trailing.length * W);

  let el = $state<HTMLElement>();
  let x = $state(0);
  let dragging = $state(false);
  let full = $state(false); // past the full-swipe threshold
  /** which action panel is mounted; kept until the row has settled back to 0 */
  let side = $state<'l' | 't' | null>(null);
  let settleT: ReturnType<typeof setTimeout> | null = null;
  $effect(() => {
    if (x !== 0 || dragging) return;
    if (settleT) clearTimeout(settleT);
    settleT = setTimeout(() => {
      if (x === 0 && !dragging) side = null;
    }, 620);
  });
  let width = 360;

  $effect(() => {
    if (swipe.open !== id && !dragging) x = 0;
  });
  $effect(() => {
    if (disabled) {
      x = 0;
      if (swipe.open === id) swipe.open = null;
    }
  });

  let sx = 0;
  let sy = 0;
  let base = 0;
  let axis: 'x' | 'y' | null = null;
  let lastX = 0;
  let lastT = 0;
  let vx = 0;
  let suppress = false;
  let tracking = false;

  function down(e: PointerEvent) {
    if (disabled || e.button !== 0) return;
    tracking = true;
    sx = lastX = e.clientX;
    sy = e.clientY;
    lastT = performance.now();
    vx = 0;
    base = x;
    axis = null;
    width = el?.offsetWidth || 360;
  }
  function move(e: PointerEvent) {
    if (!tracking) return;
    if (e.pointerType === 'mouse' && !(e.buttons & 1)) return;
    const dx = e.clientX - sx;
    const dy = e.clientY - sy;
    if (!axis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y';
      if (axis === 'x') {
        if ((dx > 0 && !leading && base >= 0) || (dx < 0 && !trailing.length && base <= 0)) {
          axis = 'y';
          return;
        }
        dragging = true;
        swipe.open = id;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      }
    }
    if (axis !== 'x') return;
    e.preventDefault();
    const t = performance.now();
    vx = (e.clientX - lastX) / Math.max(1, t - lastT);
    lastX = e.clientX;
    lastT = t;
    let nx = base + dx;
    const maxL = leading ? width * 0.7 : 0;
    const maxT = trailing.length ? width * 0.85 : 0;
    if (nx > maxL) nx = maxL + rubber(nx - maxL, 120);
    if (nx < -maxT) nx = -maxT - rubber(-maxT - nx, 120);
    x = nx;
    if (nx > 0.5) side = 'l';
    else if (nx < -0.5) side = 't';
    const f = (nx < 0 && -nx > Math.max(TW + 40, width * 0.6)) || (nx > 0 && nx > Math.max(LW + 40, width * 0.45));
    if (f !== full) {
      full = f;
      haptic(f ? 'medium' : 'light');
    }
  }
  function up() {
    tracking = false;
    if (!dragging) return;
    dragging = false;
    suppress = true;
    setTimeout(() => (suppress = false), 80);
    if (full) {
      full = false;
      if (x < 0) {
        const a = trailing.at(-1);
        x = -width; // fly out, the list's out:slide collapses the row
        swipe.open = null;
        a?.run();
        setTimeout(() => (x = 0), 400);
      } else if (leading) {
        x = 0;
        swipe.open = null;
        leading.run();
      }
      return;
    }
    let target = 0;
    if (x < 0) target = vx < -0.35 || (vx < 0.35 && -x > TW / 2) ? -TW : 0;
    else if (x > 0) target = vx > 0.35 || (vx > -0.35 && x > LW / 2) ? LW : 0;
    x = target;
    if (target) haptic('tick');
    if (!target && swipe.open === id) swipe.open = null;
  }
  function clickCapture(e: MouseEvent) {
    if (suppress) {
      e.stopPropagation();
      e.preventDefault();
    } else if (x !== 0) {
      e.stopPropagation();
      e.preventDefault();
      close();
    }
  }
  function close() {
    x = 0;
    if (swipe.open === id) swipe.open = null;
  }
  function act(a: SwipeAction) {
    haptic('select');
    close();
    a.run();
  }
</script>

<div class="sw" bind:this={el} class:drag={dragging}>
  {#if leading && side === 'l'}
    <div class="lead tone-{leading.tone}" style="width:{Math.max(LW, x)}px">
      <button class="sa" class:fullx={full} style="min-width:{LW}px" tabindex="-1" onclick={() => leading && act(leading)}>
        <span class:filled={leading.filled}><Icon name={leading.icon} size={20} stroke={2.1} /></span>
        <span class="sl">{leading.label}</span>
      </button>
    </div>
  {/if}
  {#if trailing.length && side === 't'}
    <div class="trail" style="width:{Math.max(TW, -x)}px">
      {#each trailing as a, i (a.label)}
        <button
          class="sa tone-{a.tone}"
          class:grow={full && i === trailing.length - 1}
          class:shrink={full && i !== trailing.length - 1}
          tabindex="-1"
          onclick={() => act(a)}
        >
          <span class:filled={a.filled}><Icon name={a.icon} size={20} stroke={2.1} /></span>
          <span class="sl">{a.label}</span>
        </button>
      {/each}
    </div>
  {/if}
  <div
    class="fg"
    style="transform:translate3d({x}px,0,0)"
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
    onclickcapture={clickCapture}
    role="presentation"
  >
    {@render children()}
  </div>
</div>

<style>
  .sw {
    position: relative;
    overflow: hidden;
  }
  .fg {
    position: relative;
    background: var(--surface);
    touch-action: pan-y;
    transition: transform var(--dur-spring-snappy) var(--spring-snappy);
    will-change: transform;
  }
  .drag .fg {
    transition: none;
  }
  .lead,
  .trail {
    position: absolute;
    top: 0;
    bottom: 0;
    display: flex;
    overflow: hidden;
  }
  .lead {
    left: 0;
    justify-content: flex-start;
    background: var(--tone);
  }
  .trail {
    right: 0;
  }
  .sa {
    flex: 1 1 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    border: 0;
    padding: 0 6px;
    color: #fff;
    background: var(--tone);
    font: inherit;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    transition: flex-grow 220ms var(--ease-out);
  }
  .lead .sa {
    flex: none;
    background: none;
  }
  .lead .sa.fullx {
    margin-left: auto;
  }
  .sa.grow {
    flex-grow: 12;
  }
  .sa.shrink {
    flex-grow: 0.0001;
    padding: 0;
    overflow: hidden;
  }
  .sl {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .filled :global(svg path) {
    fill: currentColor;
  }
  .tone-bad {
    --tone: var(--bad);
  }
  .tone-accent {
    --tone: var(--accent);
  }
  .tone-warn {
    --tone: var(--warn);
  }
  .tone-good {
    --tone: var(--good);
  }
  .tone-gray {
    --tone: oklch(0.6 0.012 var(--hue, 250));
  }
  :global([data-motion='reduce']) .fg,
  :global([data-motion='reduce']) .sa {
    transition: none;
  }
</style>
