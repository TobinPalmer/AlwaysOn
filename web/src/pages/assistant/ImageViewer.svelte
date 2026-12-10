<!--
  Full-screen photo viewer (Photos-style). Pinch to zoom (around your fingers), double-tap to zoom in
  on that spot / back out, drag to pan when zoomed, swipe down (or up) to dismiss, tap to hide the
  chrome. Save (iPhone: share sheet → Save Image to Photos; elsewhere: download) and Share. Keyboard:
  Esc closes, +/- zoom, 0 resets. Ctrl/⌘ + wheel or trackpad pinch zooms on desktop.

    <ImageViewer bind:open={viewerOpen} src={viewerSrc} name="Screenshot" />
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic, isIOS } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { portal, spring, rubber, VelocityTracker } from '$lib/core/motion';
  import { settings } from '$lib/core/settings.svelte.js';
  import { tick } from 'svelte';

  interface Props {
    open?: boolean;
    src: string;
    name?: string;
  }
  let { open = $bindable(false), src, name }: Props = $props();

  const MAX = 5;
  const DOUBLE = 2.5;

  let root = $state<HTMLDivElement | null>(null);
  let img = $state<HTMLImageElement | null>(null);
  let closeBtn = $state<HTMLButtonElement | null>(null);
  // transform
  let s = $state(1);
  let tx = $state(0);
  let ty = $state(0);
  /** 0..1 swipe-to-dismiss progress (fades the backdrop) */
  let drag = $state(0);
  let chrome = $state(true);
  let leaving = $state(false);
  let busy = $state<'save' | 'share' | null>(null);
  let returnFocus: HTMLElement | null = null;

  const title = $derived(name || 'Photo');

  $effect(() => {
    if (!open) return;
    returnFocus = document.activeElement as HTMLElement | null;
    s = 1;
    tx = ty = drag = 0;
    chrome = true;
    leaving = false;
    void tick().then(() => closeBtn?.focus({ preventScroll: true }));
    return () => {
      cancelAnim?.();
      returnFocus?.focus?.({ preventScroll: true });
    };
  });

  // ------------------------------------------------------------------ geometry

  function viewport() {
    const r = root?.getBoundingClientRect();
    return { w: r?.width ?? innerWidth, h: r?.height ?? innerHeight, cx: (r?.left ?? 0) + (r?.width ?? innerWidth) / 2, cy: (r?.top ?? 0) + (r?.height ?? innerHeight) / 2 };
  }
  /** rendered image size at scale 1 */
  function base() {
    const v = viewport();
    const nw = img?.naturalWidth || v.w;
    const nh = img?.naturalHeight || v.h;
    const fit = Math.min(v.w / nw, v.h / nh);
    return { w: nw * fit, h: nh * fit, v };
  }
  function bounds(scale: number) {
    const b = base();
    return { x: Math.max(0, (b.w * scale - b.v.w) / 2), y: Math.max(0, (b.h * scale - b.v.h) / 2) };
  }
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const soft = (v: number, lim: number, dim: number) => (v > lim ? lim + rubber(v - lim, dim) : v < -lim ? -lim + rubber(v + lim, dim) : v);

  // ------------------------------------------------------------------ animation

  let cancelAnim: (() => void) | null = null;
  function animateTo(to: { s: number; tx: number; ty: number; drag?: number }, done?: () => void) {
    cancelAnim?.();
    const from = { s, tx, ty, drag };
    const toDrag = to.drag ?? 0;
    const sp = spring({
      from: 0,
      to: 1,
      stiffness: 260,
      damping: 30,
      restDelta: 0.001,
      restSpeed: 0.01,
      onUpdate: (k) => {
        s = from.s + (to.s - from.s) * k;
        tx = from.tx + (to.tx - from.tx) * k;
        ty = from.ty + (to.ty - from.ty) * k;
        drag = from.drag + (toDrag - from.drag) * k;
      },
      onDone: () => {
        cancelAnim = null;
        done?.();
      },
    });
    cancelAnim = () => {
      sp.cancel();
    };
  }

  function settle() {
    const ns = clamp(s, 1, MAX);
    // keep the focal point while snapping the scale back into range
    const k = ns / s;
    const b = bounds(ns);
    const nx = clamp(tx * k, -b.x, b.x);
    const ny = clamp(ty * k, -b.y, b.y);
    if (ns !== s || nx !== tx || ny !== ty || drag) animateTo({ s: ns, tx: nx, ty: ny });
  }

  function zoomAt(px: number, py: number, ns: number) {
    const v = viewport();
    const qx = (px - v.cx - tx) / s;
    const qy = (py - v.cy - ty) / s;
    const b = bounds(ns);
    animateTo({ s: ns, tx: clamp(px - v.cx - ns * qx, -b.x, b.x), ty: clamp(py - v.cy - ns * qy, -b.y, b.y) });
  }

  // ------------------------------------------------------------------ gestures

  const pts = new Map<number, { x: number; y: number }>();
  const vt = new VelocityTracker();
  let mode: 'none' | 'pan' | 'dismiss' | 'pinch' = 'none';
  let start = { x: 0, y: 0, s: 1, tx: 0, ty: 0, dist: 1, mx: 0, my: 0 };
  let moved = false;
  let lastTap = { t: 0, x: 0, y: 0 };
  let tapTimer: ReturnType<typeof setTimeout> | undefined;

  function begin() {
    const p = [...pts.values()];
    cancelAnim?.();
    if (p.length >= 2) {
      const [a, b] = p;
      mode = 'pinch';
      start = { ...start, s, tx, ty, dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
    } else if (p.length === 1) {
      mode = 'none'; // decided on first move (pan when zoomed, dismiss otherwise)
      start = { ...start, x: p[0].x, y: p[0].y, s, tx, ty };
    }
  }

  function onDown(e: PointerEvent) {
    if (leaving || (e.target as HTMLElement).closest('button')) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) {
      moved = false;
      vt.reset();
    }
    vt.add(e.clientX, e.clientY);
    begin();
  }

  function onMove(e: PointerEvent) {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    vt.add(e.clientX, e.clientY);
    const p = [...pts.values()];
    const v = viewport();
    if (mode === 'pinch' && p.length >= 2) {
      moved = true;
      const [a, b] = p;
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      let ns = start.s * (dist / start.dist);
      if (ns > MAX) ns = MAX + rubber(ns - MAX, MAX, 0.3);
      if (ns < 1) ns = 1 - rubber(1 - ns, 1, 0.5) * 0.6;
      const qx = (start.mx - v.cx - start.tx) / start.s;
      const qy = (start.my - v.cy - start.ty) / start.s;
      s = ns;
      tx = mx - v.cx - ns * qx;
      ty = my - v.cy - ns * qy;
      return;
    }
    if (p.length !== 1) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (mode === 'none') {
      if (Math.hypot(dx, dy) < 8) return;
      moved = true;
      mode = s > 1.02 ? 'pan' : 'dismiss';
      if (mode === 'dismiss') chrome = false;
    }
    if (mode === 'pan') {
      const b = bounds(s);
      tx = soft(start.tx + dx, b.x, v.w);
      ty = soft(start.ty + dy, b.y, v.h);
    } else if (mode === 'dismiss') {
      tx = dx * 0.5;
      ty = dy;
      drag = Math.min(1, Math.abs(dy) / (v.h * 0.45));
      s = 1 - drag * 0.18;
    }
  }

  function onUp(e: PointerEvent) {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (pts.size) {
      // pinch → one finger left: continue as a pan from here
      begin();
      return;
    }
    const was = mode;
    mode = 'none';
    if (!moved && e.type === 'pointerup') return tap(e.clientX, e.clientY);
    if (was === 'dismiss') {
      const vy = vt.velocity.y;
      const v = viewport();
      if (Math.abs(ty) > 110 || Math.abs(vy) > 700) {
        const dir = Math.sign(ty || vy) || 1;
        haptic('light');
        animateTo({ s: 0.8, tx, ty: dir * v.h, drag: 1 }, finish);
        leaving = true;
      } else {
        chrome = true;
        animateTo({ s: 1, tx: 0, ty: 0, drag: 0 });
      }
      return;
    }
    settle();
  }

  function tap(x: number, y: number) {
    const now = performance.now();
    if (now - lastTap.t < 300 && Math.hypot(x - lastTap.x, y - lastTap.y) < 30) {
      clearTimeout(tapTimer);
      lastTap.t = 0;
      haptic('tick');
      if (s > 1.05) animateTo({ s: 1, tx: 0, ty: 0 });
      else zoomAt(x, y, DOUBLE);
      return;
    }
    lastTap = { t: now, x, y };
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => (chrome = !chrome), 280);
  }

  function onWheel(e: WheelEvent) {
    if (!(e.ctrlKey || e.metaKey) && s <= 1.01 && Math.abs(e.deltaY) < 40) return;
    e.preventDefault();
    cancelAnim?.();
    const v = viewport();
    const ns = clamp(s * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), 1, MAX);
    const qx = (e.clientX - v.cx - tx) / s;
    const qy = (e.clientY - v.cy - ty) / s;
    const b = bounds(ns);
    s = ns;
    tx = clamp(e.clientX - v.cx - ns * qx, -b.x, b.x);
    ty = clamp(e.clientY - v.cy - ns * qy, -b.y, b.y);
  }

  // ------------------------------------------------------------------ open / close

  function close() {
    if (leaving) return;
    leaving = true;
    haptic('tick');
    animateTo({ s: settings.reducedMotion ? 1 : 0.92, tx: 0, ty: 0, drag: 1 }, finish);
  }
  function finish() {
    open = false;
    leaving = false;
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === '+' || e.key === '=') {
      const v = viewport();
      zoomAt(v.cx, v.cy, clamp(s * 1.6, 1, MAX));
    } else if (e.key === '-') {
      const v = viewport();
      zoomAt(v.cx, v.cy, clamp(s / 1.6, 1, MAX));
    } else if (e.key === '0') animateTo({ s: 1, tx: 0, ty: 0 });
    else if (e.key === 'Tab' && root) {
      // keep focus inside the viewer
      const f = [...root.querySelectorAll<HTMLElement>('button:not([disabled])')];
      if (!f.length) return;
      const i = f.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (i <= 0 ? f.length - 1 : i - 1) : i === f.length - 1 ? 0 : i + 1;
      e.preventDefault();
      f[next].focus();
    }
  }

  // ------------------------------------------------------------------ save / share

  async function toFile(): Promise<File> {
    const blob = await (await fetch(src)).blob();
    const type = blob.type || 'image/jpeg';
    const ext = type.split('/')[1]?.replace('jpeg', 'jpg').replace('svg+xml', 'svg') || 'jpg';
    const stem = (name || `AlwaysOn ${new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '.')}`).replace(/[\\/:*?"<>|]+/g, ' ').trim();
    return new File([blob], /\.\w{2,4}$/.test(stem) ? stem : `${stem}.${ext}`, { type });
  }

  async function save() {
    if (busy) return;
    busy = 'save';
    try {
      const file = await toFile();
      // iPhone: the share sheet has "Save Image" (to Photos); downloads would land in Files instead
      if (isIOS && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file] });
        return;
      }
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      haptic('success');
      toast.success('Saved to Downloads', { duration: 1800 });
    } catch (e) {
      if ((e as DOMException)?.name !== 'AbortError') toast.error('Couldn’t save the image');
    } finally {
      busy = null;
    }
  }

  async function share() {
    if (busy) return;
    busy = 'share';
    try {
      const file = await toFile();
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title });
      else if (navigator.share && /^https?:/.test(src)) await navigator.share({ url: src, title });
      else toast.show('Sharing isn’t available in this browser. Use Save instead.', { icon: 'info' });
    } catch (e) {
      if ((e as DOMException)?.name !== 'AbortError') toast.error('Couldn’t share the image');
    } finally {
      busy = null;
    }
  }
</script>

{#if open}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class="iv"
    class:hidechrome={!chrome}
    bind:this={root}
    use:portal
    role="dialog"
    aria-modal="true"
    aria-label={title}
    tabindex="-1"
    onkeydown={onKey}
  >
    <div class="bg" style="opacity:{1 - drag * 0.9}"></div>

    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="stage"
      onpointerdown={onDown}
      onpointermove={onMove}
      onpointerup={onUp}
      onpointercancel={onUp}
      onwheel={onWheel}
      ondblclick={(e) => e.preventDefault()}
    >
      <img
        bind:this={img}
        class="photo"
        {src}
        alt={title}
        draggable="false"
        style="transform:translate3d({tx}px,{ty}px,0) scale({s})"
      />
    </div>

    <header class="bar top">
      <button class="round" bind:this={closeBtn} onclick={close} aria-label="Close"><Icon name="close" size={19} stroke={2.4} /></button>
      <span class="name">{title}</span>
      <span class="zoom num" aria-live="polite">{s > 1.05 ? `${s.toFixed(1)}×` : ''}</span>
    </header>

    <footer class="bar bottom">
      <button class="act" onclick={save} disabled={busy !== null} aria-label={isIOS ? 'Save to Photos' : 'Save image'}>
        <Icon name="download" size={21} stroke={2.1} /><span>Save</span>
      </button>
      <button class="act" onclick={share} disabled={busy !== null} aria-label="Share image">
        <Icon name="share" size={21} stroke={2.1} /><span>Share</span>
      </button>
    </footer>
  </div>
{/if}

<style>
  .iv {
    position: fixed;
    inset: 0;
    z-index: 1000;
    overscroll-behavior: contain;
    outline: none;
    color: #fff;
    animation: ao-fade-in var(--dur-ui) var(--ease-out) both;
  }
  .bg {
    position: absolute;
    inset: 0;
    background: #000;
  }
  .stage {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    overflow: hidden;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
  }
  .photo {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    transform-origin: 50% 50%;
    will-change: transform;
    animation: pop-in var(--dur-spring-smooth) var(--spring-smooth) both;
    pointer-events: none;
  }
  @keyframes pop-in {
    from {
      opacity: 0;
      scale: 0.92;
    }
  }
  .bar {
    position: absolute;
    left: 0;
    right: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    padding-inline: max(12px, env(safe-area-inset-left)) max(12px, env(safe-area-inset-right));
    transition:
      opacity var(--dur-ui) var(--ease-out),
      transform var(--dur-ui) var(--ease-out);
  }
  .top {
    top: 0;
    padding-top: max(10px, env(safe-area-inset-top));
    padding-bottom: 18px;
    background: linear-gradient(to bottom, rgb(0 0 0 / 0.55), transparent);
  }
  .bottom {
    bottom: 0;
    justify-content: space-between;
    padding-top: 18px;
    padding-bottom: max(10px, env(safe-area-inset-bottom));
    background: linear-gradient(to top, rgb(0 0 0 / 0.55), transparent);
  }
  .hidechrome .top {
    opacity: 0;
    transform: translateY(-12px);
    pointer-events: none;
  }
  .hidechrome .bottom {
    opacity: 0;
    transform: translateY(12px);
    pointer-events: none;
  }
  .round {
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    background: rgb(255 255 255 / 0.16);
    color: #fff;
    -webkit-backdrop-filter: blur(16px);
    backdrop-filter: blur(16px);
  }
  .name {
    flex: 1;
    min-width: 0;
    text-align: center;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .zoom {
    flex: none;
    width: 44px;
    text-align: right;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    opacity: 0.85;
  }
  .act {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 44px;
    padding: 0 18px 0 14px;
    border-radius: var(--r-pill);
    background: rgb(255 255 255 / 0.16);
    color: #fff;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    -webkit-backdrop-filter: blur(16px);
    backdrop-filter: blur(16px);
    transition: transform var(--dur-press) var(--ease-out);
  }
  .round:active,
  .act:active {
    transform: scale(0.94);
  }
  .act:disabled {
    opacity: 0.5;
  }
  .round:focus-visible,
  .act:focus-visible {
    outline: 2px solid #fff;
    outline-offset: 2px;
  }
  :global([data-motion='reduce']) .iv .photo {
    animation: ao-fade-in var(--dur-ui) linear both;
  }
  :global([data-motion='reduce']) .bar {
    transition: opacity var(--dur-ui) linear;
  }
  :global([data-motion='reduce']) .hidechrome .bar {
    transform: none;
  }
</style>
