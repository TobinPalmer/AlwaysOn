<!--
  Draggable bottom sheet with detents + velocity (Vaul / UISheetPresentationController model).
  <Sheet bind:open title="Shut down" detents={['auto']}> ... </Sheet>
  detents: 'auto' (fit content), 'medium' (~half), 'large' (near full). Drag the grabber/header,
  or the content when it's scrolled to the top. Dismisses downward with velocity. Esc closes.

  surface: 'grouped' (default; iOS form sheet: grey in light / elevated in dark, so `.surface` cards
           and ListGroups inside read as inset cards) | 'plain' (one flat surface colour).
  leading / trailing: snippets placed before the title / before the close button in the default
           header. `header` still replaces the whole header (title + close).
  background: snippet drawn full-bleed behind everything (clipped to the panel); panelStyle: extra
           inline style on the panel. The header draws a scroll-edge hairline once content scrolls.
  Buttons, links and inputs in the header get their clicks; dragging starts once the pointer moves.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import { tick, untrack } from 'svelte';
  import { portal, spring, SPRINGS, VelocityTracker, rubber } from '$lib/core/motion';
  import { haptic } from '$lib/core/haptics';
  import { getLayer } from '$lib/router/layer';
  import { nav } from '$lib/router/router.svelte.js';
  import Icon from './Icon.svelte';
  import Pressable from './Pressable.svelte';

  type Detent = 'auto' | 'medium' | 'large';
  interface Props {
    open?: boolean;
    title?: string;
    subtitle?: string;
    detents?: Detent[];
    dismissible?: boolean;
    /** show the round close button in the header */
    closeButton?: boolean;
    onclose?: () => void;
    header?: Snippet;
    /** before the title in the default header (e.g. a back button or icon) */
    leading?: Snippet;
    /** after the title, before the close button (e.g. an Edit / Share button) */
    trailing?: Snippet;
    /** background treatment; default 'grouped' */
    surface?: 'grouped' | 'plain';
    footer?: Snippet;
    /** full-bleed layer behind the header/content/footer (artwork, gradient…); clipped to the panel */
    background?: Snippet;
    /** extra inline style for the panel (e.g. `--bg-sheet: …` or a custom background colour) */
    panelStyle?: string;
    children: Snippet;
    class?: string;
  }

  let {
    open = $bindable(false),
    title,
    subtitle,
    detents = ['auto'],
    dismissible = true,
    closeButton = true,
    onclose,
    header,
    leading,
    trailing,
    surface = 'grouped',
    footer,
    background,
    panelStyle = '',
    children,
    class: cls = '',
  }: Props = $props();

  let mounted = $state(false);
  let panel = $state<HTMLDivElement>();
  let scroller = $state<HTMLDivElement>();
  let H = $state(0); // panel height
  let y = $state(10000); // translateY of the panel
  let vh = $state(typeof innerHeight === 'number' ? innerHeight : 800);
  let anim: { cancel: () => { value: number; velocity: number } } | null = null;
  let lastFocus: Element | null = null;
  /** content scrolled off the top → the header shows its scroll-edge hairline */
  let scrolled = $state(false);
  const titleId = `sheet-${Math.random().toString(36).slice(2, 8)}`;

  const isLarge = $derived(detents.includes('large'));
  const stops = $derived.by(() => {
    const ys = detents.map((d) => (d === 'medium' ? Math.max(0, H - vh * 0.52) : 0));
    return [...new Set(ys)].sort((a, b) => a - b);
  });
  const restY = $derived(stops[stops.length - 1] ?? 0); // initial (lowest open) position
  const closedY = $derived(H + 24);
  const scrim = $derived(Math.max(0, Math.min(1, 1 - (y - restY) / Math.max(1, closedY - restY))));

  $effect(() => {
    const o = open;
    const m = mounted;
    // untracked: show/hide read `y` — tracking it would restart the spring on every frame
    untrack(() => {
      if (o && !m) show();
      else if (!o && m) hide();
    });
  });

  async function show() {
    lastFocus = document.activeElement;
    mounted = true;
    scrolled = false;
    vh = innerHeight;
    await tick();
    if (!panel) return;
    H = panel.offsetHeight;
    y = H + 24;
    await tick();
    animateTo(restY, 0);
    panel.focus({ preventScroll: true });
  }

  function hide(velocity = 0) {
    animateTo(closedY, velocity, () => {
      mounted = false;
      (lastFocus as HTMLElement | null)?.focus?.({ preventScroll: true });
    });
  }

  function close(velocity = 0) {
    if (!dismissible) {
      animateTo(restY, velocity);
      return;
    }
    open = false;
    onclose?.();
    hide(velocity);
  }

  // A sheet belongs to the page (layer) and tab it was opened on: switching tabs, pushing a page on
  // top or popping its page dismisses it (even non-dismissible ones — they'd otherwise float over
  // an unrelated screen). Global sheets (no layer, e.g. ExplainSheet) close on tab change.
  const layer = getLayer();
  let openedOn: string | null = null;
  $effect(() => {
    const isOpen = open;
    const tab = nav.activeTab;
    const visible = layer ? layer.active : true;
    untrack(() => {
      if (!isOpen) {
        openedOn = null;
        return;
      }
      if (openedOn === null && visible) {
        openedOn = tab;
        return;
      }
      // switched tab / covered / popped — or asked to open while its page is hidden (e.g. a lazy
      // page's ?sheet= deep link resolving after the user already moved to another tab)
      if (openedOn === null || tab !== openedOn || !visible) {
        openedOn = null;
        open = false;
        onclose?.(); // the open/mounted effect above animates it out
      }
    });
  });

  function animateTo(target: number, velocity: number, done?: () => void) {
    anim?.cancel();
    anim = spring({
      from: y,
      to: target,
      velocity,
      ...SPRINGS.sheet,
      onUpdate: (v) => (y = v),
      onDone: () => {
        anim = null;
        done?.();
      },
    });
  }

  // keep H in sync with content changes
  $effect(() => {
    if (!panel) return;
    const ro = new ResizeObserver(() => {
      if (!panel) return;
      const nh = panel.offsetHeight;
      if (Math.abs(nh - H) > 1 && !dragging && open) {
        H = nh;
        if (!anim) y = Math.min(y, restY);
      } else H = nh;
    });
    ro.observe(panel);
    return () => ro.disconnect();
  });

  // ---------------- drag ----------------
  let dragging = false;
  let startY = 0;
  let startSheetY = 0;
  const vt = new VelocityTracker();

  function dragStart(clientY: number) {
    const s = anim?.cancel();
    anim = null;
    if (s) y = s.value;
    dragging = true;
    startY = clientY;
    startSheetY = y;
    vt.reset();
    vt.add(0, clientY);
  }
  function dragMove(clientY: number) {
    if (!dragging) return;
    vt.add(0, clientY);
    const raw = startSheetY + (clientY - startY);
    const top = stops[0] ?? 0;
    y = raw < top ? top + rubber(raw - top, vh * 0.25) : raw;
  }
  function dragEnd() {
    if (!dragging) return;
    dragging = false;
    const v = vt.velocity.y; // px/s, + = down
    const projected = y + v * 0.18;
    if (dismissible && (projected > restY + (closedY - restY) * 0.5 || v > 900)) {
      haptic('light');
      close(v);
      return;
    }
    // nearest stop to the projected position
    let best = stops[0] ?? 0;
    for (const s of stops) if (Math.abs(s - projected) < Math.abs(best - projected)) best = s;
    animateTo(best, v);
  }

  // Pressing an interactive element in the header must still click it, so the drag (and pointer
  // capture, which retargets the click) only starts once the pointer has really moved.
  const INTERACTIVE = 'button, a[href], input, textarea, select, label, [role="button"], [contenteditable], .pressable';
  let pending: { id: number; y: number } | null = null;
  function onHandleDown(e: PointerEvent) {
    if (e.button > 0) return;
    const el = e.currentTarget as HTMLElement;
    if ((e.target as Element | null)?.closest?.(INTERACTIVE)) {
      pending = { id: e.pointerId, y: e.clientY };
      return;
    }
    el.setPointerCapture(e.pointerId);
    dragStart(e.clientY);
  }
  function onHandleMove(e: PointerEvent) {
    if (pending && pending.id === e.pointerId) {
      if (Math.abs(e.clientY - pending.y) < 8) return;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      dragStart(pending.y);
      pending = null;
    }
    dragMove(e.clientY);
  }
  function onHandleUp() {
    pending = null;
    dragEnd();
  }

  // content: take over the drag when scrolled to top and pulling down (touch only)
  let touchStartY = 0;
  let touchTaking = false;
  function onTouchStart(e: TouchEvent) {
    touchStartY = e.touches[0].clientY;
    touchTaking = false;
  }
  function onTouchMove(e: TouchEvent) {
    const cy = e.touches[0].clientY;
    const dy = cy - touchStartY;
    if (!touchTaking) {
      const atTop = (scroller?.scrollTop ?? 0) <= 0;
      const canExpand = isLarge && y > (stops[0] ?? 0) + 1 && dy < 0;
      if ((atTop && dy > 6) || canExpand) {
        touchTaking = true;
        dragStart(cy);
      } else return;
    }
    e.preventDefault();
    dragMove(cy);
  }
  function onTouchEnd() {
    if (touchTaking) dragEnd();
    touchTaking = false;
  }

  // touchmove must be non-passive to preventDefault
  $effect(() => {
    const el = scroller;
    if (!el) return;
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => el.removeEventListener('touchmove', onTouchMove);
  });

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && dismissible) {
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab' && panel) {
      const f = panel.querySelectorAll<HTMLElement>('button, [href], input, textarea, select, [tabindex]:not([tabindex="-1"])');
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  function onResize() {
    vh = innerHeight;
  }
</script>

<svelte:window onresize={onResize} />

{#if mounted}
  <div class="sheet-root" use:portal onkeydown={onKey} role="presentation">
    <div class="scrim" style="opacity:{scrim}" onclick={() => close()} aria-hidden="true"></div>
    <div
      bind:this={panel}
      class="panel {cls}"
      class:large={isLarge}
      class:grouped={surface === 'grouped'}
      style="transform: translate3d(0, {y}px, 0); {panelStyle}"
      role="dialog"
      aria-modal="true"
      aria-labelledby={title ? titleId : undefined}
      tabindex="-1"
    >
      {#if background}<div class="panel-bg" aria-hidden="true">{@render background()}</div>{/if}
      <div
        class="grab-zone"
        class:scrolled
        onpointerdown={onHandleDown}
        onpointermove={onHandleMove}
        onpointerup={onHandleUp}
        onpointercancel={onHandleUp}
        role="presentation"
      >
        <div class="grabber" aria-hidden="true"></div>
        {#if header}
          {@render header()}
        {:else if title || closeButton || leading || trailing}
          <div class="head" class:has-leading={!!leading}>
            {#if leading}<div class="lead">{@render leading()}</div>{/if}
            <div class="titles">
              {#if title}<h2 id={titleId} class="t-headline">{title}</h2>{/if}
              {#if subtitle}<p class="t-footnote t-secondary">{subtitle}</p>{/if}
            </div>
            {#if trailing}<div class="trail">{@render trailing()}</div>{/if}
            {#if closeButton && dismissible}
              <Pressable class="ao-sheet-close" label="Close" onclick={() => close()}>
                <span class="close-glyph"><Icon name="close" size={14} stroke={2.6} /></span>
              </Pressable>
            {/if}
          </div>
        {/if}
      </div>
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="content" bind:this={scroller} onscroll={() => (scrolled = (scroller?.scrollTop ?? 0) > 1)} ontouchstart={onTouchStart} ontouchend={onTouchEnd} ontouchcancel={onTouchEnd}>
        {@render children()}
      </div>
      {#if footer}<div class="footer">{@render footer()}</div>{/if}
    </div>
  </div>
{/if}

<style>
  .sheet-root {
    position: fixed;
    inset: 0;
    z-index: var(--z-sheet);
  }
  .scrim {
    position: absolute;
    inset: 0;
    background: var(--scrim);
    will-change: opacity;
  }
  .panel {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    margin: 0 auto;
    max-width: 640px;
    max-height: calc(100% - max(54px + var(--header-gap, 0px), var(--safe-top)));
    display: flex;
    flex-direction: column;
    background: var(--surface);
    border-radius: var(--r-sheet) var(--r-sheet) 0 0;
    box-shadow: var(--shadow-pop);
    padding-bottom: max(var(--sp-4), env(safe-area-inset-bottom));
    will-change: transform;
    outline: none;
    overflow: hidden;
  }
  .panel.large {
    height: 100%;
  }
  /* extend the surface below the screen so spring overshoot never shows a gap */
  .panel::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 100%;
    height: 200px;
    background: inherit;
  }
  /* iOS form sheet: light = grey sheet / white cards; dark = elevated sheet / lighter cards.
     Everything that used the card colour (--surface) inside keeps matching the cards. */
  .panel.grouped {
    background: var(--bg-sheet);
  }
  :global(:root:not([data-theme='light'])) .panel.grouped {
    --surface: oklch(0.265 calc(var(--tint) * 1.4) var(--hue));
    --surface-2: oklch(0.31 calc(var(--tint) * 1.5) var(--hue));
    --surface-3: oklch(0.355 calc(var(--tint) * 1.6) var(--hue));
  }
  .grab-zone {
    position: relative;
    z-index: 1;
    flex-shrink: 0;
    touch-action: none;
    cursor: grab;
    padding-top: 6px;
    transition: box-shadow var(--dur-fast) var(--ease-out);
  }
  /* scroll-edge hairline once the content has scrolled under the header */
  .grab-zone.scrolled {
    box-shadow: 0 0.5px 0 var(--separator);
  }
  .panel-bg {
    position: absolute;
    inset: 0;
    z-index: 0;
    overflow: hidden;
    pointer-events: none;
  }
  .panel-bg ~ .content,
  .panel-bg ~ .footer {
    position: relative;
    z-index: 1;
  }
  .grabber {
    width: 36px;
    height: 5px;
    border-radius: 3px;
    background: var(--fill);
    margin: 0 auto 4px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: var(--sp-2) var(--sp-3) var(--sp-3) var(--sp-5);
    min-height: 52px;
  }
  .head.has-leading {
    padding-left: var(--sp-3);
  }
  .titles {
    flex: 1;
    min-width: 0;
  }
  .lead,
  .trail {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    flex-shrink: 0;
  }
  :global(.ao-sheet-close) {
    width: 44px;
    height: 44px;
    display: grid !important;
    place-items: center;
    flex-shrink: 0;
  }
  .close-glyph {
    width: 30px;
    height: 30px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--fill-2);
    color: var(--label-2);
  }
  .content {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
    padding: 0 var(--sp-5);
  }
  .footer {
    flex-shrink: 0;
    padding: var(--sp-3) var(--sp-5) 0;
  }
</style>
