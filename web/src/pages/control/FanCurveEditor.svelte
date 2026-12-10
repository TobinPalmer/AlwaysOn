<!--
  Draggable 8-point fan-curve editor (SVG). Points snap to 1 °C / 1 % with magnetic 5-step detents
  (a selection haptic each time a point lands on or crosses a 5 ° / 5 % grid line), stay strictly increasing in temperature, and push their neighbours so the
  speed never drops as it gets hotter. Enforces the agent's safety rules live (≥ hot_min_pct from
  hot_temp, last point ≥ min_last_pct). Shows the BIOS default as a dashed line, a ghost of the
  saved curve while editing, and a live temperature marker riding the curve.

  Gestures: drag a point; two-finger drag (or Shift-drag on the chart with a mouse) moves the whole
  curve up/down. Keyboard: arrows move the focused point (Shift = ×5), PageUp/PageDown shift the
  whole curve by 5 %. The drag tooltip shows the RPM each % maps to (BIOS table via `rpm`).

  AI overlay: `proposal` draws a second curve that morphs from the current one into the proposed
  shape (spring, skipped under reduced motion); `notes` pin numbered markers to points of it.

    <FanCurveEditor bind:points base={def} ghost={saved} rpm={table} live={cpuTemp} label="CPU fan curve" oncommit={save} />
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte.js';
  import type { CurveLimits, CurvePoint } from '$lib/types/system';
  import { curveAt, lerpCurve, rpmAt, shiftCurve, same, type RpmTable } from './curve';

  interface Note {
    temp: number;
    pct: number;
    text: string;
  }
  interface Props {
    points: CurvePoint[];
    /** BIOS default for comparison (dashed) */
    base?: CurvePoint[] | null;
    /** the saved curve, shown as a faint ghost while editing */
    ghost?: CurvePoint[] | null;
    /** AI-proposed curve, drawn as a morphing overlay */
    proposal?: CurvePoint[] | null;
    /** numbered callouts pinned to the proposal (1-2) */
    notes?: Note[];
    /** duty % → RPM table; the drag tooltip shows RPM when set */
    rpm?: RpmTable | null;
    limits?: CurveLimits;
    /** live temperature °C → marker */
    live?: number | null;
    /** sensor name shown in the live chip ("CPU 57° · 40%") so it reads like the matching tile */
    liveLabel?: string;
    /** comparison view: draw `points` as the dashed "now" line (secondary label colour) under the
        proposal, even before a proposal arrives */
    compare?: boolean;
    tint?: 'accent' | 'cool' | 'warn' | 'bad';
    disabled?: boolean;
    /** show draggable handles (false = read-only preview) */
    handles?: boolean;
    label: string;
    oninput?: (p: CurvePoint[]) => void;
    oncommit?: (p: CurvePoint[]) => void;
  }
  let {
    points = $bindable(),
    base = null,
    ghost = null,
    proposal = null,
    notes = [],
    rpm = null,
    limits = { points: 8, min_temp: 20, max_temp: 100, min_last_pct: 50, hot_temp: 80, hot_min_pct: 40 },
    live = null,
    liveLabel = '',
    compare = false,
    tint = 'accent',
    disabled = false,
    handles = true,
    label,
    oninput,
    oncommit,
  }: Props = $props();

  const T0 = 20;
  const T1 = 100;
  const PAD = { l: 42, r: 14, t: 30, b: 26 };
  const uid = Math.random().toString(36).slice(2, 8);

  let W = $state(320);
  const H = $derived(Math.round(Math.min(280, Math.max(210, W * 0.62))));
  const iw = $derived(Math.max(10, W - PAD.l - PAD.r));
  const ih = $derived(H - PAD.t - PAD.b);
  const x = (t: number) => PAD.l + ((t - T0) / (T1 - T0)) * iw;
  const y = (p: number) => PAD.t + (1 - p / 100) * ih;
  const tx = (px: number) => T0 + ((px - PAD.l) / iw) * (T1 - T0);
  const py = (px: number) => (1 - (px - PAD.t) / ih) * 100;

  function pathOf(pts: CurvePoint[] | null | undefined): string {
    if (!pts?.length) return '';
    const s = [`M${x(T0)},${y(pts[0].pct)}`];
    for (const p of pts) s.push(`L${x(p.temp)},${y(p.pct)}`);
    s.push(`L${x(T1)},${y(pts[pts.length - 1].pct)}`);
    return s.join(' ');
  }
  const areaOf = (l: string) => (l ? `${l} L${x(T1)},${y(0)} L${x(T0)},${y(0)} Z` : '');
  const line = $derived(pathOf(points));
  const area = $derived(areaOf(line));
  const baseLine = $derived(base && !same(base, points) ? pathOf(base) : '');
  const ghostLine = $derived(ghost && !same(ghost, points) ? pathOf(ghost) : '');

  const liveT = $derived(live == null ? null : Math.max(T0, Math.min(T1, live)));
  const livePct = $derived(liveT == null ? 0 : curveAt(points, liveT));

  // ------------------------------------------------------------------ offscreen → pause loops
  let root = $state<HTMLDivElement>();
  let inView = $state(true);
  $effect(() => {
    if (!root) return;
    const io = new IntersectionObserver(([e]) => (inView = e.isIntersecting));
    io.observe(root);
    return () => io.disconnect();
  });

  // ------------------------------------------------------------------ AI proposal morph
  let morph = $state<CurvePoint[] | null>(null);
  let morphFrom: CurvePoint[] | null = null;
  $effect(() => {
    const target = proposal;
    if (!target) {
      morph = null;
      morphFrom = null;
      return;
    }
    const from = morphFrom ?? untrack(() => points);
    if (settings.reducedMotion || from.length !== target.length) {
      morph = target;
      morphFrom = target;
      return;
    }
    const start = performance.now();
    const DUR = 900;
    let raf = 0;
    const tick = (now: number) => {
      const k = Math.min(1, (now - start) / DUR);
      // easeOutBack-ish: a hint of overshoot so it reads as "settling into place"
      const e = 1 + 2.2 * Math.pow(k - 1, 3) + 1.2 * Math.pow(k - 1, 2);
      morph = lerpCurve(from, target, k >= 1 ? 1 : e);
      if (k < 1) raf = requestAnimationFrame(tick);
      else morphFrom = target;
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      if (morph) morphFrom = morph.map((p) => ({ ...p }));
    };
  });
  const aiLine = $derived(pathOf(morph));
  const aiArea = $derived(areaOf(aiLine));
  const settled = $derived(!!morph && !!proposal && same(morph, proposal));

  // ------------------------------------------------------------------ editing
  let svg = $state<SVGSVGElement>();
  let active = $state<number | null>(null);
  let focused = $state<number | null>(null);
  let dragged = false;

  const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
  const magnet = (v: number) => {
    const r = Math.round(v / 5) * 5;
    return Math.abs(v - r) <= 1.2 ? r : Math.round(v);
  };

  function move(i: number, tRaw: number, pRaw: number, fromKeys = false) {
    const pts = points.map((p) => ({ ...p }));
    const cur = pts[i];
    const lo = i > 0 ? pts[i - 1].temp + 1 : limits.min_temp;
    const hi = i < pts.length - 1 ? pts[i + 1].temp - 1 : limits.max_temp;
    const T = clamp(fromKeys ? Math.round(tRaw) : magnet(tRaw), lo, hi);
    let P = clamp(fromKeys ? Math.round(pRaw) : magnet(pRaw), 0, 100);
    if (T >= limits.hot_temp) P = Math.max(P, limits.hot_min_pct);
    if (i === pts.length - 1) P = Math.max(P, limits.min_last_pct);
    if (T === cur.temp && P === cur.pct) return;
    // detent whenever the point lands on or passes a 5° / 5% grid line (fast drags skip values)
    const band = (v: number) => Math.floor(v / 5);
    const crossed = (T !== cur.temp && (T % 5 === 0 || band(T) !== band(cur.temp))) || (P !== cur.pct && (P % 5 === 0 || band(P) !== band(cur.pct)));
    cur.temp = T;
    cur.pct = P;
    // keep the curve non-decreasing by nudging neighbours along
    for (let j = i + 1; j < pts.length; j++) pts[j].pct = Math.max(pts[j].pct, P);
    for (let j = i - 1; j >= 0; j--) pts[j].pct = Math.min(pts[j].pct, P);
    points = pts;
    if (crossed) haptic('select');
    oninput?.(pts);
  }

  function local(cx: number, cy: number) {
    const r = svg!.getBoundingClientRect();
    const sx = W / r.width;
    return { px: (cx - r.left) * sx, py: (cy - r.top) * sx };
  }

  let grab = { dx: 0, dy: 0 };
  function down(e: PointerEvent, i: number) {
    if (disabled || !svg || shift) return;
    e.preventDefault();
    e.stopPropagation();
    svg.setPointerCapture(e.pointerId);
    const { px, py: pY } = local(e.clientX, e.clientY);
    grab = { dx: x(points[i].temp) - px, dy: y(points[i].pct) - pY };
    active = i;
    dragged = false;
    haptic('light');
  }
  function onmove(e: PointerEvent) {
    if (shift && shift.pointer === e.pointerId) return shiftTo(e.clientY);
    if (active == null) return;
    const { px, py: pY } = local(e.clientX, e.clientY);
    dragged = true;
    move(active, tx(px + grab.dx), py(pY + grab.dy));
  }
  function up() {
    if (shift?.pointer != null) endShift();
    if (active == null) return;
    active = null;
    if (dragged) {
      haptic('select');
      oncommit?.(points);
    }
  }

  // ------------------------------------------------------------------ whole-curve shift
  // Two fingers anywhere on the chart (touch events: they can veto the page scroll), or Shift +
  // mouse drag on the chart background.
  let shift = $state<{ y0: number; start: CurvePoint[]; d: number; pointer: number | null } | null>(null);
  function beginShift(cy: number, pointer: number | null) {
    if (disabled || !handles) return;
    active = null;
    shift = { y0: cy, start: points.map((p) => ({ ...p })), d: 0, pointer };
    haptic('light');
  }
  function shiftTo(cy: number) {
    if (!shift || !svg) return;
    const r = svg.getBoundingClientRect();
    const d = Math.round(((shift.y0 - cy) / ((ih * r.width) / W)) * 100);
    if (d === shift.d) return;
    const next = shiftCurve(shift.start, d, limits);
    if (same(next, points)) return;
    if (Math.floor(d / 5) !== Math.floor(shift.d / 5)) haptic('tick');
    shift.d = d;
    points = next;
    oninput?.(next);
  }
  function endShift() {
    if (!shift) return;
    const moved = shift.d !== 0;
    shift = null;
    if (moved) {
      haptic('select');
      oncommit?.(points);
    }
  }
  const avgY = (t: TouchList) => (t[0].clientY + t[1].clientY) / 2;
  $effect(() => {
    const el = svg;
    if (!el || !handles) return;
    const ts = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        e.preventDefault();
        beginShift(avgY(e.touches), null);
      }
    };
    const tm = (e: TouchEvent) => {
      if (shift && shift.pointer == null && e.touches.length >= 2) {
        e.preventDefault();
        shiftTo(avgY(e.touches));
      }
    };
    const te = (e: TouchEvent) => {
      if (shift && shift.pointer == null && e.touches.length < 2) endShift();
    };
    el.addEventListener('touchstart', ts, { passive: false });
    el.addEventListener('touchmove', tm, { passive: false });
    el.addEventListener('touchend', te);
    el.addEventListener('touchcancel', te);
    return () => {
      el.removeEventListener('touchstart', ts);
      el.removeEventListener('touchmove', tm);
      el.removeEventListener('touchend', te);
      el.removeEventListener('touchcancel', te);
    };
  });
  function bgDown(e: PointerEvent) {
    if (e.pointerType !== 'mouse' || !e.shiftKey || !svg) return;
    e.preventDefault();
    svg.setPointerCapture(e.pointerId);
    beginShift(e.clientY, e.pointerId);
  }

  function key(e: KeyboardEvent, i: number) {
    if (disabled) return;
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      const next = shiftCurve(points, e.key === 'PageUp' ? 5 : -5, limits);
      if (same(next, points)) return;
      points = next;
      haptic('tick');
      oninput?.(next);
      oncommit?.(next);
      return;
    }
    const s = e.shiftKey ? 5 : 1;
    const p = points[i];
    const m: Record<string, [number, number]> = { ArrowUp: [0, s], ArrowDown: [0, -s], ArrowRight: [s, 0], ArrowLeft: [-s, 0] };
    const d = m[e.key];
    if (!d) return;
    e.preventDefault();
    move(i, p.temp + d[0], p.pct + d[1], true);
    oncommit?.(points);
  }

  const shown = $derived(shift ? null : (active ?? focused));
  const bubble = $derived(shown == null || !points[shown] ? null : { ...points[shown], bx: x(points[shown].temp), by: y(points[shown].pct), rpm: rpm ? rpmAt(rpm, points[shown].pct) : null });
  const shiftBubble = $derived(shift ? { d: shift.d, by: y(curveAt(points, 60)) } : null);
  const hotX = $derived(x(limits.hot_temp));
  const hotY = $derived(y(limits.hot_min_pct));
  const noteAt = $derived(
    (morph && settled ? notes : []).map((n, i) => ({ ...n, i: i + 1, nx: x(n.temp), ny: y(curveAt(morph!, n.temp)) })),
  );
</script>

<div class="fce tint-{tint}" class:disabled class:dragging={active != null || !!shift} class:paused={!inView} bind:this={root} bind:clientWidth={W}>
  <svg
    bind:this={svg}
    width={W}
    height={H}
    viewBox="0 0 {W} {H}"
    role="group"
    aria-label={label}
    onpointerdown={bgDown}
    onpointermove={onmove}
    onpointerup={up}
    onpointercancel={up}
    onlostpointercapture={up}
  >
    <defs>
      <linearGradient id="fill-{uid}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" class="s0" />
        <stop offset="1" class="s1" />
      </linearGradient>
      <pattern id="hatch-{uid}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="6" class="hatch" />
      </pattern>
    </defs>

    <!-- grid -->
    {#each [0, 25, 50, 75, 100] as p (p)}
      <line class="grid" x1={PAD.l} x2={W - PAD.r} y1={y(p)} y2={y(p)} />
    {/each}
    {#each [20, 40, 60, 80, 100] as t (t)}
      <line class="grid v" x1={x(t)} x2={x(t)} y1={PAD.t} y2={y(0)} />
      <text class="ax" x={x(t)} y={H - 8} text-anchor={t === 20 ? 'start' : t === 100 ? 'end' : 'middle'}>{t}°</text>
    {/each}
    {#each [0, 50, 100] as p (p)}
      <text class="ax" x={PAD.l - 7} y={y(p) + 4} text-anchor="end">{p}%</text>
    {/each}

    <!-- safety zone: fans must be ≥ hot_min_pct from hot_temp -->
    <rect class="hot" x={hotX} y={hotY} width={Math.max(0, W - PAD.r - hotX)} height={Math.max(0, y(0) - hotY)} fill="url(#hatch-{uid})" />
    <line class="hot-edge" x1={hotX} x2={W - PAD.r} y1={hotY} y2={hotY} />

    {#if baseLine}<path class="base" d={baseLine} />{/if}
    {#if ghostLine}<path class="ghost" d={ghostLine} />{/if}
    <path class="area" class:dim={!!aiLine || compare} d={area} fill="url(#fill-{uid})" />
    <path class="line" class:dim={!!aiLine || compare} d={line} />

    <!-- AI proposal overlay -->
    {#if aiLine}
      <path class="ai-area" d={aiArea} />
      <path class="ai-line" d={aiLine} />
      {#each morph ?? [] as p, i (i)}
        <circle class="ai-pt" cx={x(p.temp)} cy={y(p.pct)} r="3" />
      {/each}
      {#each noteAt as n (n.i)}
        <g class="note" style="transform: translate({n.nx}px, {n.ny}px)">
          <circle class="note-ring" r="11" />
          <text class="note-n" y="4" text-anchor="middle">{n.i}</text>
        </g>
      {/each}
    {/if}

    <!-- live temperature -->
    {#if liveT != null}
      <g class="live" style="transform: translate({x(liveT)}px, 0)">
        <line class="live-line" x1="0" x2="0" y1={PAD.t - 6} y2={y(0)} />
      </g>
      <g class="live" style="transform: translate({x(liveT)}px, {y(livePct)}px)">
        <circle class="live-halo" r="9" />
        <circle class="live-dot" r="4.5" />
      </g>
    {/if}

    <!-- handles -->
    {#each handles ? points : [] as p, i (i)}
      <g class="pt" class:on={shown === i} style="transform: translate({x(p.temp)}px, {y(p.pct)}px)">
        <circle class="pt-ring" r={shown === i ? 11 : 7.5} />
        <circle class="pt-core" r={shown === i ? 5 : 3.5} />
        <circle
          class="pt-hit"
          r="22"
          role="slider"
          tabindex={disabled ? -1 : 0}
          aria-label="Point {i + 1}"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={p.pct}
          aria-valuetext="{p.temp} degrees, {p.pct} percent{rpm ? `, about ${rpmAt(rpm, p.pct)} RPM` : ''}"
          aria-keyshortcuts="PageUp PageDown"
          onpointerdown={(e) => down(e, i)}
          onkeydown={(e) => key(e, i)}
          onfocus={() => (focused = i)}
          onblur={() => (focused = null)}
        />
      </g>
    {/each}
  </svg>

  {#if liveT != null}
    <div class="chip live-chip num" style="transform: translate(calc({clamp(x(liveT), liveLabel ? 56 : 40, W - (liveLabel ? 56 : 40))}px - 50%), 0)">
      {#if liveLabel}<span class="lv-l">{liveLabel}</span>{/if}{Math.round(live ?? liveT)}° · {Math.round(livePct)}%
    </div>
  {/if}
  {#if bubble}
    <div class="chip bubble num" style="transform: translate(calc({clamp(bubble.bx, 70, W - 70)}px - 50%), calc({bubble.by}px {bubble.by < 64 ? '+ 18px' : '- 46px'}))">
      <b>{bubble.temp}°</b><span>{bubble.pct}%</span>{#if bubble.rpm != null}<span class="rpm">{bubble.rpm ? `${bubble.rpm.toLocaleString()} RPM` : 'Off'}</span>{/if}
    </div>
  {/if}
  {#if shiftBubble}
    <div class="chip bubble shift num" style="transform: translate(calc({x(60)}px - 50%), calc({shiftBubble.by}px - 46px))">
      <b>{shiftBubble.d > 0 ? '+' : ''}{shiftBubble.d}%</b><span>whole curve</span>
    </div>
  {/if}
</div>

<style>
  .fce {
    --c: var(--accent);
    position: relative;
    width: 100%;
    user-select: none;
    -webkit-user-select: none;
  }
  .tint-cool { --c: var(--cool); }
  .tint-warn { --c: var(--warn); }
  .tint-bad { --c: var(--bad); }
  svg {
    display: block;
    overflow: visible;
    touch-action: pan-y;
  }
  .grid {
    stroke: var(--separator);
    stroke-width: 1;
  }
  .grid.v {
    stroke-dasharray: 2 4;
  }
  .ax {
    fill: var(--label-3);
    font-size: var(--fs-caption2);
    font-variant-numeric: tabular-nums;
  }
  .hatch {
    stroke: var(--bad);
    stroke-width: 1.2;
    opacity: 0.22;
  }
  .hot-edge {
    stroke: var(--bad);
    stroke-width: 1;
    stroke-dasharray: 3 3;
    opacity: 0.45;
  }
  .base {
    fill: none;
    stroke: var(--label-3);
    stroke-width: 1.5;
    stroke-dasharray: 4 5;
    opacity: 0.7;
  }
  .ghost {
    fill: none;
    stroke: var(--c);
    stroke-width: 2;
    stroke-linejoin: round;
    opacity: 0.3;
  }
  .s0 {
    stop-color: var(--c);
    stop-opacity: 0.3;
  }
  .s1 {
    stop-color: var(--c);
    stop-opacity: 0.02;
  }
  .line {
    fill: none;
    stroke: var(--c);
    stroke-width: 2.75;
    stroke-linejoin: round;
    stroke-linecap: round;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .area {
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .line.dim {
    stroke: var(--label-2);
    stroke-width: 2;
    stroke-dasharray: 5 5;
    opacity: 0.75;
  }
  .area.dim {
    opacity: 0;
  }
  .ai-area {
    fill: var(--c);
    opacity: 0.14;
  }
  .ai-line {
    fill: none;
    stroke: var(--c);
    stroke-width: 3;
    stroke-linejoin: round;
    stroke-linecap: round;
    filter: drop-shadow(0 0 6px color-mix(in srgb, var(--c) 45%, transparent));
  }
  .ai-pt {
    fill: var(--surface);
    stroke: var(--c);
    stroke-width: 2;
  }
  .note {
    animation: pop var(--dur-spring-press) var(--spring-press) both;
  }
  .note-ring {
    fill: var(--c);
    stroke: var(--surface);
    stroke-width: 2.5;
  }
  .note-n {
    fill: var(--on-accent);
    font-size: var(--fs-caption1);
    font-weight: var(--w-bold);
  }
  .live {
    transition: transform 900ms var(--ease-out);
  }
  .dragging .live {
    transition: none;
  }
  .live-line {
    stroke: var(--label-2);
    stroke-width: 1.25;
    stroke-dasharray: 2 3;
  }
  .live-halo {
    fill: var(--label);
    opacity: 0.16;
    animation: halo 2.4s var(--ease-out) infinite;
    transform-box: fill-box;
    transform-origin: center;
  }
  .paused .live-halo {
    animation-play-state: paused;
  }
  .live-dot {
    fill: var(--label);
    stroke: var(--surface);
    stroke-width: 2;
  }
  @keyframes halo {
    0% { transform: scale(0.6); opacity: 0.3; }
    100% { transform: scale(1.6); opacity: 0; }
  }
  .pt-ring {
    fill: var(--surface);
    stroke: var(--c);
    stroke-width: 2.5;
    transition: r var(--dur-ui) var(--ease-out);
  }
  .pt-core {
    fill: var(--c);
    transition: r var(--dur-ui) var(--ease-out);
  }
  .pt.on .pt-ring {
    fill: var(--c);
    stroke: var(--surface);
    stroke-width: 3;
  }
  .pt.on .pt-core {
    fill: var(--surface);
  }
  .pt-hit {
    fill: transparent;
    cursor: grab;
    touch-action: none;
    outline: none;
  }
  .dragging .pt-hit {
    cursor: grabbing;
  }
  .disabled .pt-hit {
    cursor: default;
  }
  .disabled .pt {
    opacity: 0.5;
  }
  .chip {
    position: absolute;
    left: 0;
    top: 0;
    pointer-events: none;
    white-space: nowrap;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    border-radius: var(--r-pill);
    padding: 3px 8px;
  }
  .live-chip {
    top: 2px;
    color: var(--label-2);
    background: var(--fill-3);
    transition: transform 900ms var(--ease-out);
  }
  .dragging .live-chip {
    transition: none;
  }
  .lv-l {
    margin-right: 4px;
    color: var(--label-3);
    font-weight: var(--w-semibold);
  }
  .bubble {
    display: flex;
    gap: 6px;
    align-items: baseline;
    color: var(--on-accent);
    background: var(--c);
    box-shadow: var(--shadow-float);
    padding: 5px 10px;
    animation: pop var(--dur-spring-press) var(--spring-press) both;
  }
  .bubble b {
    font-weight: var(--w-bold);
  }
  .bubble span {
    opacity: 0.85;
  }
  .bubble .rpm {
    opacity: 1;
    padding-left: 6px;
    border-left: 1px solid color-mix(in srgb, var(--on-accent) 35%, transparent);
  }
  @keyframes pop {
    from { opacity: 0; scale: 0.85; }
  }
  :global([data-motion='reduce']) .live,
  :global([data-motion='reduce']) .live-chip {
    transition: none;
  }
  :global([data-motion='reduce']) .live-halo,
  :global([data-motion='reduce']) .bubble,
  :global([data-motion='reduce']) .note {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .live-halo {
      animation: none;
    }
  }
</style>
