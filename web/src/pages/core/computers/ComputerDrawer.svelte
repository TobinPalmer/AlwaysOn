<!--
  The computer sidebar: an iPadOS-style drawer that slides in from the left over a dimming scrim.
  Lists every computer (live status dot, current one checked, ⓘ to manage), "All Computers" (the
  overview) and "Add Computer…".
  Opens from the computer chip in tab-root headers (computers.drawer = true) or by dragging in from
  the left edge on a tab root (nav.depth === 0, so the stack's swipe-back on pushed pages is never
  shadowed). The panel follows the finger and settles with a velocity-aware spring; drag it (or the
  scrim) left to close.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ComputerGlyph from './ComputerGlyph.svelte';
  import ManageComputerSheet from './ManageComputerSheet.svelte';
  import { computers } from '$lib/core/computers.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { spring, SPRINGS, VelocityTracker, rubber } from '$lib/core/motion';
  import { haptic, isIOS } from '$lib/core/haptics';
  import { pct } from '$lib/core/format';
  import { presence, activity } from './status';

  let panel = $state<HTMLElement>();
  let width = $state(320);
  /** 0 = closed, 1 = open */
  let p = $state(0);
  let dragging = $state(false);
  let anim: { cancel: () => { value: number; velocity: number } } | null = null;

  const visible = $derived(p > 0.001 || dragging || computers.drawer);

  function animateTo(to: number, velocity = 0) {
    anim?.cancel();
    const cfg = to === 1 ? SPRINGS.snappy : SPRINGS.sheet;
    anim = spring({
      from: p,
      to,
      velocity,
      stiffness: cfg.stiffness,
      damping: cfg.damping,
      restDelta: 0.001,
      restSpeed: 0.01,
      onUpdate: (v) => (p = v),
      onDone: () => (anim = null),
    });
  }

  // computers.drawer is the source of truth; gestures and taps flip it
  $effect(() => {
    const open = computers.drawer;
    untrack(() => {
      if (dragging) return;
      animateTo(open ? 1 : 0);
    });
  });

  // poll statuses while the sidebar is up
  $effect(() => {
    if (!computers.drawer) return;
    return computers.watch();
  });

  // Esc closes; focus moves into the panel when it opens
  $effect(() => {
    if (!computers.drawer) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !computers.managing) close();
    };
    addEventListener('keydown', onKey);
    queueMicrotask(() => panel?.focus({ preventScroll: true }));
    return () => removeEventListener('keydown', onKey);
  });

  function close() {
    computers.drawer = false;
  }

  function pick(id: string) {
    if (id === computers.activeId) {
      haptic('tick');
      close();
      return;
    }
    haptic('select');
    computers.switchTo(id);
  }

  // ───────── gestures ─────────
  const standalone =
    typeof window !== 'undefined' &&
    ((navigator as Navigator & { standalone?: boolean }).standalone === true || matchMedia('(display-mode: standalone)').matches);
  /** iOS Safari (not the home-screen app) owns the left edge for history back. */
  const edgeEnabled = !isIOS || standalone;

  let g: { x0: number; y0: number; p0: number; decided: boolean; vt: VelocityTracker; edge: boolean } | null = null;

  function canEdgeOpen(e: TouchEvent): boolean {
    if (!edgeEnabled || computers.drawer || computers.overview || nav.depth > 0 || nav.leaving) return false;
    const t = e.touches[0];
    if (e.touches.length > 1 || t.clientX > 24) return false;
    // only from the page stack itself (not sheets, menus or the tab bar, which live outside it)
    const target = e.target as Element | null;
    return !!target?.closest?.('.stack');
  }

  function onDocStart(e: TouchEvent) {
    if (!canEdgeOpen(e)) return;
    const t = e.touches[0];
    width = panel?.offsetWidth || width;
    g = { x0: t.clientX, y0: t.clientY, p0: 0, decided: false, vt: new VelocityTracker(), edge: true };
    g.vt.add(t.clientX, t.clientY);
  }

  function onPanelStart(e: TouchEvent) {
    if (!computers.drawer || e.touches.length > 1) return;
    const t = e.touches[0];
    width = panel?.offsetWidth || width;
    g = { x0: t.clientX, y0: t.clientY, p0: p, decided: false, vt: new VelocityTracker(), edge: false };
    g.vt.add(t.clientX, t.clientY);
  }

  function onMove(e: TouchEvent) {
    if (!g) return;
    const t = e.touches[0];
    const dx = t.clientX - g.x0;
    const dy = t.clientY - g.y0;
    if (!g.decided) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        g = null;
        return;
      }
      if (g.edge ? dx < 8 : dx > -8) return;
      g.decided = true;
      dragging = true;
      anim?.cancel();
      anim = null;
      if (g.edge) haptic('light');
    }
    if (e.cancelable) e.preventDefault();
    g.vt.add(t.clientX, t.clientY);
    let next = g.p0 + dx / width;
    if (next > 1) next = 1 + rubber(next - 1, 1, 0.15);
    p = Math.max(0, next);
  }

  function onEnd() {
    if (!g) return;
    const cur = g;
    g = null;
    if (!cur.decided) return;
    dragging = false;
    const v = cur.vt.velocity.x / width; // panel-widths per second
    const open = v > 0.6 ? true : v < -0.6 ? false : p > 0.5;
    if (open !== computers.drawer) {
      computers.drawer = open; // the effect animates; keep the finger's velocity
      if (open) haptic('tick');
    }
    animateTo(open ? 1 : 0, v);
  }

  $effect(() => {
    document.addEventListener('touchstart', onDocStart, { passive: true });
    document.addEventListener('touchmove', onMove, { passive: false });
    document.addEventListener('touchend', onEnd);
    document.addEventListener('touchcancel', onEnd);
    return () => {
      document.removeEventListener('touchstart', onDocStart);
      document.removeEventListener('touchmove', onMove);
      document.removeEventListener('touchend', onEnd);
      document.removeEventListener('touchcancel', onEnd);
    };
  });

  function sub(id: string): string {
    const c = computers.list.find((x) => x.id === id)!;
    const pr = presence(c);
    const s = computers.status[id]?.summary;
    if (pr.online && s) {
      const bits = [`CPU ${pct(s.cpu.usage)}`];
      if (s.miner?.state === 'mining') bits.push('Mining');
      else if (s.battery) bits.push(`${pct(s.battery.percent)} battery`);
      const act = activity(s);
      if (act) bits.push(act.label);
      return bits.join(' · ');
    }
    return pr.seen && !pr.online && pr.label === 'Offline' ? pr.seen : pr.label;
  }
</script>

{#if visible}
  <div class="drawer" style="--p:{p}" class:dragging>
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="scrim" onclick={close} ontouchstart={onPanelStart}></div>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div
      class="panel"
      bind:this={panel}
      bind:offsetWidth={width}
      style="transform:translate3d({(Math.min(p, 1.06) - 1) * 100}%,0,0)"
      tabindex="-1"
      aria-label="Computers"
      aria-modal="true"
      role="dialog"
      ontouchstart={onPanelStart}
      inert={!computers.drawer ? true : undefined}
    >
      <div class="inner">
        <h2 class="title">Computers</h2>

        <div class="group" role="list">
          {#each computers.list as c (c.id)}
            {@const pr = presence(c)}
            {@const current = c.id === computers.activeId}
            <div class="crow" role="listitem">
              <Pressable class="cmain" feedback="highlight" haptic={false} onclick={() => pick(c.id)} label="{c.name}, {pr.label}{current ? ', current' : ''}" selected={current}>
                <span class="glyph-wrap">
                  <ComputerGlyph platform={c.platform} form={c.form} size={36} dim={!pr.online && pr.label !== 'Checking…'} />
                  <span class="sdot tone-{pr.tone}" aria-hidden="true"></span>
                </span>
                <span class="ctext">
                  <span class="cname">{c.name}</span>
                  <span class="csub">{sub(c.id)}</span>
                </span>
                {#if current}<span class="check" aria-hidden="true"><Icon name="check" size={18} stroke={2.6} /></span>{/if}
              </Pressable>
              <Pressable class="info" haptic="tick" label="Manage {c.name}" onclick={() => (computers.managing = c.id)}>
                <Icon name="info" size={20} stroke={1.9} />
              </Pressable>
            </div>
          {/each}
        </div>

        <div class="group">
          {#if computers.multiple}
            <Pressable class="arow" feedback="highlight" haptic="tick" onclick={() => computers.openOverview()}>
              <span class="aicon"><Icon name="devices" size={19} stroke={2} /></span>
              <span class="alabel">All Computers</span>
              <Icon name="chevron-right" size={15} stroke={2.25} class="achev" />
            </Pressable>
          {/if}
          <Pressable class="arow" feedback="highlight" haptic="tick" onclick={() => (computers.adding = {})}>
            <span class="aicon accent"><Icon name="plus" size={19} stroke={2.2} /></span>
            <span class="alabel accent">Add Computer…</span>
          </Pressable>
        </div>

        <p class="hint">Computers on your tailnet running AlwaysOn show up when you add one.</p>
      </div>
    </div>
  </div>
{/if}

<ManageComputerSheet />

<style>
  .drawer {
    position: fixed;
    inset: 0;
    z-index: calc(var(--z-sheet) - 5);
  }
  .scrim {
    position: absolute;
    inset: 0;
    background: var(--scrim);
    opacity: min(var(--p), 1);
    touch-action: none;
  }
  .panel {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: min(86vw, 340px);
    background: var(--bg-grouped);
    box-shadow: var(--shadow-float);
    border-radius: 0 22px 22px 0;
    outline: none;
    will-change: transform;
    overflow: hidden;
  }
  .inner {
    height: 100%;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: calc(var(--safe-top) + 14px) 16px calc(var(--safe-bottom) + 24px);
    scrollbar-width: none;
  }
  .inner::-webkit-scrollbar {
    display: none;
  }
  .title {
    margin: 6px 4px 14px;
    font-size: var(--fs-title1);
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
    color: var(--label);
  }
  .group {
    border-radius: var(--r-card);
    background: var(--surface);
    overflow: hidden;
    margin-bottom: 18px;
  }
  .crow {
    position: relative;
    display: flex;
    align-items: stretch;
  }
  .crow + .crow::before,
  .group :global(.arow + .arow)::before {
    content: '';
    position: absolute;
    top: 0;
    left: 62px;
    right: 0;
    height: 0.5px;
    background: var(--separator);
    z-index: 1;
  }
  .group :global(.arow) {
    position: relative;
  }
  .crow :global(.cmain) {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 60px;
    padding: 10px 4px 10px 14px;
  }
  .glyph-wrap {
    position: relative;
    flex: none;
  }
  .sdot {
    position: absolute;
    right: -3px;
    bottom: -3px;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    border: 2.5px solid var(--surface);
    background: var(--label-3);
    box-sizing: border-box;
    transition: background-color var(--dur-ui) var(--ease-out);
  }
  .sdot.tone-good {
    background: var(--good);
  }
  .sdot.tone-warn {
    background: var(--warn);
  }
  .ctext {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .cname {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .csub {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .check {
    flex: none;
    color: var(--accent);
    display: grid;
    place-items: center;
    width: 24px;
  }
  .crow :global(.info) {
    flex: none;
    width: 44px;
    display: grid;
    place-items: center;
    color: var(--accent);
    margin-right: 4px;
  }
  .group :global(.arow) {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 52px;
    padding: 0 14px;
  }
  .aicon {
    width: 36px;
    display: grid;
    place-items: center;
    color: var(--label-2);
  }
  .alabel {
    flex: 1;
    font-size: var(--fs-body);
    color: var(--label);
  }
  .accent {
    color: var(--accent);
  }
  .group :global(.achev) {
    color: var(--label-3);
  }
  .hint {
    margin: -6px 8px 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    text-wrap: pretty;
  }
</style>
