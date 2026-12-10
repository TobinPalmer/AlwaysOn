<!--
  The live PC picture plus every gesture on it. Used inline on the Screen page and inside the
  full-screen viewer.
    View mode     pinch / two-finger pan to zoom · double-tap zooms to the window under your finger
                  (or 2.5×), double-tap again to fit · tap → ontap (full screen toggles its toolbar)
    Control mode  tap = click · long-press = right-click · long-press then move = click-and-drag
                  (down … move … up) · drag with one finger when zoomed = pan, otherwise moves the
                  pointer · two fingers: pinch = zoom, slide = scroll (fractional notches)
    Both          two-finger double-tap → onfullscreen · ctrl+wheel zoom · wheel scrolls in control
  `rotated` = an ancestor is CSS-rotated 90° clockwise; pointer positions are mapped back.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { clamp } from '$lib/core/format';
  import type { InputMsg } from '$lib/types/desktop';
  import type { Rect, WinRect } from './types';

  interface Props {
    src: string | null;
    control?: boolean;
    rotated?: boolean;
    /** window rects (normalized, front first) — enables "fit window" zoom */
    windows?: WinRect[];
    send: (m: InputMsg) => void;
    onfullscreen?: () => void;
    /** single tap in view mode (after the double-tap window) */
    ontap?: () => void;
    /** any touch on the picture */
    onactivity?: () => void;
    /** show the zoom pill (the full-screen toolbar has its own) */
    pill?: boolean;
    zoom?: number;
    label?: string;
    class?: string;
    children?: Snippet;
  }

  let {
    src,
    control = false,
    rotated = false,
    windows = [],
    send,
    onfullscreen,
    ontap,
    onactivity,
    pill = true,
    zoom = $bindable(1),
    label,
    class: cls = '',
    children,
  }: Props = $props();

  let box = $state<HTMLDivElement>();
  let tx = $state(0);
  let ty = $state(0);
  let animating = $state(false);
  let ripples = $state<{ id: number; x: number; y: number; right: boolean }[]>([]);
  let grab = $state<{ x: number; y: number; dragging: boolean } | null>(null);
  let scrolling = $state<{ x: number; y: number } | null>(null);
  let rid = 0;

  const active = $derived(windows.find((w) => w.focused) ?? windows[0] ?? null);

  // ------------------------------------------------------------------ geometry
  function local(e: PointerEvent | MouseEvent) {
    const r = box!.getBoundingClientRect();
    const sx = e.clientX - r.left;
    const sy = e.clientY - r.top;
    return rotated ? { x: sy, y: r.width - sx } : { x: sx, y: sy };
  }
  function clampPan(nx: number, ny: number, nz = zoom) {
    if (!box) return [nx, ny];
    const w = box.clientWidth;
    const h = box.clientHeight;
    return [clamp(nx, w - w * nz, 0), clamp(ny, h - h * nz, 0)];
  }
  /** box-local point → normalized position on the monitor */
  function norm(x: number, y: number) {
    const w = box!.clientWidth;
    const h = box!.clientHeight;
    const r4 = (v: number) => Math.round(v * 10000) / 10000;
    return { x: r4(clamp((x - tx) / zoom / w, 0, 1)), y: r4(clamp((y - ty) / zoom / h, 0, 1)) };
  }
  function zoomTo(nz: number, cx: number, cy: number) {
    const ix = (cx - tx) / zoom;
    const iy = (cy - ty) / zoom;
    nz = clamp(nz, 1, 5);
    const [nx, ny] = clampPan(cx - ix * nz, cy - iy * nz, nz);
    zoom = nz;
    tx = nx;
    ty = ny;
  }
  function animate(fn: () => void) {
    animating = true;
    fn();
    setTimeout(() => (animating = false), 320);
  }

  /** Fit everything. */
  export function reset(anim = true) {
    const f = () => ((zoom = 1), (tx = 0), (ty = 0));
    if (anim) animate(f);
    else f();
  }
  /** Zoom so a window's width fills the view (top-aligned when it's taller than the view). */
  export function fitRect(r: Rect, anim = true) {
    if (!box) return;
    const w = box.clientWidth;
    const h = box.clientHeight;
    const nz = clamp(1 / Math.max(r.w, 0.05), 1, 5);
    let nx = -r.x * w * nz;
    let ny = r.h * h * nz > h ? -r.y * h * nz : h / 2 - (r.y + r.h / 2) * h * nz;
    [nx, ny] = clampPan(nx, ny, nz);
    const f = () => ((zoom = nz), (tx = nx), (ty = ny));
    if (anim) animate(f);
    else f();
  }
  /** Fit the focused window; false when there are no window positions. */
  export function fitActive(anim = true) {
    if (!active || active.rect.w > 0.9) return false;
    fitRect(active.rect, anim);
    return true;
  }
  export const zoomedIn = () => zoom > 1.01;

  // ------------------------------------------------------------------ feedback
  function ripple(x: number, y: number, right = false) {
    const id = ++rid;
    ripples = [...ripples, { id, x, y, right }];
    setTimeout(() => (ripples = ripples.filter((r) => r.id !== id)), 650);
  }
  function click(x: number, y: number, button: 'left' | 'right' = 'left') {
    const p = norm(x, y);
    ripple(x, y, button === 'right');
    haptic(button === 'right' ? 'medium' : 'light');
    send({ type: 'click', button, x: p.x, y: p.y });
  }

  // throttled pointer moves (hover / drag): at most one every 33 ms, always ending on the last point
  let moveT: ReturnType<typeof setTimeout> | undefined;
  let moveAt = 0;
  let pendingMove: { x: number; y: number } | null = null;
  function flushMove() {
    clearTimeout(moveT);
    moveT = undefined;
    if (!pendingMove) return;
    send({ type: 'move', ...pendingMove });
    pendingMove = null;
    moveAt = performance.now();
  }
  function moveTo(x: number, y: number) {
    pendingMove = norm(x, y);
    const wait = 33 - (performance.now() - moveAt);
    if (wait <= 0) flushMove();
    else moveT ??= setTimeout(flushMove, wait);
  }

  // two-finger scroll: accumulate fractional notches, send at most every 50 ms
  const PX_PER_NOTCH = 36;
  let acc = { dx: 0, dy: 0 };
  let scrollT: ReturnType<typeof setTimeout> | undefined;
  function flushScroll() {
    clearTimeout(scrollT);
    scrollT = undefined;
    const dx = Math.round(acc.dx * 100) / 100;
    const dy = Math.round(acc.dy * 100) / 100;
    if (!dx && !dy) return;
    acc = { dx: acc.dx - dx, dy: acc.dy - dy };
    send({ type: 'scroll', ...(dx ? { dx } : {}), ...(dy ? { dy } : {}) });
  }
  function addScroll(dx: number, dy: number) {
    acc.dx += dx;
    acc.dy += dy;
    scrollT ??= setTimeout(flushScroll, 50);
  }

  // ------------------------------------------------------------------ gestures
  type Mode = 'idle' | 'tap' | 'pan' | 'hover' | 'hold' | 'drag' | 'two' | 'twoUp' | 'pinch' | 'scroll' | 'none';
  const pts = new Map<number, { x: number; y: number }>();
  let g = { mode: 'idle' as Mode, sx: 0, sy: 0, t0x: 0, t0y: 0, d0: 1, z0: 1, mx: 0, my: 0, lx: 0, ly: 0, t: 0 };
  let lp: ReturnType<typeof setTimeout> | undefined;
  let tapT: ReturnType<typeof setTimeout> | undefined;
  let lastTap = { t: 0, x: 0, y: 0 };
  let lastTwoTap = 0;

  const two = () => {
    const [a, b] = [...pts.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
  };

  function down(e: PointerEvent) {
    if (!box || (e.pointerType === 'mouse' && e.button !== 0)) return;
    box.setPointerCapture(e.pointerId);
    const p = local(e);
    pts.set(e.pointerId, p);
    onactivity?.();
    clearTimeout(lp);
    if (pts.size === 1) {
      g = { ...g, mode: 'tap', sx: p.x, sy: p.y, t0x: tx, t0y: ty, lx: p.x, ly: p.y, t: performance.now() };
      if (control) {
        lp = setTimeout(() => {
          if (g.mode !== 'tap') return;
          g.mode = 'hold';
          grab = { x: g.sx, y: g.sy, dragging: false };
          haptic('medium');
        }, 450);
      }
    } else if (pts.size === 2) {
      if (g.mode === 'drag') endDrag();
      grab = null;
      const t = two();
      g = { ...g, mode: 'two', t0x: tx, t0y: ty, d0: t.d, z0: zoom, mx: t.mx, my: t.my, lx: t.mx, ly: t.my, t: performance.now() };
    }
  }

  function move(e: PointerEvent) {
    if (!pts.has(e.pointerId)) return;
    const p = local(e);
    pts.set(e.pointerId, p);

    if ((g.mode === 'two' || g.mode === 'pinch' || g.mode === 'scroll') && pts.size >= 2) {
      const t = two();
      if (g.mode === 'two') {
        const spread = Math.abs(t.d - g.d0);
        const slide = Math.hypot(t.mx - g.mx, t.my - g.my);
        if (spread > 14 || (!control && slide > 10)) {
          g = { ...g, mode: 'pinch', d0: t.d, z0: zoom, mx: t.mx, my: t.my, t0x: tx, t0y: ty };
        } else if (control && slide > 10) {
          g = { ...g, mode: 'scroll', lx: t.mx, ly: t.my };
          const q = norm(t.mx, t.my);
          send({ type: 'move', x: q.x, y: q.y }); // scroll the window under the fingers
          scrolling = { x: t.mx, y: t.my };
          haptic('tick');
        }
        return;
      }
      if (g.mode === 'pinch') {
        const nz = clamp((g.z0 * t.d) / g.d0, 1, 5);
        const ix = (g.mx - g.t0x) / g.z0;
        const iy = (g.my - g.t0y) / g.z0;
        const [nx, ny] = clampPan(t.mx - ix * nz, t.my - iy * nz, nz);
        zoom = nz;
        tx = nx;
        ty = ny;
        return;
      }
      // scroll: natural direction — fingers up = content moves up = scroll down (+dy)
      addScroll((g.lx - t.mx) / PX_PER_NOTCH, (g.ly - t.my) / PX_PER_NOTCH);
      g.lx = t.mx;
      g.ly = t.my;
      scrolling = { x: t.mx, y: t.my };
      return;
    }

    const dist = Math.hypot(p.x - g.sx, p.y - g.sy);
    if (g.mode === 'tap' && dist > 8) {
      clearTimeout(lp);
      g.mode = zoom > 1.01 ? 'pan' : control ? 'hover' : 'none';
    }
    if (g.mode === 'hold' && dist > 6) {
      g.mode = 'drag';
      const s = norm(g.sx, g.sy);
      send({ type: 'down', button: 'left', x: s.x, y: s.y });
      haptic('light');
    }
    if (g.mode === 'pan') {
      const [nx, ny] = clampPan(g.t0x + p.x - g.sx, g.t0y + p.y - g.sy);
      tx = nx;
      ty = ny;
    } else if (g.mode === 'hover') moveTo(p.x, p.y);
    else if (g.mode === 'drag') {
      grab = { x: p.x, y: p.y, dragging: true };
      moveTo(p.x, p.y);
    }
    g.lx = p.x;
    g.ly = p.y;
  }

  function endDrag() {
    flushMove();
    const q = norm(g.lx, g.ly);
    send({ type: 'up', button: 'left', x: q.x, y: q.y });
    haptic('light');
    grab = null;
  }

  function doubleTapZoom(x: number, y: number) {
    haptic('light');
    if (zoom > 1.05) return reset();
    const p = norm(x, y);
    const w = windows.find((v) => p.x >= v.rect.x && p.x <= v.rect.x + v.rect.w && p.y >= v.rect.y && p.y <= v.rect.y + v.rect.h);
    if (w && w.rect.w < 0.85) fitRect(w.rect);
    else animate(() => zoomTo(2.5, x, y));
  }

  function up(e: PointerEvent) {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    clearTimeout(lp);
    const now = performance.now();
    const cancelled = e.type === 'pointercancel';

    if (g.mode === 'two' || g.mode === 'twoUp') {
      if (pts.size === 1) g.mode = 'twoUp';
      else if (pts.size === 0) {
        // a quick two-finger tap; two of them → full screen
        if (!cancelled && now - g.t < 320) {
          if (now - lastTwoTap < 450) {
            lastTwoTap = 0;
            haptic('medium');
            onfullscreen?.();
          } else lastTwoTap = now;
        }
        g.mode = 'idle';
      }
      return;
    }
    if (g.mode === 'pinch' || g.mode === 'scroll') {
      if (g.mode === 'scroll') {
        flushScroll();
        scrolling = null;
      }
      if (pts.size === 1) {
        const [p] = [...pts.values()];
        g = { ...g, mode: zoom > 1.01 ? 'pan' : 'none', sx: p.x, sy: p.y, t0x: tx, t0y: ty };
      } else if (pts.size === 0) {
        g.mode = 'idle';
        if (zoom < 1.04 && zoom !== 1) reset();
      }
      return;
    }
    if (pts.size > 0) return;

    if (g.mode === 'tap' && !cancelled) {
      if (control) click(g.sx, g.sy);
      else if (now - lastTap.t < 320 && Math.hypot(g.sx - lastTap.x, g.sy - lastTap.y) < 30) {
        clearTimeout(tapT);
        lastTap.t = 0;
        doubleTapZoom(g.sx, g.sy);
      } else {
        lastTap = { t: now, x: g.sx, y: g.sy };
        if (ontap) {
          clearTimeout(tapT);
          tapT = setTimeout(() => ontap?.(), 300);
        }
      }
    } else if (g.mode === 'hold') {
      grab = null;
      if (!cancelled) click(g.sx, g.sy, 'right');
    } else if (g.mode === 'drag') endDrag();
    else if (g.mode === 'hover') flushMove();
    g.mode = 'idle';
    if (zoom < 1.04 && zoom !== 1) reset();
  }

  // wheel: ctrl = zoom, otherwise scroll the PC in control mode (needs a non-passive listener)
  $effect(() => {
    const el = box;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey) {
        e.preventDefault();
        const p = local(e);
        zoomTo(zoom * Math.exp(-e.deltaY / 200), p.x, p.y);
        return;
      }
      if (!control) return;
      e.preventDefault();
      const k = e.deltaMode === 1 ? 1 / 3 : 1 / 100;
      addScroll(e.deltaX * k, e.deltaY * k);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  });

  // leaving control mode mid-drag releases the button
  $effect(() => {
    if (!control && (g.mode === 'drag' || g.mode === 'hold')) {
      if (g.mode === 'drag') endDrag();
      g.mode = 'idle';
      grab = null;
    }
  });

  $effect(() => () => {
    clearTimeout(lp);
    clearTimeout(tapT);
    clearTimeout(moveT);
    clearTimeout(scrollT);
  });
</script>

<div
  class="vbox {cls}"
  class:controlling={control}
  class:zoomed={zoom > 1.01}
  bind:this={box}
  onpointerdown={down}
  onpointermove={move}
  onpointerup={up}
  onpointercancel={up}
  oncontextmenu={(e) => e.preventDefault()}
  role="application"
  aria-label={label ?? (control ? 'PC screen — tap to click, hold to right-click, hold and move to drag, two fingers to scroll' : 'PC screen — pinch or double-tap to zoom')}
>
  <div class="frame" class:animating style="transform: translate3d({tx}px, {ty}px, 0) scale({zoom})">
    {#if src}
      <img {src} alt="" draggable="false" />
    {/if}
  </div>

  {#each ripples as r (r.id)}
    <span class="ripple" class:right={r.right} style="left:{r.x}px;top:{r.y}px" aria-hidden="true"></span>
  {/each}
  {#if grab}
    <span class="grab" class:dragging={grab.dragging} style="left:{grab.x}px;top:{grab.y}px" aria-hidden="true"></span>
  {/if}
  {#if scrolling}
    <span class="scrollhint" style="left:{scrolling.x}px;top:{scrolling.y}px" aria-hidden="true">
      <Icon name="chevron-up" size={14} stroke={2.6} /><Icon name="chevron-down" size={14} stroke={2.6} />
    </span>
  {/if}

  {@render children?.()}

  {#if pill && (zoom > 1.01 || (active && active.rect.w <= 0.9 && src))}
    <button
      class="zoom"
      onpointerdown={(e) => e.stopPropagation()}
      onclick={() => {
        haptic('select');
        if (zoom > 1.01) reset();
        else fitActive();
      }}
      aria-label={zoom > 1.01 ? `Zoomed ${zoom.toFixed(1)} times — show the whole screen` : `Zoom to ${active?.app ?? 'the active window'}`}
    >
      <span class="zoom-v num">
        {#if zoom > 1.01}{zoom.toFixed(1)}× · Fit{:else}<Icon name="maximize" size={12} stroke={2.4} />Window{/if}
      </span>
    </button>
  {/if}
</div>

<style>
  .vbox {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: #0b0c0e;
    touch-action: pan-y;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    cursor: zoom-in;
  }
  .vbox.zoomed,
  .vbox.controlling {
    touch-action: none;
  }
  .vbox.zoomed {
    cursor: grab;
  }
  .vbox.controlling {
    cursor: crosshair;
  }
  .frame {
    position: absolute;
    inset: 0;
    transform-origin: 0 0;
    will-change: transform;
  }
  .frame.animating {
    transition: transform 300ms var(--ease-out);
  }
  .frame img {
    width: 100%;
    height: 100%;
    object-fit: fill;
    display: block;
    pointer-events: none;
  }

  .ripple {
    position: absolute;
    width: 44px;
    height: 44px;
    margin: -22px 0 0 -22px;
    border-radius: 50%;
    border: 2px solid #fff;
    background: color-mix(in srgb, var(--accent) 35%, transparent);
    pointer-events: none;
    animation: ripple 620ms var(--ease-out) forwards;
  }
  .ripple.right {
    border-color: var(--warn);
  }
  @keyframes ripple {
    from {
      transform: scale(0.3);
      opacity: 1;
    }
    to {
      transform: scale(1.4);
      opacity: 0;
    }
  }
  .grab {
    position: absolute;
    width: 56px;
    height: 56px;
    margin: -28px 0 0 -28px;
    border-radius: 50%;
    border: 2px solid var(--warn);
    background: color-mix(in srgb, var(--warn) 22%, transparent);
    pointer-events: none;
    animation: grab-in 180ms var(--ease-out) both;
  }
  .grab.dragging {
    border-color: #fff;
    background: color-mix(in srgb, var(--accent) 40%, transparent);
    transform: scale(0.7);
    transition: transform 160ms var(--ease-out);
  }
  @keyframes grab-in {
    from {
      transform: scale(1.5);
      opacity: 0;
    }
  }
  .scrollhint {
    position: absolute;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    width: 34px;
    height: 52px;
    margin: -26px 0 0 -17px;
    border-radius: 17px;
    background: rgb(0 0 0 / 0.55);
    color: #fff;
    pointer-events: none;
  }

  .zoom {
    position: absolute;
    right: 0;
    bottom: 0;
    display: grid;
    place-items: center;
    min-width: 44px;
    height: 44px;
    padding: 0 6px 6px 0;
    border: 0;
    background: none;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .zoom-v {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 30px;
    padding: 0 11px;
    border-radius: var(--r-pill);
    background: rgb(0 0 0 / 0.58);
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
    color: #fff;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    transition: transform var(--dur-spring-press) var(--spring-press);
  }
  .zoom:active .zoom-v {
    transform: scale(0.92);
  }
  .zoom:focus-visible .zoom-v {
    outline: 2px solid #fff;
  }

  @media (prefers-reduced-motion: reduce) {
    .frame.animating,
    .ripple,
    .grab,
    .zoom-v {
      transition: none;
      animation: none;
    }
  }
</style>
