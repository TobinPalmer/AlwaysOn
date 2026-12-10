<!--
  List row with an iOS-style trailing swipe-to-delete (pattern from pages/media/camera/SwipeDelete).
  A short swipe left reveals Delete; a long swipe past ~45% (or a fast flick) commits: the row flies
  out and the parent removes it. Tap = onselect. `trailing` renders accessory buttons that slide with
  the row but stay their own tap targets. One row open at a time: the parent owns `open`.
  Delete / Backspace on the focused row also delete.
    <SwipeRow open={openId === id} onopenchange={(o) => (openId = o ? id : null)} ondelete={…} onselect={…} label="…">
      …row content…
      {#snippet trailing()}<button …>…</button>{/snippet}
    </SwipeRow>
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { rubber } from '$lib/core/motion';

  interface Props {
    open: boolean;
    onopenchange: (open: boolean) => void;
    ondelete: () => void;
    onselect?: () => void;
    label: string;
    class?: string;
    children: Snippet;
    trailing?: Snippet;
  }
  let { open, onopenchange, ondelete, onselect, label, class: cls = '', children, trailing }: Props = $props();

  const ACT = 84;
  let el = $state<HTMLDivElement>();
  let x = $state(0);
  let dragging = $state(false);
  let armed = $state(false);
  let gone = $state(false);

  $effect(() => {
    if (!dragging && !gone) x = open ? -ACT : 0;
  });

  // keep the red action out of the paint while closed (no sliver at rounded corners)
  let settling = $state(false);
  let prevX = 0;
  $effect(() => {
    if (prevX !== 0 && x === 0) {
      settling = true;
      setTimeout(() => (settling = false), 480);
    }
    prevX = x;
  });
  const showAct = $derived(x !== 0 || dragging || settling);

  let sx = 0;
  let sy = 0;
  let base = 0;
  let axis: 'x' | 'y' | null = null;
  let lastX = 0;
  let lastT = 0;
  let vx = 0;
  let tracking = false;
  let suppress = false;
  const width = () => el?.offsetWidth ?? 360;
  const fullAt = () => Math.max(ACT * 1.6, width() * 0.45);

  function down(e: PointerEvent) {
    if (e.button !== 0 || gone) return;
    tracking = true;
    sx = lastX = e.clientX;
    sy = e.clientY;
    lastT = performance.now();
    vx = 0;
    base = x;
    axis = null;
  }
  function move(e: PointerEvent) {
    if (!tracking) return;
    const dx = e.clientX - sx;
    const dy = e.clientY - sy;
    if (!axis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y';
      if (axis === 'y') {
        tracking = false;
        return;
      }
      dragging = true;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    }
    e.preventDefault();
    const t = performance.now();
    vx = (e.clientX - lastX) / Math.max(1, t - lastT);
    lastX = e.clientX;
    lastT = t;
    let nx = base + dx;
    if (nx > 0) nx = rubber(nx, 60);
    x = nx;
    const next = x < -fullAt();
    if (next !== armed) {
      armed = next;
      haptic(next ? 'medium' : 'tick');
    }
  }
  function up() {
    tracking = false;
    if (!dragging) return;
    dragging = false;
    suppress = true;
    setTimeout(() => (suppress = false), 60);
    if (armed || vx < -1.1) {
      armed = false;
      commit();
      return;
    }
    const o = x < 0 && (vx < -0.35 || (vx < 0.35 && x < -ACT / 2));
    x = o ? -ACT : 0;
    if (o !== open) {
      if (o) haptic('tick');
      onopenchange(o);
    }
  }
  function commit() {
    haptic('warning');
    gone = true;
    x = -width();
    setTimeout(() => {
      onopenchange(false);
      ondelete();
      gone = false;
      x = 0;
    }, 220);
  }
  function tap() {
    if (suppress) return;
    if (open) onopenchange(false);
    else onselect?.();
  }
  /** taps on trailing buttons after a drag (or while open) shouldn't fire them */
  function guard(e: MouseEvent) {
    if (suppress || open) {
      e.stopPropagation();
      e.preventDefault();
      if (open && !suppress) onopenchange(false);
    }
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onselect?.();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      commit();
    }
  }
</script>

<div class="sw {cls}" bind:this={el} class:gone>
  <button class="act" class:armed class:hide={!showAct} tabindex="-1" style="width:{Math.max(ACT, -x)}px" onclick={commit} aria-label="Delete">
    <span class="ai"><Icon name="trash" size={20} stroke={2.2} />Delete</span>
  </button>
  <div
    class="front"
    class:dragging
    role="presentation"
    style:transform={x || dragging ? `translate3d(${x}px,0,0)` : 'none'}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
    ontransitionend={(e) => e.propertyName === 'transform' && (settling = false)}
  >
    <div class="main" role="button" tabindex="0" aria-label={label} onclick={tap} onkeydown={key}>
      {@render children()}
    </div>
    {#if trailing}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div class="trail" role="presentation" onclickcapture={guard}>{@render trailing()}</div>
    {/if}
  </div>
</div>

<style>
  .sw {
    position: relative;
    overflow: hidden;
  }
  .act {
    position: absolute;
    top: 0;
    bottom: 0;
    right: 0;
    display: flex;
    align-items: center;
    justify-content: flex-start;
    border: 0;
    padding: 0;
    background: var(--bad);
    color: #fff;
    font: inherit;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .act.hide {
    visibility: hidden;
  }
  .ai {
    flex: none;
    width: 84px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    transition: transform 260ms var(--spring-snappy, var(--ease-out));
  }
  .act.armed .ai {
    transform: scale(1.08);
  }
  .front {
    position: relative;
    display: flex;
    align-items: center;
    background: var(--surface);
    touch-action: pan-y;
    transition: transform 420ms var(--spring-snappy, var(--ease-out));
    -webkit-tap-highlight-color: transparent;
    -webkit-user-select: none;
    user-select: none;
  }
  .front.dragging {
    transition: none;
  }
  .gone .front {
    transition: transform 220ms var(--ease-exit, var(--ease-out));
  }
  .main {
    flex: 1;
    min-width: 0;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: background-color var(--dur-fast) var(--ease-out);
  }
  .front:not(.dragging) .main:active {
    background: color-mix(in oklch, var(--surface), var(--label) 6%);
  }
  .main:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .trail {
    flex: none;
    display: flex;
    align-items: center;
  }
  :global([data-motion='reduce']) .front,
  :global([data-motion='reduce']) .ai {
    transition: none;
  }
</style>
