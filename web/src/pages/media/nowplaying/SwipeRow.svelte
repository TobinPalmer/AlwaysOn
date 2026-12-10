<!--
  (Now Playing copy of pages/control/clipboard/SwipeRow — kept local so areas stay independent.)
  A list row with iOS Mail-style swipe actions: swipe right → leading action (Play Next), swipe
  left → trailing action (Remove). A short swipe reveals the button; a long swipe past ~45% commits on
  release (the button stretches and a haptic marks the threshold). Tap = onselect.
  Only one row is open at a time: the parent owns `open`.
    <SwipeRow open={openKey === r.key ? side : null} onopenchange={…} lead={{…}} trail={{…}} onselect={…}>…</SwipeRow>
-->
<script lang="ts" module>
  import type { IconName } from '$lib/ui/icons';
  export interface SwipeAction {
    label: string;
    icon: IconName;
    tone: 'warn' | 'bad' | 'accent' | 'good';
    run: () => void;
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { rubber } from '$lib/core/motion';

  interface Props {
    open: 'lead' | 'trail' | null;
    onopenchange: (side: 'lead' | 'trail' | null) => void;
    lead?: SwipeAction;
    trail?: SwipeAction;
    onselect?: () => void;
    label: string;
    /** turn swiping off (e.g. while the list is in Edit mode) */
    disabled?: boolean;
    children: Snippet;
  }
  let { open, onopenchange, lead, trail, onselect, label, disabled = false, children }: Props = $props();

  const ACT = 84;
  let el = $state<HTMLDivElement>();
  let x = $state(0);
  let dragging = $state(false);
  let armed = $state<'lead' | 'trail' | null>(null);
  let committing = $state(false);

  $effect(() => {
    if (!dragging && !committing) x = open === 'lead' ? ACT : open === 'trail' ? -ACT : 0;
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

  const width = () => el?.offsetWidth ?? 360;
  const fullAt = () => Math.max(ACT * 1.6, width() * 0.45);

  function down(e: PointerEvent) {
    if (e.button !== 0 || committing || disabled) return;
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
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y';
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
    if (nx > 0 && !lead) nx = rubber(nx, 80);
    if (nx < 0 && !trail) nx = -rubber(-nx, 80);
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
    setTimeout(() => (suppress = false), 60);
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

  function commit(side: 'lead' | 'trail') {
    const a = side === 'lead' ? lead : trail;
    if (!a) return;
    haptic(side === 'trail' ? 'warning' : 'success');
    if (side === 'trail') {
      // fly out, then let the parent remove the row
      committing = true;
      x = -width();
      setTimeout(() => {
        a.run();
        committing = false;
        onopenchange(null);
      }, 220);
    } else {
      x = 0;
      onopenchange(null);
      a.run();
    }
  }

  function tap() {
    if (suppress) return;
    if (open) onopenchange(null);
    else onselect?.();
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onselect?.();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && trail) {
      e.preventDefault();
      commit('trail');
    }
  }
</script>

<div class="swipe" bind:this={el} class:committing>
  {#if lead}
    <button
      type="button"
      class="act lead tone-{lead.tone}"
      class:armed={armed === 'lead'}
      style="width:{Math.max(0, x)}px"
      tabindex={open === 'lead' ? 0 : -1}
      aria-hidden={open !== 'lead'}
      onclick={() => commit('lead')}
    >
      <span class="ai"><Icon name={lead.icon} size={20} stroke={2.1} /><span>{lead.label}</span></span>
    </button>
  {/if}
  {#if trail}
    <button
      type="button"
      class="act trail tone-{trail.tone}"
      class:armed={armed === 'trail' || committing}
      style="width:{Math.max(0, -x)}px"
      tabindex={open === 'trail' ? 0 : -1}
      aria-hidden={open !== 'trail'}
      onclick={() => commit('trail')}
    >
      <span class="ai"><Icon name={trail.icon} size={20} stroke={2.1} /><span>{trail.label}</span></span>
    </button>
  {/if}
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
    onclick={tap}
    onkeydown={key}
  >
    {@render children()}
  </div>
</div>

<style>
  .swipe {
    position: relative;
    overflow: hidden;
  }
  .act {
    position: absolute;
    top: 0;
    bottom: 0;
    display: flex;
    align-items: center;
    overflow: hidden;
    border: 0;
    padding: 0;
    color: var(--on-accent);
    font: inherit;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    -webkit-tap-highlight-color: transparent;
  }
  .act.lead {
    left: 0;
    justify-content: flex-end;
  }
  .act.trail {
    right: 0;
    justify-content: flex-start;
  }
  .tone-warn {
    background: var(--warn);
  }
  .tone-bad {
    background: var(--bad);
  }
  .tone-accent {
    background: var(--accent);
  }
  .tone-good {
    background: var(--good);
  }
  .ai {
    flex: none;
    width: 84px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    transition: transform 260ms var(--spring-snappy);
  }
  /* past the commit threshold the label rides the edge of the row */
  .act.lead.armed {
    justify-content: flex-end;
  }
  .act.armed .ai {
    transform: scale(1.08);
  }
  .front {
    position: relative;
    background: var(--surface);
    touch-action: pan-y;
    cursor: pointer;
    transition: transform 420ms var(--spring-snappy);
    -webkit-tap-highlight-color: transparent;
  }
  .front.dragging {
    transition: none;
  }
  .committing .front {
    transition: transform 220ms var(--ease-exit);
  }
  .front:active:not(.dragging) {
    background: color-mix(in oklch, var(--surface), var(--label) 6%);
  }
  .front:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  :global([data-motion='reduce']) .front,
  :global([data-motion='reduce']) .ai {
    transition: none;
  }
</style>
