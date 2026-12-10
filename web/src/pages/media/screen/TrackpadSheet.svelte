<!--
  Quick trackpad sheet for the Screen page (the full one lives on the Input page).
    one finger     move the pointer (accelerated)        tap          left click
    two fingers    scroll (natural)                      two-finger tap  right click
    hold, then move  click-and-drag
  Plus big Left / Right buttons like a laptop pad.
    <TrackpadSheet bind:open send={sendInput} />
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { haptic } from '$lib/core/haptics';
  import { nav } from '$lib/router/router.svelte.js';
  import type { InputMsg } from '$lib/types/desktop';

  interface Props {
    open?: boolean;
    send: (m: InputMsg) => void;
  }
  let { open = $bindable(false), send }: Props = $props();

  const pts = new Map<number, { x: number; y: number }>();
  let mode: 'idle' | 'tap' | 'move' | 'hold' | 'drag' | 'two' | 'scroll' = 'idle';
  let sx = 0;
  let sy = 0;
  let lx = 0;
  let ly = 0;
  let t0 = 0;
  let lp: ReturnType<typeof setTimeout> | undefined;
  let acc = { x: 0, y: 0, sx: 0, sy: 0 };
  let flushT: ReturnType<typeof setTimeout> | undefined;
  let touching = $state(false);
  let dragging = $state(false);

  function flush() {
    clearTimeout(flushT);
    flushT = undefined;
    const dx = Math.round(acc.x);
    const dy = Math.round(acc.y);
    if (dx || dy) {
      send({ type: 'move_rel', dx, dy });
      acc.x -= dx;
      acc.y -= dy;
    }
    const sdx = Math.round(acc.sx * 100) / 100;
    const sdy = Math.round(acc.sy * 100) / 100;
    if (sdx || sdy) {
      send({ type: 'scroll', ...(sdx ? { dx: sdx } : {}), ...(sdy ? { dy: sdy } : {}) });
      acc.sx -= sdx;
      acc.sy -= sdy;
    }
  }
  const queue = () => (flushT ??= setTimeout(flush, 24));
  const centre = () => {
    const v = [...pts.values()];
    return { x: v.reduce((s, p) => s + p.x, 0) / v.length, y: v.reduce((s, p) => s + p.y, 0) / v.length };
  };

  function down(e: PointerEvent) {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    touching = true;
    clearTimeout(lp);
    if (pts.size === 1) {
      mode = 'tap';
      sx = lx = e.clientX;
      sy = ly = e.clientY;
      t0 = performance.now();
      lp = setTimeout(() => {
        if (mode !== 'tap') return;
        mode = 'hold';
        haptic('medium');
      }, 420);
    } else if (pts.size === 2) {
      if (mode === 'drag') endDrag();
      mode = 'two';
      const c = centre();
      lx = sx = c.x;
      ly = sy = c.y;
      t0 = performance.now();
    }
  }
  function move(e: PointerEvent) {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (mode === 'two' || mode === 'scroll') {
      const c = centre();
      if (mode === 'two' && Math.hypot(c.x - sx, c.y - sy) > 8) mode = 'scroll';
      if (mode === 'scroll') {
        acc.sx += (lx - c.x) / 30;
        acc.sy += (ly - c.y) / 30;
        queue();
      }
      lx = c.x;
      ly = c.y;
      return;
    }
    const d = Math.hypot(e.clientX - sx, e.clientY - sy);
    if (mode === 'tap' && d > 6) {
      clearTimeout(lp);
      mode = 'move';
    }
    if (mode === 'hold' && d > 6) {
      mode = 'drag';
      dragging = true;
      send({ type: 'down', button: 'left' });
      haptic('light');
    }
    if (mode === 'move' || mode === 'drag') {
      const dx = e.clientX - lx;
      const dy = e.clientY - ly;
      const v = Math.hypot(dx, dy);
      const gain = 1.4 + Math.min(2.6, v / 7); // accelerate fast flicks
      acc.x += dx * gain;
      acc.y += dy * gain;
      queue();
    }
    lx = e.clientX;
    ly = e.clientY;
  }
  function endDrag() {
    flush();
    send({ type: 'up', button: 'left' });
    dragging = false;
    haptic('light');
  }
  function up(e: PointerEvent) {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    clearTimeout(lp);
    const quick = performance.now() - t0 < 260;
    if (mode === 'two') {
      if (pts.size === 0 && quick && e.type !== 'pointercancel') click('right');
      if (pts.size === 0) mode = 'idle';
      else mode = 'two';
    } else if (mode === 'scroll') {
      if (pts.size === 0) {
        flush();
        mode = 'idle';
      }
    } else if (pts.size === 0) {
      if (mode === 'tap' && e.type !== 'pointercancel') click('left');
      else if (mode === 'hold') click('right');
      else if (mode === 'drag') endDrag();
      else flush();
      mode = 'idle';
    }
    touching = pts.size > 0;
  }
  function click(button: 'left' | 'right') {
    haptic(button === 'right' ? 'medium' : 'light');
    send({ type: 'click', button });
  }
</script>

<Sheet bind:open title="Trackpad" subtitle="Moves the pointer on your PC">
  {#snippet trailing()}
    <Button
      variant="plain"
      size="sm"
      haptic="tick"
      onclick={() => {
        open = false;
        nav.push('input');
      }}>Full trackpad</Button
    >
  {/snippet}
  <div class="tp">
    <div
      class="pad"
      class:touching
      class:dragging
      role="application"
      aria-label="Trackpad — tap to click, two-finger tap to right-click, two fingers to scroll, hold then move to drag"
      onpointerdown={down}
      onpointermove={move}
      onpointerup={up}
      onpointercancel={up}
      oncontextmenu={(e) => e.preventDefault()}
    >
      <span class="pad-hint">
        {#if dragging}<Icon name="hand" size={16} stroke={2} />Dragging — lift to drop{:else}Tap to click · two fingers to scroll{/if}
      </span>
    </div>
    <div class="btns">
      <button class="btn" onpointerdown={() => haptic('light')} onclick={() => send({ type: 'click', button: 'left' })} aria-label="Left click">Left</button>
      <button class="btn" onpointerdown={() => haptic('medium')} onclick={() => send({ type: 'click', button: 'right' })} aria-label="Right click">Right</button>
    </div>
  </div>
</Sheet>

<style>
  .tp {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 0 var(--sp-4) var(--sp-4);
  }
  .pad {
    position: relative;
    height: min(38dvh, 280px);
    border-radius: var(--r-card) var(--r-card) 10px 10px;
    background: var(--surface);
    box-shadow: var(--shadow-card), inset 0 0 0 0.5px var(--hairline);
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    transition: background var(--dur-fast) var(--ease-out);
  }
  .pad.touching {
    background: color-mix(in srgb, var(--accent) 6%, var(--surface));
  }
  .pad.dragging {
    box-shadow: var(--shadow-card), inset 0 0 0 2px var(--accent);
  }
  .pad-hint {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 14px;
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    pointer-events: none;
  }
  .btns {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .btn {
    height: 52px;
    border: 0;
    border-radius: 10px;
    background: var(--surface);
    box-shadow: var(--shadow-card), inset 0 0 0 0.5px var(--hairline);
    color: var(--label-2);
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    cursor: pointer;
    transition: transform var(--dur-spring-press) var(--spring-press), background var(--dur-fast) var(--ease-out);
  }
  .btn:first-child {
    border-bottom-left-radius: var(--r-card);
  }
  .btn:last-child {
    border-bottom-right-radius: var(--r-card);
  }
  .btn:active {
    transform: scale(0.97);
    background: var(--fill-2);
  }
  .btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  @media (prefers-reduced-motion: reduce) {
    .pad,
    .btn {
      transition: none;
    }
  }
</style>
