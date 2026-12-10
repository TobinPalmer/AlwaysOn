<!--
  The Input page's touch surface.

    Trackpad  relative pointer with acceleration; tap / two-finger tap / three-finger tap = left / right /
              middle click; hold-then-move drags; two fingers scroll; pinch = Ctrl + wheel (zoom in the PC
              app); three-finger swipes and a four-finger tap send Windows gestures (Task View, Show
              desktop, switch desktop, Quick Settings) with a HUD label + haptic.
    Backdrop  (trackpad, optional) the same live picture, dimmed behind the pad.
    Direct    the PC's screen streamed live inside the pad at the monitor's aspect ratio (letterboxed), with a
              local pinch-zoom / two-finger-pan viewport; touches map through the zoom transform to absolute
              0..1 coordinates on the monitor. Long-press = right-click. Falls back to 1 fps snapshots when
              the stream can't open.

  <Surface {link} {prefs} {monitor} compact={typing} />
-->
<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte.js';
  import type { Monitor, MouseButton, ScreenServerMsg } from '$lib/types/desktop';
  import { StreamClient } from '../../media/stream.svelte.js';
  import { usePageVisible } from '../../media/visible.svelte.js';
  import { GESTURES, monitorName, type InputLink, type InputPrefs } from '../inputLink.svelte.js';

  interface Props {
    link: InputLink | null;
    prefs: InputPrefs;
    monitor?: Monitor;
    /** keyboard open: shrink to a strip so typing and pointing fit together */
    compact?: boolean;
    /** a little shorter (Gemini mode: room for the command field, chips and their explainer) */
    short?: boolean;
    /** the agent can stream / capture the screen (direct mode picture) */
    canStream?: boolean;
    canShot?: boolean;
    /** id of the element describing the connection state (aria-describedby) */
    describedby?: string;
  }
  let { link, prefs, monitor, compact = false, short = false, canStream = true, canShot = true, describedby }: Props = $props();
  const screenName = $derived(monitorName(monitor?.name, 'the display'));

  const direct = $derived(prefs.mode === 'direct');
  /** trackpad mode can show the PC's screen as a dimmed backdrop (pref), hidden while typing */
  const backdrop = $derived(!direct && prefs.backdrop && !compact && (canStream || canShot));
  const showPicture = $derived(direct || backdrop);
  const linkState = $derived(link?.status ?? 'connecting');

  // ------------------------------------------------------------------ geometry
  let pad = $state<HTMLDivElement>();
  let W = $state(0);
  let H = $state(0);
  let info = $state<{ width: number; height: number } | null>(null);
  const aspect = $derived(monitor ? monitor.width / monitor.height : info ? info.width / info.height : 16 / 9);
  /** the letterboxed screen rect inside the pad, in pad pixels (before zoom) */
  const rect = $derived.by(() => {
    const sw = Math.min(W, H * aspect);
    const sh = sw / aspect;
    return { x: (W - sw) / 2, y: (H - sh) / 2, w: sw, h: sh };
  });

  // viewport: stage = translate(tx, ty) scale(z), origin top-left
  let z = $state(1);
  let tx = $state(0);
  let ty = $state(0);
  let easing = $state(false);
  const MAX_Z = 5;

  function clampView() {
    const r = rect;
    const fit = (t: number, view: number, start: number, len: number) => {
      const s = len * z;
      if (s <= view) return (view - s) / 2 - start * z;
      return Math.min(-start * z, Math.max(view - (start + len) * z, t));
    };
    tx = fit(tx, W, r.x, r.w);
    ty = fit(ty, H, r.y, r.h);
  }
  function zoomAt(nz: number, cx: number, cy: number) {
    nz = Math.min(MAX_Z, Math.max(1, nz));
    const sx = (cx - tx) / z;
    const sy = (cy - ty) / z;
    z = nz;
    tx = cx - sx * z;
    ty = cy - sy * z;
    clampView();
  }
  function resetView(animate = true) {
    easing = animate;
    z = 1;
    tx = ty = 0;
    if (animate) setTimeout(() => (easing = false), 320);
  }
  // pad resized (keyboard opened, rotation) or mode changed → fit again
  $effect(() => {
    void W;
    void H;
    void direct;
    void aspect;
    untrack(() => resetView(false));
  });

  /** pad-local point → 0..1 on the monitor, or null when it's in the letterbox */
  function toScreen(px: number, py: number, clamp = false): { x: number; y: number } | null {
    const r = rect;
    const x = ((px - tx) / z - r.x) / r.w;
    const y = ((py - ty) / z - r.y) / r.h;
    if (clamp) return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
    return x < 0 || x > 1 || y < 0 || y > 1 ? null : { x, y };
  }

  // ------------------------------------------------------------------ screen picture (direct mode)
  let capErr = $state<string | null>(null);
  const stream = new StreamClient<ScreenServerMsg>({
    path: '/stream/screen',
    kind: 'image',
    onjson: (m) => {
      if (m.type === 'info') {
        info = { width: m.width, height: m.height };
        capErr = null;
      } else if (m.type === 'status') capErr = m.error;
    },
  });
  const vis = usePageVisible();
  const cfg = $derived({ fps: 5, max_width: 1280, quality: 60, monitor: monitor?.index ?? 0 });
  const wantStream = $derived(showPicture && canStream && vis.value);
  $effect(() => {
    if (wantStream) untrack(() => !stream.wanted && stream.open(cfg));
    else stream.close();
  });
  $effect(() => {
    const c = cfg;
    untrack(() => {
      stream.setQuery(c);
      if (stream.ready) stream.send({ type: 'config', ...c });
    });
  });

  // 1 fps snapshot fallback when streaming isn't available (older agents) or keeps failing
  let shot = $state<string | null>(null);
  const wantShots = $derived(showPicture && vis.value && canShot && (!canStream || stream.status === 'error'));
  $effect(() => {
    if (!wantShots) return;
    const mon = cfg.monitor;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const r = await api.get<Response>('/screen/shot', { query: { monitor: mon, max_width: 1280, quality: 60 }, raw: true, retries: 0, timeoutMs: 4000 });
        if (r.ok && alive) {
          const u = URL.createObjectURL(await r.blob());
          if (shot) URL.revokeObjectURL(shot);
          shot = u;
        }
      } catch {
        /* next tick */
      }
      if (alive) timer = setTimeout(tick, 1000);
    };
    void tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  });
  const picture = $derived(stream.frame ?? shot);
  const pictureState = $derived<'live' | 'loading' | 'error' | 'none'>(
    !canStream && !canShot ? 'none' : picture ? 'live' : capErr || (stream.status === 'error' && !canShot) ? 'error' : 'loading',
  );

  onDestroy(() => {
    stream.dispose();
    if (shot) URL.revokeObjectURL(shot);
    releaseCtrl();
    clearTimeout(holdTimer);
    clearTimeout(hudTimer);
    for (const t of ripTimers) clearTimeout(t);
  });

  // ------------------------------------------------------------------ touch feedback
  // Finger dots follow each touch; when a tap becomes a click on the PC a ripple spreads from where it
  // landed (two rings for a right / middle click), and a lifted finger's dot fades instead of vanishing.
  // transform + opacity only; none of it under reduced motion (the dots alone still show the touch).
  type RipKind = 'tap' | 'right' | 'lift';
  let ripples = $state<{ id: number; x: number; y: number; kind: RipKind }[]>([]);
  let ripId = 0;
  const ripTimers = new Set<ReturnType<typeof setTimeout>>();
  function ripple(x: number, y: number, kind: RipKind) {
    if (settings.reducedMotion) return;
    const id = ++ripId;
    ripples = [...ripples.slice(-5), { id, x, y, kind }];
    const t = setTimeout(
      () => {
        ripTimers.delete(t);
        ripples = ripples.filter((r) => r.id !== id);
      },
      kind === 'lift' ? 260 : 720,
    );
    ripTimers.add(t);
  }

  // ------------------------------------------------------------------ HUD
  let hud = $state<{ label: string; icon: IconName; n: number } | null>(null);
  let hudTimer: ReturnType<typeof setTimeout> | undefined;
  function showHud(label: string, icon: IconName, ms = 900) {
    hud = { label, icon, n: (hud?.n ?? 0) + 1 };
    clearTimeout(hudTimer);
    hudTimer = setTimeout(() => (hud = null), ms);
  }

  function gesture(id: keyof typeof GESTURES) {
    const gs = GESTURES[id];
    link?.send({ type: 'key', key: gs.key, modifiers: gs.modifiers });
    showHud(gs.label, gs.icon);
    haptic('medium');
  }

  // ------------------------------------------------------------------ pointer gestures
  interface Pt {
    x: number;
    y: number;
    x0: number;
    y0: number;
    t: number;
  }
  interface G {
    t0: number;
    max: number;
    moved: boolean;
    /** trackpad: hold-to-drag engaged */
    drag: boolean;
    /** direct: left button is down (dragging on the PC) */
    down: boolean;
    /** direct: long-press right-click already fired */
    rc: boolean;
    /** direct: where the first finger landed on the monitor (null = letterbox) */
    at: { x: number; y: number } | null;
    kind: 'none' | 'scroll' | 'pinch' | 'pan';
    d0: number;
    dl: number;
    c0: { x: number; y: number };
    cl: { x: number; y: number };
    fired: boolean;
    zoomDir: number;
    /** where each finger lifted (the ripple for a multi-finger tap sits at their centre) */
    lifts: { x: number; y: number }[];
  }
  const pts = new Map<number, Pt>();
  let g: G | null = null;
  let dots = $state<{ id: number; x: number; y: number }[]>([]);
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  let dragging = $state(false);
  let touched = $state(false);
  let ctrlHeld = false;

  // The direct-mode gesture chip sits over the bottom of the live picture, so it's a one-time lesson:
  // it fades on the first touch (or after 6 s) and a seen flag keeps it away from then on.
  // `#/input?mode=direct&hint=1` brings it back (previews / screenshots).
  const HINT_KEY = 'ao.input.directHintSeen';
  const hintSeenAtMount = (() => {
    if (/[?&]hint=1\b/.test(location.hash)) return false;
    try {
      return localStorage.getItem(HINT_KEY) === '1';
    } catch {
      return false;
    }
  })();
  let hintFaded = $state(false);
  function markHintSeen() {
    if (hintSeenAtMount || hintFaded) return;
    hintFaded = true;
    try {
      localStorage.setItem(HINT_KEY, '1');
    } catch {
      /* private mode: it just shows again next time */
    }
  }
  $effect(() => {
    if (!direct || pictureState !== 'live' || hintSeenAtMount || hintFaded || touched) return;
    const t = setTimeout(markHintSeen, 6000);
    return () => clearTimeout(t);
  });

  const TAP_MS = 240;
  const SLOP = 7;

  function local(e: PointerEvent) {
    const r = pad!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function centroid() {
    let x = 0;
    let y = 0;
    for (const p of pts.values()) {
      x += p.x;
      y += p.y;
    }
    return { x: x / pts.size, y: y / pts.size };
  }
  function spread() {
    const [a, b] = [...pts.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }
  function releaseCtrl() {
    if (!ctrlHeld) return;
    ctrlHeld = false;
    link?.hold('ctrl', false);
  }
  function click(button: MouseButton, at?: { x: number; y: number } | null) {
    link?.send({ type: 'click', button, ...(at ?? {}) });
  }

  function pdown(e: PointerEvent) {
    if (!link || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault(); // no focus change: an open keyboard stays up while pointing
    pad!.setPointerCapture(e.pointerId);
    if (direct && pictureState === 'live' && !touched) markHintSeen();
    touched = true;
    const now = performance.now();
    const l = local(e);
    pts.set(e.pointerId, { x: l.x, y: l.y, x0: l.x, y0: l.y, t: now });
    dots = [...dots, { id: e.pointerId, ...l }];

    if (pts.size === 1) {
      g = { t0: now, max: 1, moved: false, drag: false, down: false, rc: false, at: null, kind: 'none', d0: 0, dl: 0, c0: l, cl: l, fired: false, zoomDir: 0, lifts: [] };
      if (direct) {
        g.at = toScreen(l.x, l.y);
        if (g.at) link.moveTo(g.at.x, g.at.y);
      }
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => {
        if (!g || g.moved || pts.size !== 1) return;
        if (!direct) {
          g.drag = true;
          dragging = true;
          link?.send({ type: 'down', button: 'left' });
          haptic('medium');
        } else if (g.at) {
          g.rc = true;
          click('right', g.at);
          const p = pts.values().next().value;
          if (p) ripple(p.x, p.y, 'right');
          showHud('Right-click', 'cursor', 700);
          haptic('medium');
        }
      }, direct ? 520 : 460);
      return;
    }
    if (!g) return;
    clearTimeout(holdTimer);
    g.max = Math.max(g.max, pts.size);
    // a direct-mode drag that grows a second finger becomes a pinch/pan — let go of the button first
    if (g.down) {
      link.send({ type: 'up', button: 'left', ...(g.at ?? {}) });
      g.down = false;
      dragging = false;
    }
    g.c0 = g.cl = centroid();
    g.d0 = g.dl = spread();
    g.kind = 'none';
  }

  function pmove(e: PointerEvent) {
    const p = pts.get(e.pointerId);
    if (!p || !g || !link) return;
    const now = performance.now();
    const l = local(e);
    const dx = l.x - p.x;
    const dy = l.y - p.y;
    const dt = Math.max(1, now - p.t);
    p.x = l.x;
    p.y = l.y;
    p.t = now;
    const d = dots.find((x) => x.id === e.pointerId);
    if (d) Object.assign(d, l);

    if (!g.moved && Math.hypot(p.x - p.x0, p.y - p.y0) > SLOP) {
      g.moved = true;
      clearTimeout(holdTimer);
    }
    if (!g.moved) return;

    // ---- three or more fingers: one system gesture per touch
    if (pts.size >= 3) {
      if (g.fired || !prefs.gestures) return;
      const c = centroid();
      const ddx = c.x - g.c0.x;
      const ddy = c.y - g.c0.y;
      if (Math.hypot(ddx, ddy) < 40) return;
      g.fired = true;
      gesture(Math.abs(ddx) > Math.abs(ddy) ? (ddx < 0 ? 'left' : 'right') : ddy < 0 ? 'up' : 'down');
      return;
    }

    // ---- two fingers: scroll, pinch, or (zoomed direct view) pan
    if (pts.size === 2) {
      const c = centroid();
      const s = spread();
      const cdx = c.x - g.cl.x;
      const cdy = c.y - g.cl.y;
      if (g.kind === 'none') {
        const travel = Math.hypot(c.x - g.c0.x, c.y - g.c0.y);
        const pinch = Math.abs(s - g.d0);
        if (pinch > 22 && pinch > travel * 1.2) {
          g.kind = 'pinch';
          if (!direct) {
            link.hold('ctrl', true);
            ctrlHeld = true;
          }
        } else if (travel > 10) g.kind = direct && z > 1.01 ? 'pan' : 'scroll';
        if (g.kind !== 'none') {
          g.cl = c;
          g.dl = s;
        }
        return;
      }
      if (g.kind === 'pinch' && g.dl > 0 && s > 0) {
        const ratio = s / g.dl;
        if (direct) {
          zoomAt(z * ratio, c.x, c.y);
          tx += cdx;
          ty += cdy;
          clampView();
        } else {
          // Ctrl + wheel: spreading = wheel up = zoom in; ~4 notches to double
          const notches = -Math.log(ratio) * 6;
          link.scroll(0, notches);
          const dir = Math.sign(ratio - 1);
          if (dir && dir !== g.zoomDir && Math.abs(Math.log(s / g.d0)) > 0.08) {
            g.zoomDir = dir;
            showHud(dir > 0 ? 'Zoom in' : 'Zoom out', dir > 0 ? 'plus' : 'minus', 700);
            haptic('tick');
          } else if (hud) showHud(hud.label, hud.icon, 700);
        }
      } else if (g.kind === 'pan') {
        tx += cdx;
        ty += cdy;
        clampView();
      } else if (g.kind === 'scroll') {
        // one wheel notch per ~28 px of centroid travel
        const k = (prefs.natural ? -1 : 1) / 28;
        link.scroll(cdx * k, cdy * k);
      }
      g.cl = c;
      g.dl = s;
      return;
    }

    if (g.max > 1 || g.rc) return; // a finger lifted mid-gesture — don't jerk the cursor

    if (direct) {
      if (!g.at) return; // started in the letterbox
      const n = toScreen(l.x, l.y, true)!;
      if (!g.down) {
        link.send({ type: 'down', button: 'left', ...g.at });
        g.down = true;
        dragging = true;
      }
      g.at = n;
      link.moveTo(n.x, n.y);
      return;
    }
    // trackpad: base speed + pointer acceleration
    const speed = Math.hypot(dx, dy) / dt; // px per ms
    const gain = (0.9 + prefs.speed * 2.4) * (1 + Math.min(speed, 2.5) * 0.85);
    link.move(dx * gain, dy * gain);
  }

  function pup(e: PointerEvent) {
    const lp = pts.get(e.pointerId);
    if (!lp || !pts.delete(e.pointerId)) return;
    dots = dots.filter((d) => d.id !== e.pointerId);
    g?.lifts.push({ x: lp.x, y: lp.y });
    if (g?.kind === 'pinch' && pts.size < 2) {
      releaseCtrl();
      if (direct && z < 1.04) resetView();
    }
    if (g && pts.size >= 2) {
      // re-anchor two-finger state on the remaining fingers
      g.c0 = g.cl = centroid();
      g.d0 = g.dl = spread();
    }
    if (pts.size || !g || !link) {
      if (lp && g?.moved) ripple(lp.x, lp.y, 'lift');
      return;
    }
    clearTimeout(holdTimer);
    const gg = g;
    g = null;
    dragging = false;
    const at = gg.lifts.reduce((a, p) => ({ x: a.x + p.x / gg.lifts.length, y: a.y + p.y / gg.lifts.length }), { x: 0, y: 0 });
    if (gg.drag || gg.down) {
      link.send({ type: 'up', button: 'left', ...(gg.down && gg.at ? gg.at : {}) });
      ripple(lp.x, lp.y, 'lift');
      haptic('light');
      return;
    }
    if (gg.rc || gg.fired) return;
    const quick = performance.now() - gg.t0 < (gg.max > 1 ? TAP_MS + 100 : TAP_MS);
    if (gg.moved || !quick || e.type === 'pointercancel') {
      if (gg.moved) ripple(lp.x, lp.y, 'lift');
      return;
    }
    if (gg.max >= 4) {
      if (prefs.gestures) gesture('tap4');
      return;
    }
    if (gg.max === 1) {
      if (direct ? !gg.at : !prefs.tapToClick) return;
      click('left', direct ? gg.at : undefined);
      ripple(at.x, at.y, 'tap');
      haptic('light');
      return;
    }
    click(gg.max === 2 ? 'right' : 'middle', direct ? gg.at : undefined);
    ripple(at.x, at.y, 'right');
    haptic('medium');
  }

  // keyboard access to the pad (role=application): arrows nudge, Enter/Space click, Shift+F10 right-click
  function onkeydown(e: KeyboardEvent) {
    if (!link) return;
    const step = e.shiftKey ? 40 : 10;
    const mv: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (mv[e.key]) {
      e.preventDefault();
      link.move(...mv[e.key]);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      click('left');
      ripple(W / 2, H / 2, 'tap');
    } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      click('right');
      ripple(W / 2, H / 2, 'right');
    }
  }

  // double-tap the pad-corner zoom chip to fit
  const zoomLabel = $derived(`${z.toFixed(1)}×`);

  // direct mode: size the pad to the monitor's shape so there's no dead letterbox above/below the picture
  // (capped by the normal pad height; ultra-wide monitors keep a usable minimum)
  const fitH = $derived(direct && !compact && W > 0 ? Math.round(Math.max(190, W / aspect)) : null);
</script>

<!-- role=application is the correct ARIA for a trackpad surface; Svelte's a11y map treats it as non-interactive -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
  class="pad"
  class:direct
  class:compact
  class:short
  class:dragging
  class:backdrop
  style:--fit-h={fitH ? `${fitH}px` : undefined}
  bind:this={pad}
  bind:clientWidth={W}
  bind:clientHeight={H}
  role="application"
  aria-roledescription="trackpad"
  aria-label={direct ? `Direct touch: ${monitor ? screenName : 'PC screen'}` : 'Trackpad'}
  aria-describedby={describedby}
  tabindex="0"
  onpointerdown={pdown}
  onpointermove={pmove}
  onpointerup={pup}
  onpointercancel={pup}
  {onkeydown}
  ontouchstart={(e) => e.stopPropagation()}
  oncontextmenu={(e) => e.preventDefault()}
>
  {#if backdrop && picture}
    <div class="bd" aria-hidden="true"><img src={picture} alt="" draggable="false" /></div>
  {/if}

  {#if direct}
    <div class="stage" class:easing style:transform="translate3d({tx}px, {ty}px, 0) scale({z})">
      <div class="screen" style:left="{rect.x}px" style:top="{rect.y}px" style:width="{rect.w}px" style:height="{rect.h}px">
        {#if picture}
          <img src={picture} alt="" draggable="false" />
        {/if}
      </div>
    </div>
    {#if pictureState !== 'live'}
      <div class="veil" aria-hidden={pictureState === 'loading'}>
        {#if pictureState === 'loading'}
          <Spinner size={22} />
          <span>Connecting to {screenName}…</span>
        {:else if pictureState === 'error'}
          <Icon name="screen" size={26} />
          <span>{capErr ?? 'The screen picture isn’t available.'}<br />Touches still land on the PC.</span>
        {:else}
          <Icon name="cursor" size={26} />
          <span>Screen preview isn’t supported by this agent.<br />Touches still land on the PC.</span>
        {/if}
      </div>
    {/if}
    {#if z > 1.01}
      <button
        type="button"
        class="zoom"
        aria-label="Zoom {zoomLabel}. Reset to fit"
        onpointerdown={(e) => e.stopPropagation()}
        onclick={() => {
          haptic('select');
          resetView();
        }}
      >
        <span class="metric">{zoomLabel}</span>
        <Icon name="close" size={11} />
      </button>
    {/if}
  {/if}

  {#if !direct || (pictureState === 'live' && !hintSeenAtMount)}
    <div class="hint" class:gone={touched || (direct && hintFaded)} class:chip={direct} aria-hidden="true">
      {#if direct}
        <Icon name="hand" size={14} />
        <span>Tap to click · hold to right-click · pinch to zoom</span>
      {:else if compact}
        <Icon name="hand" size={18} />
        <span>Trackpad</span>
      {:else}
        <Icon name="hand" size={28} />
        <p>Tap to click · two-finger tap to right-click<br />Two fingers to scroll · pinch to zoom<br />Three-finger swipe for Task View &amp; desktops</p>
      {/if}
    </div>
  {/if}

  {#if dragging}
    <span class="badge">Dragging</span>
  {:else if linkState !== 'live'}
    <!-- the shell is usable straight away; this says what the link is doing -->
    <span class="link-chip {linkState}" aria-hidden="true">
      {#if linkState === 'connecting'}
        <Spinner size={13} />
        <span>Connecting to your PC…</span>
      {:else}
        <Icon name="warning" size={13} />
        <span>Live link down · taps still sent</span>
      {/if}
    </span>
  {/if}

  <div class="hud-wrap" role="status" aria-live="polite">
    {#key hud?.n}
      {#if hud}
        <div class="hud">
          <Icon name={hud.icon} size={22} />
          <span>{hud.label}</span>
        </div>
      {/if}
    {/key}
  </div>

  {#each ripples as r (r.id)}
    <span class="rip {r.kind}" style:transform="translate3d({r.x}px, {r.y}px, 0)" aria-hidden="true">
      <i></i>
      {#if r.kind === 'right'}<i class="late"></i>{/if}
    </span>
  {/each}
  {#each dots as d (d.id)}
    <i class="dot" style:transform="translate3d({d.x}px, {d.y}px, 0)" aria-hidden="true"></i>
  {/each}
</div>

<style>
  .pad {
    position: relative;
    height: clamp(260px, 46dvh, 520px);
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow:
      var(--shadow-card),
      inset 0 0 0 0.5px var(--separator);
    overflow: hidden;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    display: grid;
    place-items: center;
    outline: none;
    transition: box-shadow var(--dur-ui) var(--ease-out);
  }
  .pad:focus-visible {
    box-shadow:
      var(--shadow-card),
      inset 0 0 0 2px var(--accent);
  }
  .pad.compact {
    height: 132px;
  }
  .pad.short:not(.compact) {
    height: clamp(220px, 40dvh, 460px);
  }
  .pad.direct:not(.compact) {
    height: min(clamp(260px, 46dvh, 520px), var(--fit-h, 100vh));
  }
  .pad.direct.short:not(.compact) {
    height: min(clamp(220px, 40dvh, 460px), var(--fit-h, 100vh));
  }
  /* trackpad over a dimmed live view of the PC */
  .bd {
    position: absolute;
    inset: 0;
  }
  .bd img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    opacity: 0.5;
    pointer-events: none;
  }
  .bd::after {
    content: '';
    position: absolute;
    inset: 0;
    background: color-mix(in oklab, var(--surface) 70%, transparent);
  }
  .pad.backdrop .hint {
    color: var(--label);
    text-shadow:
      0 0 2px var(--surface),
      0 1px 10px var(--surface),
      0 0 18px var(--surface);
  }
  .link-chip {
    position: absolute;
    top: var(--sp-3);
    left: 50%;
    translate: -50% 0;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 11px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    color: var(--label-2);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    pointer-events: none;
    animation: pop var(--dur-spring-snappy) var(--spring-snappy);
  }
  .pad.direct .link-chip {
    background: rgb(0 0 0 / 0.55);
    color: rgb(255 255 255 / 0.9);
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
  }
  .link-chip.offline {
    color: var(--warn);
  }
  .pad.compact .link-chip {
    top: var(--sp-2);
  }
  .pad.dragging {
    box-shadow:
      var(--shadow-card),
      inset 0 0 0 2px var(--accent);
  }
  /* the PC picture sits on the same near-black as the Screen page viewer */
  .pad.direct {
    background: #0b0c0e;
  }

  .stage {
    position: absolute;
    inset: 0;
    transform-origin: 0 0;
    will-change: transform;
  }
  .stage.easing {
    transition: transform var(--dur-ui) var(--ease-out);
  }
  .screen {
    position: absolute;
    overflow: hidden;
    background: #16181c;
  }
  .screen img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: fill;
    pointer-events: none;
  }
  .veil {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--sp-2);
    color: rgb(255 255 255 / 0.62);
    font-size: var(--fs-footnote);
    text-align: center;
    line-height: 1.45;
    pointer-events: none;
  }
  .zoom {
    position: absolute;
    top: var(--sp-2);
    right: var(--sp-2);
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 14px;
    border: 0;
    border-radius: var(--r-pill);
    background: rgb(0 0 0 / 0.55);
    color: #fff;
    font: inherit;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
    animation: pop var(--dur-spring-snappy) var(--spring-snappy);
  }

  .hint {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-2);
    color: var(--label-3);
    text-align: center;
    pointer-events: none;
    transition:
      opacity var(--dur-fade) var(--ease-out),
      transform var(--dur-fade) var(--ease-out);
  }
  .pad.compact .hint {
    flex-direction: row;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .hint p {
    margin: 0;
    font-size: var(--fs-footnote);
    line-height: 1.55;
  }
  .hint.chip {
    position: absolute;
    bottom: var(--sp-2);
    left: 50%;
    translate: -50% 0;
    flex-direction: row;
    gap: 6px;
    padding: 6px 12px;
    border-radius: var(--r-pill);
    background: rgb(0 0 0 / 0.55);
    color: rgb(255 255 255 / 0.9);
    font-size: var(--fs-caption1);
    font-weight: var(--w-medium);
    white-space: nowrap;
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
  }
  .hint.gone {
    opacity: 0;
    transform: scale(0.96);
  }

  .badge {
    position: absolute;
    top: var(--sp-3);
    left: 50%;
    translate: -50% 0;
    padding: 4px 10px;
    border-radius: var(--r-pill);
    background: var(--accent);
    color: var(--on-accent);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    animation: pop var(--dur-spring-snappy) var(--spring-snappy);
  }

  .hud-wrap {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    pointer-events: none;
  }
  .hud {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    min-width: 112px;
    padding: 14px 18px 12px;
    border-radius: var(--r-card);
    background: var(--material);
    color: var(--label);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    box-shadow: var(--shadow-card);
    -webkit-backdrop-filter: blur(20px) saturate(1.6);
    backdrop-filter: blur(20px) saturate(1.6);
    animation: hud 900ms var(--ease-out) both;
  }
  .pad.compact .hud {
    flex-direction: row;
    padding: 8px 14px;
  }
  @keyframes hud {
    0% {
      opacity: 0;
      transform: scale(0.86);
    }
    14% {
      opacity: 1;
      transform: scale(1);
    }
    78% {
      opacity: 1;
    }
    100% {
      opacity: 0;
      transform: scale(0.98);
    }
  }

  .dot {
    position: absolute;
    left: -22px;
    top: -22px;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    background: var(--accent-soft);
    box-shadow: inset 0 0 0 1.5px var(--accent);
    pointer-events: none;
    will-change: transform;
    animation: touch var(--dur-spring-snappy) var(--spring-snappy);
  }
  @keyframes touch {
    from {
      opacity: 0;
      scale: 0.5;
    }
  }
  /* tap → click ripple, right/middle click (two rings), lifted finger fading out */
  .rip {
    position: absolute;
    left: 0;
    top: 0;
    width: 0;
    height: 0;
    pointer-events: none;
  }
  .rip i {
    position: absolute;
    left: -22px;
    top: -22px;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    opacity: 0;
    will-change: transform, opacity;
  }
  .rip.tap i {
    background: color-mix(in srgb, var(--accent) 28%, transparent);
    box-shadow: inset 0 0 0 2px var(--accent);
    animation: rip 620ms var(--ease-out) both;
  }
  .rip.right i {
    box-shadow: inset 0 0 0 2px var(--accent);
    animation: rip 620ms var(--ease-out) both;
  }
  .rip.right i.late {
    animation-delay: 110ms;
  }
  .rip.lift i {
    background: var(--accent-soft);
    box-shadow: inset 0 0 0 1.5px var(--accent);
    animation: lift 240ms var(--ease-out) both;
  }
  @keyframes rip {
    0% {
      opacity: 0.95;
      transform: scale(0.55);
    }
    100% {
      opacity: 0;
      transform: scale(2.3);
    }
  }
  @keyframes lift {
    0% {
      opacity: 1;
      transform: scale(1);
    }
    100% {
      opacity: 0;
      transform: scale(1.3);
    }
  }
  .pad.direct .rip.tap i {
    background: rgb(255 255 255 / 0.22);
    box-shadow:
      inset 0 0 0 2px #fff,
      0 0 0 1px rgb(0 0 0 / 0.25);
  }
  .pad.direct .rip.right i {
    box-shadow:
      inset 0 0 0 2px #fff,
      0 0 0 1px rgb(0 0 0 / 0.25);
  }
  @keyframes pop {
    from {
      opacity: 0;
      scale: 0.8;
    }
  }

  :global([data-motion='reduce']) .hint,
  :global([data-motion='reduce']) .dot,
  :global([data-motion='reduce']) .badge,
  :global([data-motion='reduce']) .link-chip,
  :global([data-motion='reduce']) .zoom,
  :global([data-motion='reduce']) .stage {
    transition: none;
    animation: none;
  }
  :global([data-motion='reduce']) .rip {
    display: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .hint,
    .dot,
    .badge,
    .link-chip,
    .zoom,
    .stage {
      transition: none;
      animation: none;
    }
    .rip {
      display: none;
    }
  }
  :global([data-motion='reduce']) .hud {
    animation: hud-fade 900ms linear both;
  }
  @keyframes hud-fade {
    0%,
    100% {
      opacity: 0;
    }
    10%,
    80% {
      opacity: 1;
    }
  }
</style>
