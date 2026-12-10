<!--
  SwipeRow: an iOS list row with a trailing destructive action.
  - Drag left to reveal "Revoke"; a long, fast swipe past ~55% of the row goes straight to the action
    (the row runs off, then the parent's hold-to-confirm sheet takes over — nothing is deleted here).
  - Tap the revealed action → onaction(). Tap the row → onselect() (or closes it if open).
  - One open row at a time: the parent owns `open` and hears onopenchange.
  - Keyboard: Enter/Space selects, Delete/Backspace toggles the action.
  Separators match <ListRow> (inset, starting at the text) between consecutive SwipeRows.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { haptic } from '$lib/core/haptics';
  import { rubber } from '$lib/core/motion';

  interface Props {
    title: string;
    subtitle?: string;
    /** optional third line (e.g. "Local network · 192.168.1.42"); takes `subIcon` when present */
    detail?: string;
    /** small glyph before the detail line (or the subtitle when there is no detail) */
    subIcon?: IconName | null;
    icon: IconName;
    /** accent = active recently · soft = active, not today · neutral = stale */
    tint?: 'accent' | 'soft' | 'neutral' | 'warn';
    open: boolean;
    actionLabel?: string;
    /** small tinted capsule beside the title ("This Phone") */
    badge?: string;
    /** a swipe can't reveal the action (e.g. nothing to do) */
    locked?: boolean;
    onopenchange: (open: boolean) => void;
    onselect: () => void;
    onaction: () => void;
    accessory?: Snippet;
  }
  let {
    title,
    subtitle,
    detail,
    subIcon = null,
    icon,
    tint = 'neutral',
    open,
    actionLabel = 'Revoke',
    badge,
    locked = false,
    onopenchange,
    onselect,
    onaction,
    accessory,
  }: Props = $props();

  const ACT = 92;
  const FULL = 0.55;

  let host = $state<HTMLElement>();
  let x = $state(0);
  let dragging = $state(false);
  let armed = $state(false); // past the full-swipe threshold
  let flying = $state(false);
  $effect(() => {
    if (!dragging && !flying) x = open ? -ACT : 0;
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

  const width = () => host?.clientWidth ?? 360;

  function down(e: PointerEvent) {
    if (e.button !== 0 || locked) return;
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
      axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      if (axis === 'x') {
        dragging = true;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } else tracking = false;
    }
    if (axis !== 'x') return;
    e.preventDefault();
    const t = performance.now();
    vx = (e.clientX - lastX) / Math.max(1, t - lastT);
    lastX = e.clientX;
    lastT = t;
    let nx = base + dx;
    if (nx > 0) nx = rubber(nx, 120);
    x = nx;
    const nowArmed = -x > width() * FULL;
    if (nowArmed !== armed) {
      armed = nowArmed;
      haptic(armed ? 'medium' : 'light');
    }
  }
  function up() {
    tracking = false;
    if (!dragging) return;
    suppress = true;
    setTimeout(() => (suppress = false), 60);
    dragging = false;
    if (armed) {
      armed = false;
      flying = true;
      x = -width();
      // the row runs off, the confirm sheet comes up, and the row settles back behind it
      setTimeout(() => {
        onaction();
        flying = false;
        onopenchange(false);
      }, 180);
      return;
    }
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
    else {
      haptic('tick');
      onselect();
    }
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onselect();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && !locked) {
      e.preventDefault();
      onopenchange(!open);
    }
  }
  function act() {
    haptic('medium');
    onaction();
    onopenchange(false);
  }

  /** the action grows with the drag, and fills the row once armed (iOS full-swipe) */
  const reveal = $derived(Math.max(0, -x));
  const hintId = `swh-${Math.random().toString(36).slice(2, 8)}`;
</script>

<div class="srow" bind:this={host}>
  {#if !locked}<span id={hintId} class="vh">Press Delete to show {actionLabel}.</span>{/if}
  <div class="act" class:armed class:shown={reveal > 0} style="width:{Math.max(ACT, reveal)}px" aria-hidden={!open}>
    <button class="del" tabindex={open ? 0 : -1} onclick={act} aria-label="{actionLabel} {title}">
      <span class="dlabel" style="opacity:{Math.min(1, reveal / (ACT * 0.7))}">
        <Icon name="trash" size={19} stroke={2.2} />
        <span>{actionLabel}</span>
      </span>
    </button>
  </div>
  <div
    class="front"
    class:dragging
    class:flying
    style="transform:translate3d({x}px,0,0)"
    role="button"
    tabindex="0"
    aria-label="{title}{subtitle ? `, ${subtitle}` : ''}{detail ? `, ${detail}` : ''}"
    aria-describedby={locked ? undefined : hintId}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
    onclick={click}
    onkeydown={key}
  >
    <span class="chip tint-{tint}"><Icon name={icon} size={18} stroke={2} /></span>
    <span class="main">
      <span class="text">
        <span class="tline"><span class="title">{title}</span>{#if badge}<span class="badge">{badge}</span>{/if}</span>
        {#if subtitle}
          <span class="sub">
            {#if subIcon && !detail}<Icon name={subIcon} size={12} stroke={2.2} />{/if}
            <span>{subtitle}</span>
          </span>
        {/if}
        {#if detail}
          <span class="sub detail">
            {#if subIcon}<Icon name={subIcon} size={12} stroke={2.2} />{/if}
            <!-- wraps between " · " segments (never mid-IP) instead of truncating on narrow screens -->
            <span class="dwrap">{#each detail.split(' · ') as part, i (i)}{#if i}<span class="dsep"> · </span>{/if}<span class="nw">{part}</span>{/each}</span>
          </span>
        {/if}
      </span>
      {#if accessory}<span class="acc">{@render accessory()}</span>{/if}
      <span class="chev"><Icon name="chevron-right" size={15} stroke={2.25} /></span>
    </span>
  </div>
</div>

<style>
  .srow {
    position: relative;
    overflow: hidden;
  }
  .act {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    display: flex;
    visibility: hidden;
  }
  .act.shown {
    visibility: visible;
  }
  .del {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: flex-start;
    border: 0;
    padding: 0;
    background: var(--bad);
    color: #fff;
    font: inherit;
    cursor: pointer;
  }
  .dlabel {
    width: 92px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    transition: transform 260ms var(--spring-snappy);
  }
  /* once armed the label rides the leading edge, like iOS mail */
  .act.armed .del {
    justify-content: flex-start;
  }
  .front {
    position: relative;
    display: flex;
    align-items: center;
    padding-left: var(--sp-4);
    min-height: 62px;
    background: var(--surface);
    touch-action: pan-y;
    cursor: pointer;
    transition:
      transform 420ms var(--spring-snappy),
      background-color 250ms;
    -webkit-tap-highlight-color: transparent;
    user-select: none;
    -webkit-user-select: none;
  }
  .front.dragging {
    transition: none;
  }
  .front.flying {
    transition: transform 180ms var(--ease-in, ease-in);
  }
  .front:active:not(.dragging) {
    background: var(--surface-2, var(--fill-3));
    transition:
      transform 420ms var(--spring-snappy),
      background-color 0ms;
  }
  .front:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .chip {
    width: 30px;
    height: 30px;
    flex-shrink: 0;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: #fff;
  }
  .tint-accent {
    background: var(--accent);
    color: var(--on-accent);
  }
  .tint-soft {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .tint-neutral {
    background: oklch(0.56 0.012 var(--hue));
  }
  .vh {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }
  .tint-warn {
    background: oklch(0.74 0.15 70);
  }
  .main {
    position: relative;
    flex: 1;
    min-width: 0;
    align-self: stretch;
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin-left: var(--sp-3);
    padding: 10px var(--sp-4) 10px 0;
  }
  :global(.srow + .srow) .main::before {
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
    gap: 2px;
  }
  .tline {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .badge {
    flex: none;
    padding: 2px 8px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-caption2, 11px);
    font-weight: var(--w-semibold);
    letter-spacing: 0.01em;
    white-space: nowrap;
  }
  .title {
    min-width: 0;
    font-size: var(--fs-body);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sub {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }
  .sub.detail {
    color: var(--label-3);
    align-items: flex-start;
  }
  .sub.detail > :global(svg) {
    margin-top: 0.2em;
  }
  .sub > span.dwrap {
    white-space: normal;
    overflow: visible;
  }
  .nw {
    white-space: nowrap;
  }
  .sub > span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sub > :global(svg) {
    flex: none;
  }
  .acc {
    display: flex;
    align-items: center;
    flex-shrink: 0;
  }
  .chev {
    display: grid;
    color: var(--label-4);
    margin-right: -4px;
  }
  :global([data-motion='reduce']) .front,
  :global([data-motion='reduce']) .dlabel {
    transition: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .front,
    .dlabel {
      transition: none;
    }
  }
</style>
