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
  import { settings } from '$lib/core/settings.svelte.js';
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
    /** this app has a mixer session on the PC (speaker glyph; muted = slashed) */
    audio?: { muted: boolean } | null;
  }
  let { w, sub, open, menu, lifted = false, busy = false, onopenchange, onfocus, onpreview, onminimize, onclose, ondrag, audio = null }: Props = $props();

  const ACT = 148;
  const HALF = ACT / 2;

  let host = $state<HTMLElement>();
  let x = $state(0);
  let dragging = $state(false);
  let armed = $state(false);
  let flying = $state(false);
  let fading = $state(false);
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
    // Reduce Motion: the row fades out in place instead of flying off to the left
    if (settings.reducedMotion) fading = true;
    else x = -width - 24;
    setTimeout(() => {
      onclose();
      // still here (save prompt / failure): slide back
      setTimeout(() => {
        flying = false;
        fading = false;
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
  <div class="swipe" class:busy class:lifted class:rm={settings.reducedMotion} class:revealed={open || dragging || x < 0} bind:this={host}>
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
      class:fading
      style="transform:translate3d({x}px,0,0)"
      role="button"
      tabindex="0"
      aria-label="{title}, {sub}{w.focused ? ', active' : w.minimized ? ', minimized' : ''}{dirty ? ', unsaved changes' : ''}{audio ? (audio.muted ? ', sound muted' : ', playing sound') : ''}"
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
        <Thumb id={w.id} icon={iconSrc(w.icon_url, 96)} minimized={w.minimized} w={200} r="7px" class={w.focused ? 'is-active' : ''} />
        <img class="badge" src={iconSrc(w.icon_url, 48)} alt="" draggable="false" />
        {#if w.focused}
          <span class="flag on" aria-hidden="true">Active</span>
        {:else if w.minimized}
          <span class="flag" aria-hidden="true"><Icon name="minimize" size={10} stroke={3} /></span>
        {/if}
      </span>
      <span class="main">
        <span class="text">
          <span class="t">{title}</span>
          <span class="s">
            {#if dirty}<span class="edited">Edited</span><span class="sep" aria-hidden="true">·</span>{/if}
            <span class="sub">{sub}</span>
            {#if audio}<span class="snd" class:muted={audio.muted} aria-hidden="true"><Icon name={audio.muted ? 'volume-mute' : 'speaker-wave'} size={13} stroke={2.2} /></span>{/if}
          </span>
        </span>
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
  /* Reduce Motion: no sliding or springing; the actions cross-fade in and a full-swipe close
     fades the row instead of flying it off (the finger-driven drag itself still tracks) */
  .rm,
  .rm .act,
  .rm .close .lbl,
  .rm .mini {
    transition: opacity 160ms var(--ease-out);
  }
  .rm .act {
    opacity: 0;
  }
  .rm.revealed .act {
    opacity: 1;
  }
  .rm .mini.gone {
    transform: none;
    opacity: 0;
  }
  .rm .front {
    transition:
      opacity 180ms var(--ease-out),
      background-color 250ms;
  }
  .rm .front:active:not(.dragging) {
    transition:
      opacity 180ms var(--ease-out),
      background-color 0ms;
  }
  .rm .front.dragging {
    transition: none;
  }
  .front.fading {
    opacity: 0;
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
    line-height: 1.25;
    color: var(--label);
    overflow: hidden;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow-wrap: anywhere;
  }
  .s {
    display: flex;
    align-items: center;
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
  .snd {
    flex: none;
    display: inline-grid;
    margin-left: 2px;
    color: var(--accent);
  }
  .snd.muted {
    color: var(--label-3);
  }
  .edited {
    flex: none;
    color: var(--warn);
    font-weight: var(--w-semibold);
  }
  .sep {
    flex: none;
  }
  /* the focused window: accent ring + a small flag on its thumbnail (no trailing column, so the
     title gets the full width and two lines) */
  .tw :global(.thumb.is-active) {
    box-shadow:
      0 0 0 2px var(--surface),
      0 0 0 3.5px var(--accent);
  }
  .flag {
    position: absolute;
    left: 4px;
    top: 6px;
    height: 15px;
    min-width: 15px;
    padding: 0 5px;
    display: inline-grid;
    place-items: center;
    border-radius: var(--r-pill);
    background: rgb(0 0 0 / 0.62);
    color: #fff;
    font-size: 9.5px;
    font-weight: var(--w-bold);
    letter-spacing: 0.02em;
    line-height: 1;
    -webkit-backdrop-filter: blur(6px);
    backdrop-filter: blur(6px);
  }
  .flag:not(.on) {
    padding: 0;
  }
  .flag.on {
    background: var(--accent);
    color: var(--on-accent);
  }
</style>
