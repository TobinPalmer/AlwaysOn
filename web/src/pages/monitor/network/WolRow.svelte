<!--
  A saved Wake-on-LAN device row: swipe left to reveal a red Delete button (tap to remove, the parent
  offers Undo), long-press for a context menu, tap to edit. In edit mode a red minus button opens the
  same Delete panel, like iOS lists. Swipe mechanics copied from monitor/ProcRow.svelte.
  Only one row is open at a time (the parent owns `open`).
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { haptic } from '$lib/core/haptics';
  import { rubber } from '$lib/core/motion';

  interface Props {
    title: string;
    subtitle: string;
    icon: IconName;
    tint: string;
    open: boolean;
    editing?: boolean;
    menu: MenuItem[];
    onopenchange: (open: boolean) => void;
    onselect: () => void;
    ondelete: () => void;
    accessory?: Snippet;
  }
  let { title, subtitle, icon, tint, open, editing = false, menu, onopenchange, onselect, ondelete, accessory }: Props = $props();

  const ACT = 88;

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
      axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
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
    else if (nx < -ACT) nx = -ACT - rubber(-ACT - nx, 160);
    x = nx;
  }
  function up() {
    sx = sy = 0;
    if (!dragging) return;
    suppress = true;
    setTimeout(() => (suppress = false), 60);
    const shouldOpen = vx < -0.35 || (vx < 0.35 && x < -ACT / 2);
    dragging = false;
    x = shouldOpen ? -ACT : 0;
    if (shouldOpen !== open) {
      haptic(shouldOpen ? 'tick' : 'light');
      onopenchange(shouldOpen);
    }
  }
  function click(e: MouseEvent) {
    if (suppress) return;
    // taps on the accessory (Wake button) are handled there
    if ((e.target as HTMLElement).closest('.acc')) return;
    if (open) onopenchange(false);
    else {
      haptic('tick');
      onselect();
    }
  }
  function key(e: KeyboardEvent) {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onselect();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      onopenchange(!open);
    }
  }
  function del(e: MouseEvent) {
    e.stopPropagation();
    haptic('medium');
    ondelete();
  }
</script>

<ContextMenu items={menu} {title}>
  <div class="swipe">
    <div class="act" style="width:{ACT}px">
      <button class="del" tabindex={open ? 0 : -1} aria-hidden={!open} aria-label="Delete {title}" onclick={del}>
        <Icon name="trash" size={19} stroke={2.2} />
        <span>Delete</span>
      </button>
    </div>
    <div
      class="front"
      class:dragging
      style="transform:translate3d({x}px,0,0)"
      role="button"
      tabindex="0"
      aria-label={title}
      onpointerdown={down}
      onpointermove={move}
      onpointerup={up}
      onpointercancel={up}
      onclick={click}
      onkeydown={key}
    >
      {#if editing}
        <button
          class="minus"
          aria-label="Delete {title}"
          onclick={(e) => {
            e.stopPropagation();
            haptic('tick');
            onopenchange(!open);
          }}
        >
          <span><Icon name="minus" size={14} stroke={3} /></span>
        </button>
      {/if}
      <span class="chip tint-{tint}"><Icon name={icon} size={18} stroke={2} /></span>
      <span class="main">
        <span class="text">
          <span class="name">{title}</span>
          <span class="sub num">{subtitle}</span>
        </span>
        {#if editing}
          <span class="chev"><Icon name="chevron-right" size={15} stroke={2.25} /></span>
        {:else if accessory}
          <span class="acc">{@render accessory()}</span>
        {/if}
      </span>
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
    display: flex;
  }
  .del {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    border: 0;
    background: var(--bad);
    color: var(--on-accent);
    font: inherit;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
  }
  .del:active {
    opacity: 0.8;
  }
  .front {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding-left: var(--sp-4);
    min-height: 60px;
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
  .minus {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin: 0 -12px 0 -12px;
    padding: 0;
    border: 0;
    background: none;
    animation: pop 320ms var(--spring-snappy) both;
  }
  .minus > span {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--bad);
    color: var(--on-accent);
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: scale(0.4);
    }
  }
  .chip {
    width: 34px;
    height: 34px;
    flex-shrink: 0;
    border-radius: 9px;
    display: grid;
    place-items: center;
  }
  .tint-accent {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .tint-good {
    background: color-mix(in oklch, var(--good) 18%, transparent);
    color: var(--good);
  }
  .tint-warn {
    background: color-mix(in oklch, var(--warn) 18%, transparent);
    color: var(--warn);
  }
  .tint-bad {
    background: color-mix(in oklch, var(--bad) 18%, transparent);
    color: var(--bad);
  }
  .tint-cool {
    background: color-mix(in oklch, var(--cool) 18%, transparent);
    color: var(--cool);
  }
  .tint-neutral {
    background: var(--fill);
    color: var(--label-2);
  }
  .main {
    position: relative;
    flex: 1;
    min-width: 0;
    align-self: stretch;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 10px var(--sp-4) 10px 0;
  }
  :global(.wolitem + .wolitem) .main::before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .name {
    font-size: var(--fs-body);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .sub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .acc {
    flex-shrink: 0;
    display: flex;
    align-items: center;
  }
  .chev {
    display: grid;
    color: var(--label-4, var(--label-3));
  }
</style>
