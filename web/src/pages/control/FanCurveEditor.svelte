<!--
  Draggable 8-point fan-curve editor (SVG). Points snap to 1 °C / 1 % with magnetic 5-step detents
  (haptic tick on each), stay strictly increasing in temperature, and push their neighbours so the
  speed never drops as it gets hotter. Enforces the agent's safety rules live (≥ hot_min_pct from
  hot_temp, last point ≥ min_last_pct). Shows the BIOS default as a dashed line and a live
  temperature marker riding the curve. Keyboard: arrows move the focused point (Shift = ×5).

    <FanCurveEditor bind:points base={def} live={cpuTemp} label="CPU fan curve" oncommit={save} />
-->
<script lang="ts">
  import { haptic } from '$lib/core/haptics';
  import type { CurveLimits, CurvePoint } from '$lib/types/system';
  import { curveAt } from './curve';

  interface Props {
    points: CurvePoint[];
    /** BIOS default for comparison (dashed) */
    base?: CurvePoint[] | null;
    limits?: CurveLimits;
    /** live temperature °C → marker */
    live?: number | null;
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
    limits = { points: 8, min_temp: 20, max_temp: 100, min_last_pct: 50, hot_temp: 80, hot_min_pct: 40 },
    live = null,
    tint = 'accent',
    disabled = false,
    handles = true,
    label,
    oninput,
    oncommit,
  }: Props = $props();

  const T0 = 20;
  const T1 = 100;
  const PAD = { l: 34, r: 14, t: 30, b: 26 };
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
  const line = $derived(pathOf(points));
  const area = $derived(line ? `${line} L${x(T1)},${y(0)} L${x(T0)},${y(0)} Z` : '');
  const baseLine = $derived(base && JSON.stringify(base) !== JSON.stringify(points) ? pathOf(base) : '');

  const liveT = $derived(live == null ? null : Math.max(T0, Math.min(T1, live)));
  const livePct = $derived(liveT == null ? 0 : curveAt(points, liveT));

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
    let T = clamp(fromKeys ? Math.round(tRaw) : magnet(tRaw), lo, hi);
    let P = clamp(fromKeys ? Math.round(pRaw) : magnet(pRaw), 0, 100);
    if (T >= limits.hot_temp) P = Math.max(P, limits.hot_min_pct);
    if (i === pts.length - 1) P = Math.max(P, limits.min_last_pct);
    if (T === cur.temp && P === cur.pct) return;
    const crossed = (T !== cur.temp && T % 5 === 0) || (P !== cur.pct && P % 5 === 0);
    cur.temp = T;
    cur.pct = P;
    // keep the curve non-decreasing by nudging neighbours along
    for (let j = i + 1; j < pts.length; j++) pts[j].pct = Math.max(pts[j].pct, P);
    for (let j = i - 1; j >= 0; j--) pts[j].pct = Math.min(pts[j].pct, P);
    points = pts;
    if (crossed) haptic('tick');
    oninput?.(pts);
  }

  function local(e: PointerEvent) {
    const r = svg!.getBoundingClientRect();
    const sx = W / r.width;
    return { px: (e.clientX - r.left) * sx, py: (e.clientY - r.top) * sx };
  }

  let grab = { dx: 0, dy: 0 };
  function down(e: PointerEvent, i: number) {
    if (disabled || !svg) return;
    e.preventDefault();
    e.stopPropagation();
    svg.setPointerCapture(e.pointerId);
    const { px, py: pY } = local(e);
    grab = { dx: x(points[i].temp) - px, dy: y(points[i].pct) - pY };
    active = i;
    dragged = false;
    haptic('light');
  }
  function onmove(e: PointerEvent) {
    if (active == null) return;
    const { px, py: pY } = local(e);
    dragged = true;
    move(active, tx(px + grab.dx), py(pY + grab.dy));
  }
  function up() {
    if (active == null) return;
    active = null;
    if (dragged) {
      haptic('select');
      oncommit?.(points);
    }
  }

  function key(e: KeyboardEvent, i: number) {
    if (disabled) return;
    const s = e.shiftKey ? 5 : 1;
    const p = points[i];
    const m: Record<string, [number, number]> = { ArrowUp: [0, s], ArrowDown: [0, -s], ArrowRight: [s, 0], ArrowLeft: [-s, 0] };
    const d = m[e.key];
    if (!d) return;
    e.preventDefault();
    move(i, p.temp + d[0], p.pct + d[1], true);
    oncommit?.(points);
  }

  const shown = $derived(active ?? focused);
  const bubble = $derived(shown == null || !points[shown] ? null : { ...points[shown], bx: x(points[shown].temp), by: y(points[shown].pct) });
  const hotX = $derived(x(limits.hot_temp));
  const hotY = $derived(y(limits.hot_min_pct));
</script>

<div class="fce tint-{tint}" class:disabled class:dragging={active != null} bind:clientWidth={W}>
  <svg
    bind:this={svg}
    width={W}
    height={H}
    viewBox="0 0 {W} {H}"
    role="group"
    aria-label={label}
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
      <text class="ax" x={PAD.l - 8} y={y(p) + 4} text-anchor="end">{p}%</text>
    {/each}

    <!-- safety zone: fans must be ≥ hot_min_pct from hot_temp -->
    <rect class="hot" x={hotX} y={hotY} width={Math.max(0, W - PAD.r - hotX)} height={Math.max(0, y(0) - hotY)} fill="url(#hatch-{uid})" />
    <line class="hot-edge" x1={hotX} x2={W - PAD.r} y1={hotY} y2={hotY} />

    {#if baseLine}<path class="base" d={baseLine} />{/if}
    <path class="area" d={area} fill="url(#fill-{uid})" />
    <path class="line" d={line} />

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
          aria-valuetext="{p.temp} degrees, {p.pct} percent"
          onpointerdown={(e) => down(e, i)}
          onkeydown={(e) => key(e, i)}
          onfocus={() => (focused = i)}
          onblur={() => (focused = null)}
        />
      </g>
    {/each}
  </svg>

  {#if liveT != null}
    <div class="chip live-chip num" style="transform: translate(calc({x(liveT)}px - 50%), 0)">
      {Math.round(liveT)}° · {Math.round(livePct)}%
    </div>
  {/if}
  {#if bubble}
    <div class="chip bubble num" style="transform: translate(calc({clamp(bubble.bx, 46, W - 46)}px - 50%), calc({bubble.by}px {bubble.by < 64 ? '+ 18px' : '- 46px'}))">
      <b>{bubble.temp}°C</b><span>{bubble.pct}%</span>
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
  @keyframes pop {
    from { opacity: 0; scale: 0.85; }
  }
  :global([data-motion='reduce']) .live,
  :global([data-motion='reduce']) .live-chip {
    transition: none;
  }
  :global([data-motion='reduce']) .live-halo,
  :global([data-motion='reduce']) .bubble {
    animation: none;
  }
</style>
