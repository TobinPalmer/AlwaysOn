<!--
  Pinch-to-zoom + pan surface for the live camera image. Double-tap zooms to 2.5× at the tap point
  (or back to fit); one finger pans while zoomed; ⌘/Ctrl + wheel zooms on desktop. A single tap
  calls `ontap` (immersive mode uses it to show/hide the controls).
    <ZoomView src={frame} alt="Live view" bind:scale filter={night ? NIGHT : ''} ontap={toggle} />
-->
<script lang="ts">
  import { haptic } from '$lib/core/haptics';

  interface Props {
    src: string | null;
    alt: string;
    /** current zoom (1 = fit); bindable for a "2.0×" chip */
    scale?: number;
    /** CSS filter for the image (night enhancement) */
    filter?: string;
    dim?: boolean;
    /** contain (immersive, letterboxed) or cover (inline card) */
    fit?: 'cover' | 'contain';
    /** always capture gestures (immersive); inline views let vertical swipes scroll the page at 1× */
    capture?: boolean;
    ontap?: () => void;
  }

  let { src, alt, scale = $bindable(1), filter = '', dim = false, fit = 'cover', capture = false, ontap }: Props = $props();

  const MAX = 5;
  let el = $state<HTMLDivElement>();
  let x = $state(0);
  let y = $state(0);
  let anim = $state(false);

  const pts = new Map<number, { x: number; y: number }>();
  let pinch: { d: number; s: number; mx: number; my: number; x: number; y: number } | null = null;
  let pan: { px: number; py: number; x: number; y: number } | null = null;
  let down: { x: number; y: number; t: number } | null = null;
  let moved = false;
  let lastTap: { x: number; y: number; t: number } | null = null;
  let tapTimer: ReturnType<typeof setTimeout> | undefined;
  let animTimer: ReturnType<typeof setTimeout> | undefined;

  function bounds(s: number) {
    const r = el?.getBoundingClientRect();
    return { bx: r ? ((s - 1) * r.width) / 2 : 0, by: r ? ((s - 1) * r.height) / 2 : 0 };
  }
  function clampT(nx: number, ny: number, s: number) {
    const { bx, by } = bounds(s);
    return { x: Math.max(-bx, Math.min(bx, nx)), y: Math.max(-by, Math.min(by, ny)) };
  }
  /** point relative to the element centre */
  function rel(cx: number, cy: number) {
    const r = el!.getBoundingClientRect();
    return { x: cx - r.left - r.width / 2, y: cy - r.top - r.height / 2 };
  }
  function animate() {
    anim = true;
    clearTimeout(animTimer);
    animTimer = setTimeout(() => (anim = false), 340);
  }
  /** zoom to `s` keeping the content under point p (centre-relative) fixed */
  function zoomAt(s: number, p: { x: number; y: number }, from = { s: scale, x, y }) {
    const ns = Math.max(1, Math.min(MAX, s));
    const t = clampT(p.x - ((p.x - from.x) / from.s) * ns, p.y - ((p.y - from.y) / from.s) * ns, ns);
    scale = ns;
    x = t.x;
    y = t.y;
  }

  export function reset() {
    if (scale === 1 && x === 0 && y === 0) return;
    animate();
    scale = 1;
    x = 0;
    y = 0;
  }

  function onDown(e: PointerEvent) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    el?.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      const m = rel((a.x + b.x) / 2, (a.y + b.y) / 2);
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, s: scale, mx: m.x, my: m.y, x, y };
      pan = null;
      moved = true;
      clearTimeout(tapTimer);
    } else if (pts.size === 1) {
      pan = { px: e.clientX, py: e.clientY, x, y };
      down = { x: e.clientX, y: e.clientY, t: performance.now() };
      moved = false;
    }
  }
  function onMove(e: PointerEvent) {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const m = rel((a.x + b.x) / 2, (a.y + b.y) / 2);
      // anchor the pinch start point, follow the midpoint as it moves
      const ns = Math.max(1, Math.min(MAX, (pinch.s * d) / pinch.d));
      const cx = pinch.mx - ((pinch.mx - pinch.x) / pinch.s) * ns + (m.x - pinch.mx);
      const cy = pinch.my - ((pinch.my - pinch.y) / pinch.s) * ns + (m.y - pinch.my);
      const t = clampT(cx, cy, ns);
      scale = ns;
      x = t.x;
      y = t.y;
      return;
    }
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) moved = true;
    if (pan && scale > 1) {
      const t = clampT(pan.x + e.clientX - pan.px, pan.y + e.clientY - pan.py, scale);
      x = t.x;
      y = t.y;
    }
  }
  function onUp(e: PointerEvent) {
    if (!pts.delete(e.pointerId)) return;
    if (pinch && pts.size < 2) {
      pinch = null;
      if (scale < 1.08) reset();
      const rest = [...pts.values()][0];
      pan = rest ? { px: rest.x, py: rest.y, x, y } : null;
      return;
    }
    if (pts.size) return;
    pan = null;
    if (e.type === 'pointercancel' || moved || !down || performance.now() - down.t > 300) return;
    const now = performance.now();
    const p = { x: e.clientX, y: e.clientY, t: now };
    if (lastTap && now - lastTap.t < 300 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 40) {
      clearTimeout(tapTimer);
      lastTap = null;
      haptic('light');
      animate();
      if (scale > 1) reset();
      else zoomAt(2.5, rel(p.x, p.y));
      return;
    }
    lastTap = p;
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => ontap?.(), 280);
  }
  function onWheel(e: WheelEvent) {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    zoomAt(scale * Math.exp(-e.deltaY / 200), rel(e.clientX, e.clientY));
  }

  $effect(() => {
    const node = el;
    if (!node) return;
    // iOS Safari: stop the page-zoom gesture from fighting ours
    const stop = (ev: Event) => ev.preventDefault();
    node.addEventListener('gesturestart', stop);
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      node.removeEventListener('gesturestart', stop);
      node.removeEventListener('wheel', onWheel);
      clearTimeout(tapTimer);
      clearTimeout(animTimer);
    };
  });
</script>

<div
  bind:this={el}
  class="zoom"
  style="touch-action:{capture || scale > 1 ? 'none' : 'pan-y'}"
  role="img"
  aria-label={alt}
  onpointerdown={onDown}
  onpointermove={onMove}
  onpointerup={onUp}
  onpointercancel={onUp}
>
  {#if src}
    <img
      {src}
      alt=""
      draggable="false"
      class:dim
      class:anim
      style="object-fit:{fit};transform:translate3d({x}px,{y}px,0) scale({scale});{filter ? `filter:${filter};` : ''}"
    />
  {/if}
</div>

<style>
  .zoom {
    position: absolute;
    inset: 0;
    overflow: hidden;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
  }
  img {
    width: 100%;
    height: 100%;
    display: block;
    transform-origin: 50% 50%;
    pointer-events: none;
    transition:
      opacity 300ms var(--ease-out),
      filter 300ms var(--ease-out);
    will-change: transform;
  }
  img.anim {
    transition:
      transform 320ms var(--ease-out),
      opacity 300ms var(--ease-out),
      filter 300ms var(--ease-out);
  }
  img.dim {
    opacity: 0.35;
  }
  :global([data-motion='reduce']) img.anim {
    transition: none;
  }
</style>
