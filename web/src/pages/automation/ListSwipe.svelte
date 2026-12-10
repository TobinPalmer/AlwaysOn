<!--
  iOS Mail-style swipe actions around any row content (which keeps its own buttons, switches and
  context menu). Swipe right → leading action, swipe left → trailing action. A short swipe reveals
  the button; a long swipe past ~45% commits on release (haptic at the threshold). While a row is
  open, a tap anywhere on it closes it instead of activating the content. The parent owns `open`
  so only one row is open at a time.
  The action sits full width behind the row and is revealed only by translating the row (one spring,
  so release never leaves a gap); its label rides the row's edge on a long swipe. A destructive commit
  slides the row out, then collapses its height before the parent removes it (iOS Mail).
    <ListSwipe open={openKey === a.id ? side : null} onopenchange={…} lead={{…}} trail={{…}}>…</ListSwipe>
  Keyboard: the actions are also reachable from each row's context menu (long-press).
-->
<script lang="ts" module>
  import type { IconName } from '$lib/ui/icons';
  export interface SwipeAction {
    label: string;
    icon: IconName;
    tone: 'accent' | 'bad' | 'warn' | 'good' | 'gray';
    run: () => void;
    /** fly the row out before running (deletes) */
    destructive?: boolean;
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { rubber } from '$lib/core/motion';
  import { settings } from '$lib/core/settings.svelte.js';

  interface Props {
    open: 'lead' | 'trail' | null;
    onopenchange: (side: 'lead' | 'trail' | null) => void;
    lead?: SwipeAction;
    trail?: SwipeAction;
    disabled?: boolean;
    children: Snippet;
  }
  let { open, onopenchange, lead, trail, disabled = false, children }: Props = $props();

  const ACT = 80;
  let el = $state<HTMLDivElement>();
  let x = $state(0);
  let dragging = $state(false);
  let armed = $state<'lead' | 'trail' | null>(null);
  let committing = $state(false);
  /** which action is behind the row; kept while the row springs back to 0 so the color never blinks out */
  let shown = $state<'lead' | 'trail' | null>(null);

  $effect(() => {
    if (!dragging && !committing) x = open === 'lead' ? ACT : open === 'trail' ? -ACT : 0;
  });
  $effect(() => {
    if (x > 0) shown = 'lead';
    else if (x < 0) shown = 'trail';
    else if (dragging || settings.reducedMotion) shown = null;
  });
  /** the row finished springing home: drop the action layer */
  function settled(e: TransitionEvent) {
    if (e.target === e.currentTarget && e.propertyName === 'transform' && x === 0 && !dragging) shown = null;
  }

  let sx = 0;
  let sy = 0;
  let base = 0;
  let axis: 'x' | 'y' | null = null;
  let lastX = 0;
  let lastT = 0;
  let vx = 0;
  let suppress = false;
  let tracking = false;

  const width = () => el?.offsetWidth ?? 360;
  const fullAt = () => Math.max(ACT * 1.6, width() * 0.45);
  /** past the button's width, the label rides the row's edge */
  const ride = $derived(x > ACT ? x - ACT : x < -ACT ? x + ACT : 0);

  function down(e: PointerEvent) {
    if (disabled || e.button !== 0 || committing) return;
    // let switches handle their own drags
    if ((e.target as HTMLElement).closest('[role="switch"], input, label, .noswipe')) return;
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
    if (!(e.buttons & 1) && e.pointerType === 'mouse') return;
    const dx = e.clientX - sx;
    const dy = e.clientY - sy;
    if (!axis) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      axis = Math.abs(dx) > Math.abs(dy) * 1.3 ? 'x' : 'y';
      if (axis === 'x') {
        dragging = true;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } else {
        tracking = false;
        return;
      }
    }
    e.preventDefault();
    const t = performance.now();
    vx = (e.clientX - lastX) / Math.max(1, t - lastT);
    lastX = e.clientX;
    lastT = t;
    let nx = base + dx;
    if (nx > 0 && !lead) nx = rubber(nx, 60);
    if (nx < 0 && !trail) nx = -rubber(-nx, 60);
    const w = width();
    if (Math.abs(nx) > w * 0.8) nx = Math.sign(nx) * (w * 0.8 + rubber(Math.abs(nx) - w * 0.8, w));
    x = nx;
    const next = lead && x > fullAt() ? 'lead' : trail && x < -fullAt() ? 'trail' : null;
    if (next !== armed) {
      armed = next;
      haptic(next ? 'medium' : 'tick');
    }
  }
  function up() {
    tracking = false;
    if (!dragging) return;
    suppress = true;
    setTimeout(() => (suppress = false), 80);
    dragging = false;
    if (armed) {
      const side = armed;
      armed = null;
      commit(side);
      return;
    }
    let side: 'lead' | 'trail' | null = null;
    if (x > 0 && lead && (vx > 0.35 || (vx > -0.35 && x > ACT / 2))) side = 'lead';
    else if (x < 0 && trail && (vx < -0.35 || (vx < 0.35 && x < -ACT / 2))) side = 'trail';
    x = side === 'lead' ? ACT : side === 'trail' ? -ACT : 0;
    if (side !== open) {
      if (side) haptic('tick');
      onopenchange(side);
    }
  }

  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  async function commit(side: 'lead' | 'trail') {
    const a = side === 'lead' ? lead : trail;
    if (!a) return;
    if (!a.destructive) {
      x = 0;
      onopenchange(null);
      a.run();
      return;
    }
    haptic('warning');
    const node = el;
    if (settings.reducedMotion || !node) {
      a.run();
      x = 0;
      onopenchange(null);
      return;
    }
    committing = true;
    // 1 · the row slides off, 2 · the gap closes (height → 0, the color layer fades with it), 3 · the parent removes it
    x = side === 'trail' ? -width() : width();
    await wait(200);
    const h = node.offsetHeight;
    const collapse = node.animate(
      [
        { height: `${h}px`, opacity: 1 },
        { height: '0px', opacity: 0 },
      ],
      { duration: 260, easing: 'cubic-bezier(0.32, 0.72, 0, 1)', fill: 'forwards' },
    );
    await collapse.finished.catch(() => {});
    a.run();
    // still here a frame later (the parent kept the row, e.g. the delete was refused): bring it back
    requestAnimationFrame(() => {
      committing = false;
      x = 0;
      onopenchange(null);
      if (node.isConnected) collapse.cancel();
    });
  }

  /** capture phase: swallow the click that ends a drag, and close an open row instead of activating it */
  function clickCapture(e: MouseEvent) {
    if (suppress) {
      e.stopPropagation();
      e.preventDefault();
      return;
    }
    if (open && !(e.target as HTMLElement).closest('.act')) {
      e.stopPropagation();
      e.preventDefault();
      onopenchange(null);
    }
  }
</script>

<div class="swipe" bind:this={el} class:committing class:dragging>
  {#if lead}
    <button
      type="button"
      class="act lead tone-{lead.tone}"
      class:on={shown === 'lead'}
      class:armed={armed === 'lead'}
      tabindex={open === 'lead' ? 0 : -1}
      aria-hidden={open !== 'lead'}
      onclick={() => commit('lead')}
    >
      <span class="ai" style="transform:translate3d({shown === 'lead' ? ride : 0}px,0,0)"
        ><span class="aic"><Icon name={lead.icon} size={20} stroke={2.2} /><span>{lead.label}</span></span></span
      >
    </button>
  {/if}
  {#if trail}
    <button
      type="button"
      class="act trail tone-{trail.tone}"
      class:on={shown === 'trail'}
      class:armed={armed === 'trail' || committing}
      tabindex={open === 'trail' ? 0 : -1}
      aria-hidden={open !== 'trail'}
      onclick={() => commit('trail')}
    >
      <span class="ai" style="transform:translate3d({shown === 'trail' ? ride : 0}px,0,0)"
        ><span class="aic"><Icon name={trail.icon} size={20} stroke={2.2} /><span>{trail.label}</span></span></span
      >
    </button>
  {/if}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="front"
    style="transform:translate3d({x}px,0,0)"
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
    onclickcapture={clickCapture}
    ontransitionend={settled}
  >
    {@render children()}
  </div>
</div>

<style>
  .swipe {
    position: relative;
    overflow: hidden;
  }
  /* full width, behind the row: only the row's translation reveals it (no per-frame layout) */
  .act {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    border: 0;
    padding: 0;
    color: #fff;
    font: inherit;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    -webkit-tap-highlight-color: transparent;
    cursor: pointer;
    visibility: hidden;
  }
  .act.on {
    visibility: visible;
  }
  .act.lead {
    justify-content: flex-start;
  }
  .act.trail {
    justify-content: flex-end;
  }
  .tone-accent {
    background: var(--accent);
  }
  .tone-bad {
    background: var(--bad);
  }
  .tone-warn {
    background: var(--warn);
  }
  .tone-good {
    background: var(--good);
  }
  .tone-gray {
    background: color-mix(in oklch, var(--label-3), var(--surface) 20%);
  }
  /* the label slot (one button wide); it rides the row's edge on the same spring as the row */
  .ai {
    flex: none;
    width: 80px;
    display: grid;
    place-items: center;
    transition: transform 420ms var(--spring-snappy);
  }
  .aic {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    transition: transform 260ms var(--spring-snappy);
  }
  .act.armed .aic {
    transform: scale(1.08);
  }
  .front {
    position: relative;
    background: var(--surface);
    touch-action: pan-y;
    transition: transform 420ms var(--spring-snappy);
  }
  .dragging .front,
  .dragging .ai {
    transition: none;
  }
  .committing .front,
  .committing .ai {
    transition: transform 220ms var(--ease-exit);
  }
  :global([data-motion='reduce']) .front,
  :global([data-motion='reduce']) .ai,
  :global([data-motion='reduce']) .aic {
    transition: none;
  }
</style>
