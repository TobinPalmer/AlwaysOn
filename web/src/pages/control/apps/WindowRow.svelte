<!--
  One open window: live thumbnail + title + "App · Workspace N" subtitle. Tap to bring it to the
  front, tap the thumbnail for a large preview, swipe left for Minimize / Close (keep swiping past
  ~55% of the row to close in one motion), long-press for the full menu. Touch and hold the
  thumbnail, then drag, to move the window onto a workspace (parent owns the drag session).
  Only one row is open at a time (parent owns `open`).
-->
<script lang="ts" module>
  /** title starts or ends with an unsaved-changes marker ("● file — Code", "*todo.txt - Notepad") */
  export const unsaved = (t: string) => /^\s*[●•*]|[●•]\s|\*\s*[-—]/.test(t);
  export const cleanTitle = (t: string) => t.replace(/^\s*[●•*]\s*/, '');
</script>

<script lang="ts">
  import type { WindowInfo } from '$lib/types/desktop';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { rubber } from '$lib/core/motion';
  import Thumb from './Thumb.svelte';
  import { iconSrc } from './util';

  interface Props {
    w: WindowInfo;
    /** e.g. "Chrome · Workspace 2" */
    sub: string;
    open: boolean;
    menu: MenuItem[];
    /** being dragged onto a workspace */
    lifted?: boolean;
    busy?: boolean;
    onopenchange: (open: boolean) => void;
    onfocus: () => void;
    onpreview: () => void;
    onminimize: () => void;
    onclose: () => void;
    /** start a drag session (thumbnail held, then moved); omit when there's nowhere to drop */
    ondrag?: (e: PointerEvent, from: DOMRect) => void;
  }
  let { w, sub, open, menu, lifted = false, busy = false, onopenchange, onfocus, onpreview, onminimize, onclose, ondrag }: Props = $props();

  const ACT = 148;
  const HALF = ACT / 2;

  let host = $state<HTMLElement>();
  let x = $state(0);
  let dragging = $state(false);
  let armed = $state(false);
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
  let width = 360;

  function down(e: PointerEvent) {
    if (e.button !== 0 || flying) return;
    sx = lastX = e.clientX;
    sy = e.clientY;
    lastT = performance.now();
    vx = 0;
    base = x;
    axis = null;
    width = host?.offsetWidth ?? 360;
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
    else if (nx < -width) nx = -width - rubber(-width - nx, 160);
    x = nx;
    const arm = -x > Math.max(ACT + 48, width * 0.55);
    if (arm !== armed) {
      armed = arm;
      haptic('medium');
    }
  }
  function up() {
    sx = sy = 0;
    if (!dragging) return;
    suppress = true;
    setTimeout(() => (suppress = false), 60);
    dragging = false;
    if (armed) {
      armed = false;
      fullClose();
      return;
    }
    const shouldOpen = vx < -0.35 || (vx < 0.35 && x < -HALF);
    x = shouldOpen ? -ACT : 0;
    if (shouldOpen !== open) {
      haptic(shouldOpen ? 'tick' : 'light');
      onopenchange(shouldOpen);
    }
  }
  function fullClose() {
    flying = true;
    x = -width - 24;
    setTimeout(() => {
      onclose();
      // still here (save prompt / failure): slide back
      setTimeout(() => {
        flying = false;
        x = 0;
        onopenchange(false);
      }, 120);
    }, 220);
  }
  function click() {
    if (suppress) return;
    if (open) onopenchange(false);
    else onfocus();
  }
  function key(e: KeyboardEvent) {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onfocus();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      onopenchange(!open);
    }
  }

  // ------------------------------------------------------------------ thumbnail: tap = preview, hold + drag = move
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  let tx = 0;
  let ty = 0;
  let held = false;
  let thumbEl = $state<HTMLElement>();
  function tdown(e: PointerEvent) {
    if (e.button !== 0) return;
    e.stopPropagation(); // not a swipe, not the row's context menu
    tx = e.clientX;
    ty = e.clientY;
    held = false;
    clearTimeout(holdTimer);
    if (!ondrag) return;
    holdTimer = setTimeout(() => {
      held = true;
      haptic('medium');
      ondrag?.(e, thumbEl!.getBoundingClientRect());
    }, 280);
  }
  function tmove(e: PointerEvent) {
    if (!held && Math.hypot(e.clientX - tx, e.clientY - ty) > 8) clearTimeout(holdTimer);
  }
  function tup() {
    clearTimeout(holdTimer);
  }
  function tclick(e: MouseEvent) {
    e.stopPropagation();
    if (held) {
      held = false;
      return;
    }
    if (open) return onopenchange(false);
    haptic('tick');
    onpreview();
  }
  /** block page scroll once a thumbnail drag has started (must be a non-passive element listener) */
  function noscroll(node: HTMLElement) {
    const fn = (e: TouchEvent) => held && e.cancelable && e.preventDefault();
    node.addEventListener('touchmove', fn, { passive: false });
    return { destroy: () => node.removeEventListener('touchmove', fn) };
  }

  const dirty = $derived(unsaved(w.title));
  const title = $derived(cleanTitle(w.title) || w.app);
  const W = $derived(Math.max(ACT, -x));
</script>

<ContextMenu items={menu} title={w.app}>
  <div class="swipe" class:busy class:lifted bind:this={host}>
    <div class="act" class:dragging style="width:{W}px" aria-hidden={!open}>
      <button
        class="b close"
        tabindex={open ? 0 : -1}
        aria-label="Close {w.app}"
        onclick={() => {
          haptic('medium');
          onclose();
          onopenchange(false);
        }}
      >
        <span class="lbl" class:armed style="transform:translate3d({armed ? -(W - HALF) + 8 : 0}px,0,0)">
          <Icon name="close" size={20} stroke={2.2} />
          <span>Close</span>
        </span>
      </button>
      <button
        class="b mini"
        class:gone={armed}
        tabindex={open ? 0 : -1}
        aria-label="{w.minimized ? 'Restore' : 'Minimize'} {w.app}"
        onclick={() => {
          haptic('light');
          onminimize();
          onopenchange(false);
        }}
      >
        <span class="lbl"><Icon name={w.minimized ? 'maximize' : 'minimize'} size={20} stroke={2.2} /><span>{w.minimized ? 'Restore' : 'Minimize'}</span></span>
      </button>
    </div>
    <div
      class="front"
      class:dragging
      style="transform:translate3d({x}px,0,0)"
      role="button"
      tabindex="0"
      aria-label="{title}, {sub}{w.focused ? ', active' : ''}{dirty ? ', unsaved changes' : ''}"
      onpointerdown={down}
      onpointermove={move}
      onpointerup={up}
      onpointercancel={up}
      onclick={click}
      onkeydown={key}
    >
      <span
        class="tw"
        bind:this={thumbEl}
        use:noscroll
        role="button"
        tabindex="-1"
        aria-label="Preview {w.app}"
        onpointerdown={tdown}
        onpointermove={tmove}
        onpointerup={tup}
        onpointercancel={tup}
        onclick={tclick}
        onkeydown={() => {}}
        oncontextmenu={(e) => ondrag && e.preventDefault()}
      >
        <Thumb id={w.id} icon={iconSrc(w.icon_url, 96)} minimized={w.minimized} w={200} r="7px" />
        <img class="badge" src={iconSrc(w.icon_url, 48)} alt="" draggable="false" />
      </span>
      <span class="main">
        <span class="text">
          <span class="t">{title}</span>
          <span class="s">
            {#if dirty}<span class="edited">Edited</span><span class="sep" aria-hidden="true">·</span>{/if}
            <span class="sub">{sub}</span>
          </span>
        </span>
        {#if w.focused}
          <span class="state on">Active</span>
        {:else if w.minimized}
          <span class="state" aria-hidden="true"><Icon name="minimize" size={15} stroke={2} /></span>
        {/if}
      </span>
    </div>
  </div>
</ContextMenu>

<style>
  .swipe {
    position: relative;
    overflow: hidden;
    transition:
      opacity 200ms,
      transform 300ms var(--spring-snappy);
  }
  .swipe.busy {
    opacity: 0.5;
  }
  .swipe.lifted {
    opacity: 0.35;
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
    color: var(--on-accent);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    -webkit-tap-highlight-color: transparent;
  }
  .b:focus-visible {
    outline: 2px solid var(--on-accent);
    outline-offset: -4px;
  }
  .close {
    inset: 0;
    background: var(--bad);
  }
  .mini {
    left: 0;
    width: 50%;
    background: color-mix(in srgb, var(--label) 40%, var(--surface));
    transition: transform 260ms var(--spring-snappy);
  }
  .mini.gone {
    transform: translateX(-100%);
  }
  .lbl {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 74px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
  }
  .close .lbl {
    right: 0;
    transition: transform 300ms var(--spring-snappy);
  }
  .mini .lbl {
    left: 0;
    right: 0;
    width: auto;
  }
  .front {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding-left: var(--sp-4);
    min-height: 70px;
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
  .tw {
    position: relative;
    flex: none;
    width: 76px;
    padding: 2px 0;
    touch-action: pan-y;
    -webkit-touch-callout: none;
    user-select: none;
    -webkit-user-select: none;
    cursor: zoom-in;
  }
  .badge {
    position: absolute;
    right: -5px;
    bottom: -3px;
    width: 20px;
    height: 20px;
    border-radius: 5px;
    box-shadow:
      0 0 0 1.5px var(--surface),
      0 1px 3px rgb(0 0 0 / 0.25);
  }
  .main {
    position: relative;
    flex: 1;
    min-width: 0;
    align-self: stretch;
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: 10px var(--sp-4) 10px 4px;
  }
  :global(.wrow + .wrow) .main::before {
    content: '';
    position: absolute;
    left: 4px;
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
  .t {
    font-size: var(--fs-body);
    color: var(--label);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .s {
    display: flex;
    gap: 4px;
    min-width: 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .sub {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .edited {
    flex: none;
    color: var(--warn);
    font-weight: var(--w-semibold);
  }
  .sep {
    flex: none;
  }
  .state {
    flex: none;
    display: inline-grid;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    white-space: nowrap;
  }
  .state.on {
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
</style>
