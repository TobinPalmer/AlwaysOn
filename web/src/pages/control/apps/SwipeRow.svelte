<!--
  A list row that swipes left to reveal trailing actions (iOS Mail style). Tap = `onclick`,
  long-press / right-click = `menu`. Only one row is open at a time when the parent owns `open`.
  The destructive action never commits on its own here: the caller decides (undo toast, hold).
-->
<script lang="ts" module>
  import type { IconName } from '$lib/ui/icons';
  export interface SwipeAction {
    label: string;
    icon: IconName;
    tone?: 'bad' | 'neutral' | 'accent';
    run: () => void;
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { rubber } from '$lib/core/motion';
  import { settings } from '$lib/core/settings.svelte.js';

  interface Props {
    actions: SwipeAction[];
    menu: MenuItem[];
    title?: string;
    label: string;
    open: boolean;
    onopenchange: (open: boolean) => void;
    onclick?: () => void;
    children: Snippet;
  }
  let { actions, menu, title, label, open, onopenchange, onclick, children }: Props = $props();

  const EACH = 82;
  const ACT = $derived(EACH * actions.length);

  let x = $state(0);
  let dragging = $state(false);
  $effect(() => {
    if (!dragging) x = open ? -ACT : 0;
  });

  let sx = 0;
  let sy = 0;
  let base = 0;
  let axis: 'x' | 'y' | null = null;
  let lastX = 0;
  let lastT = 0;
  let vx = 0;
  let suppress = false;

  function down(e: PointerEvent) {
    if (e.button !== 0) return;
    sx = lastX = e.clientX;
    sy = e.clientY;
    lastT = performance.now();
    vx = 0;
    base = x;
    axis = null;
  }
  function move(e: PointerEvent) {
    if (!(e.buttons & 1) && e.pointerType === 'mouse') return;
    if (sx === 0 && sy === 0) return;
    const dx = e.clientX - sx;
    const dy = e.clientY - sy;
    if (!axis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y';
      if (axis === 'x') {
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
    if (nx > 0) nx = rubber(nx, 120);
    else if (nx < -ACT) nx = -ACT - rubber(-ACT - nx, 140);
    x = nx;
  }
  function up() {
    sx = sy = 0;
    if (!dragging) return;
    suppress = true;
    setTimeout(() => (suppress = false), 60);
    dragging = false;
    const shouldOpen = vx < -0.35 || (vx < 0.35 && x < -ACT / 2);
    x = shouldOpen ? -ACT : 0;
    if (shouldOpen !== open) {
      haptic(shouldOpen ? 'tick' : 'light');
      onopenchange(shouldOpen);
    }
  }
  function click() {
    if (suppress) return;
    if (open) onopenchange(false);
    else onclick?.();
  }
  function key(e: KeyboardEvent) {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onclick?.();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      onopenchange(!open);
    }
  }
  const W = $derived(Math.max(ACT, -x));
</script>

<ContextMenu items={menu} {title}>
  <div class="swipe" class:rm={settings.reducedMotion} class:revealed={open || dragging || x < 0}>
    <div class="act" class:dragging style="width:{W}px" aria-hidden={!open}>
      {#each actions as a, i (a.label)}
        <button
          class="b {a.tone ?? 'neutral'}"
          style="width:{100 / actions.length}%;left:{(100 / actions.length) * i}%"
          tabindex={open ? 0 : -1}
          aria-label={a.label}
          onclick={() => {
            haptic('medium');
            onopenchange(false);
            a.run();
          }}
        >
          <Icon name={a.icon} size={19} stroke={2.2} />
          <span>{a.label}</span>
        </button>
      {/each}
    </div>
    <div
      class="front"
      class:dragging
      style="transform:translate3d({x}px,0,0)"
      role="button"
      tabindex="0"
      aria-label={label}
      onpointerdown={down}
      onpointermove={move}
      onpointerup={up}
      onpointercancel={up}
      onclick={click}
      onkeydown={key}
    >
      {@render children()}
    </div>
  </div>
</ContextMenu>

<style>
  .swipe {
    position: relative;
    overflow: hidden;
  }
  .act {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    overflow: hidden;
    transition: width 420ms var(--spring-snappy);
  }
  .act.dragging {
    transition: none;
  }
  .b {
    position: absolute;
    top: 0;
    bottom: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    color: #fff;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    -webkit-tap-highlight-color: transparent;
  }
  .b:focus-visible {
    outline: 2px solid #fff;
    outline-offset: -4px;
  }
  .b.bad {
    background: var(--bad);
  }
  .b.accent {
    background: var(--accent);
    color: var(--on-accent);
  }
  .b.neutral {
    background: color-mix(in srgb, var(--label) 40%, var(--surface));
  }
  .front {
    position: relative;
    background: var(--surface);
    touch-action: pan-y;
    cursor: pointer;
    transition:
      transform 420ms var(--spring-snappy),
      background-color 250ms;
    -webkit-tap-highlight-color: transparent;
  }
  .front.dragging {
    transition: none;
  }
  .front:active:not(.dragging) {
    background: var(--surface-2);
    transition:
      transform 420ms var(--spring-snappy),
      background-color 0ms;
  }
  .front:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  /* Reduce Motion: the row snaps open/closed and the actions cross-fade instead of sliding */
  .rm .act {
    opacity: 0;
    transition: opacity 160ms var(--ease-out);
  }
  .rm.revealed .act {
    opacity: 1;
  }
  .rm .front,
  .rm .front:active:not(.dragging) {
    transition: background-color 0ms;
  }
</style>
