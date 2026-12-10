<!--
  List row with Mail-style swipe actions: drag right to reveal the leading action (e.g. Pin), left for
  the trailing one (e.g. Delete). Release past half the button to keep it open; drag past ~55% of
  the row (or flick) to run it straight away ("full swipe"). Long-press / right-click still opens the
  context menu, so every action has a non-gesture path too. Only one row stays open at a time.
-->
<script lang="ts" module>
  import type { IconName } from '$lib/ui/icons';

  export interface SwipeAction {
    label: string;
    icon?: IconName;
    tone: 'bad' | 'warn' | 'accent' | 'neutral';
    /** full swipe runs it without a second tap */
    full?: boolean;
    /** full swipe animates the row off screen first (delete) */
    removes?: boolean;
    run: () => void;
  }

  let closeOpen: (() => void) | null = null;
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { rubber } from '$lib/core/motion';
  import { settings } from '$lib/core/settings.svelte.js';

  interface Props {
    leading?: SwipeAction;
    trailing?: SwipeAction;
    menu?: MenuItem[];
    menuTitle?: string;
    /** accessible name of the row */
    label: string;
    onclick?: () => void;
    /** tinted background (current chat) */
    selected?: boolean;
    /** peek the trailing (else leading) action once, to teach the gesture (caller tracks "seen") */
    hint?: boolean;
    children: Snippet;
  }
  let { leading, trailing, menu, menuTitle, label, onclick, selected = false, hint = false, children }: Props = $props();

  const ACT = 80;

  let el = $state<HTMLDivElement>();
  let x = $state(0);
  let dragging = $state(false);
  let gone = $state(false);
  let armed = $state<'l' | 'r' | null>(null);
  let width = 360;

  let sx = 0;
  let sy = 0;
  let base = 0;
  let axis: 'x' | 'y' | null = null;
  let lastX = 0;
  let lastT = 0;
  let vx = 0;
  let suppress = false;
  let tracking = false;

  const fullAt = () => width * 0.55;

  function close() {
    x = 0;
    armed = null;
    if (closeOpen === close) closeOpen = null;
  }

  function down(e: PointerEvent) {
    if (e.button !== 0 || gone) return;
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
        if (closeOpen && closeOpen !== close) closeOpen();
        dragging = true;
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
    // no action on that side: rubber-band back
    if (nx > 0 && !leading) nx = rubber(nx, 80);
    else if (nx < 0 && !trailing) nx = -rubber(-nx, 80);
    else if (nx > 0 && !leading?.full && nx > ACT) nx = ACT + rubber(nx - ACT, 120);
    else if (nx < 0 && !trailing?.full && nx < -ACT) nx = -ACT - rubber(-ACT - nx, 120);
    x = nx;
    const next = nx > fullAt() && leading?.full ? 'l' : nx < -fullAt() && trailing?.full ? 'r' : null;
    if (next !== armed) {
      armed = next;
      haptic(next ? 'medium' : 'light');
    }
  }

  function up() {
    tracking = false;
    if (!dragging) return;
    dragging = false;
    suppress = true;
    setTimeout(() => (suppress = false), 60);
    if (armed === 'l' && leading) return fire(leading, 'l');
    if (armed === 'r' && trailing) return fire(trailing, 'r');
    if (x > 0 && leading) {
      const openIt = vx > 0.35 || (vx > -0.35 && x > ACT / 2);
      x = openIt ? ACT : 0;
      if (openIt) {
        closeOpen = close;
        haptic('tick');
      }
    } else if (x < 0 && trailing) {
      const openIt = vx < -0.35 || (vx < 0.35 && x < -ACT / 2);
      x = openIt ? -ACT : 0;
      if (openIt) {
        closeOpen = close;
        haptic('tick');
      }
    } else x = 0;
  }

  function fire(a: SwipeAction, side: 'l' | 'r') {
    armed = null;
    if (closeOpen === close) closeOpen = null;
    if (a.removes) {
      haptic('heavy');
      gone = true;
      x = side === 'l' ? width : -width;
      setTimeout(a.run, settings.reducedMotion ? 0 : 240);
      return;
    }
    haptic('success');
    x = 0;
    a.run();
  }

  function tap() {
    if (suppress) return;
    if (x !== 0) return close();
    onclick?.();
  }

  function key(e: KeyboardEvent) {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onclick?.();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && trailing) {
      e.preventDefault();
      trailing.run();
    } else if (e.key === 'Escape') close();
  }

  const reveal = $derived(Math.abs(x));

  // Which action sits under the row. It stays mounted while the front springs back to 0, so a closing
  // row never shows a blank strip; cleared on the front's transitionend (or at once with no animation).
  let side = $state<'l' | 'r' | null>(null);
  $effect(() => {
    if (x > 0) side = 'l';
    else if (x < 0) side = 'r';
    else if (dragging || settings.reducedMotion) side = null;
  });
  function settled(e: TransitionEvent) {
    if (e.target === e.currentTarget && e.propertyName === 'transform' && x === 0) side = null;
  }

  // one-time swipe hint: the row slides open a little and springs back (transform only)
  $effect(() => {
    if (!hint || settings.reducedMotion || (!trailing && !leading)) return;
    const peek = trailing ? -64 : 64;
    const a = setTimeout(() => {
      if (!dragging && x === 0) x = peek;
    }, 650);
    const b = setTimeout(() => {
      if (!dragging && x === peek) x = 0;
    }, 1500);
    return () => {
      clearTimeout(a);
      clearTimeout(b);
    };
  });
</script>

{#snippet action(a: SwipeAction, side: 'l' | 'r')}
  <button
    class="act {side} tone-{a.tone}"
    class:armed={armed === side}
    style="width:{Math.max(ACT, reveal)}px"
    tabindex="-1"
    aria-hidden={reveal < ACT / 2}
    onclick={() => fire(a, side)}
  >
    <span class="ai">
      {#if a.icon}<Icon name={a.icon} size={20} stroke={2.1} />{/if}
      <span class="al">{a.label}</span>
    </span>
  </button>
{/snippet}

<ContextMenu items={menu ?? []} title={menuTitle} disabled={!menu?.length || dragging}>
  <div class="swipe" class:gone bind:this={el}>
    {#if leading && side === 'l'}{@render action(leading, 'l')}{/if}
    {#if trailing && side === 'r'}{@render action(trailing, 'r')}{/if}
    <div
      class="front"
      class:dragging
      class:selected
      style="transform:translate3d({x}px,0,0)"
      role="button"
      tabindex="0"
      aria-label={label}
      aria-current={selected ? 'true' : undefined}
      onpointerdown={down}
      onpointermove={move}
      onpointerup={up}
      onpointercancel={up}
      onclick={tap}
      onkeydown={key}
      ontransitionend={settled}
      ontransitioncancel={settled}
    >
      {@render children()}
    </div>
  </div>
</ContextMenu>

<style>
  .swipe {
    position: relative;
    overflow: hidden;
    transition: opacity 240ms var(--ease-out);
  }
  .swipe.gone {
    opacity: 0;
  }
  .front {
    position: relative;
    background: var(--surface);
    touch-action: pan-y;
    cursor: pointer;
    user-select: none;
    -webkit-user-select: none;
    -webkit-tap-highlight-color: transparent;
    transition:
      transform 460ms var(--spring-snappy),
      background-color 250ms;
  }
  .front.selected {
    background: color-mix(in oklch, var(--accent) 12%, var(--surface));
  }
  .front.dragging {
    transition: none;
  }
  .front:active:not(.dragging) {
    background: var(--surface-2);
    transition:
      transform 460ms var(--spring-snappy),
      background-color 0ms;
  }
  .front:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .act {
    position: absolute;
    top: 0;
    bottom: 0;
    display: flex;
    align-items: center;
    border: 0;
    padding: 0;
    color: #fff;
    font: inherit;
    cursor: pointer;
  }
  .act.l {
    left: 0;
    justify-content: flex-start;
  }
  .act.r {
    right: 0;
    justify-content: flex-end;
  }
  .ai {
    width: 80px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
  }
  /* armed full swipe: the label rides with the row's edge (Mail) */
  .act.l.armed {
    justify-content: flex-end;
  }
  .act.r.armed {
    justify-content: flex-start;
  }
  .al {
    font-size: var(--fs-caption1, 0.706rem);
    font-weight: var(--w-semibold);
    white-space: nowrap;
  }
  .tone-bad {
    background: var(--bad);
  }
  .tone-warn {
    background: oklch(0.74 0.15 70);
  }
  .tone-accent {
    background: var(--accent);
    color: var(--on-accent);
  }
  .tone-neutral {
    background: oklch(0.56 0.012 var(--hue));
  }
  :global([data-motion='reduce']) .front,
  :global([data-motion='reduce']) .swipe {
    transition: none;
  }
</style>
