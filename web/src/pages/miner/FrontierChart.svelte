<!--
  Hashrate vs GPU temperature for the Optimize page. Measured benchmark points (one per configuration
  — power limit, clock lock, memory offset, intensity), the frontier through them, the three goals as
  labelled points (the selected one springs between them and carries its settings), "Now" as a dashed
  ring (named in the legend), an optional live reading (pulsing) while a benchmark runs, and the
  thermal-guard line. Y ticks are round numbers on a domain rounded outward to whole steps; labels
  sit perpendicular to the curve (with a card-coloured halo) and dodge the Now ring, the dots, the
  line and each other; the Now ring steps aside when it would overlap a goal point.

    <FrontierChart points={result.points} unit="MH/s" goals={[{ goal: 'profit', label: 'Profit', p }]} selected="balanced" now={p0} reduceC={85} />
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import type { Goal } from './prefs.svelte.js';
  import { frontier, sameTune, tuneKey, type BenchPoint } from './tune.svelte.js';
  import { hashNum, joinMeta, unitScale } from './shared';

  interface Props {
    points: BenchPoint[];
    unit: string;
    goals?: { goal: Goal; label: string; p: BenchPoint }[];
    selected?: Goal | null;
    now?: BenchPoint | null;
    live?: { hash: number; temp: number } | null;
    /** thermal-guard reduce threshold, drawn as a dashed vertical line */
    reduceC?: number | null;
    height?: number;
    onpick?: (g: Goal) => void;
  }
  let { points, unit, goals = [], selected = null, now = null, live = null, reduceC = null, height = 176, onpick }: Props = $props();

  let w = $state(320);
  const PAD = { l: 34, r: 14, t: 26, b: 24 };

  const all = $derived([...points.map((p) => ({ h: p.hash, t: p.temp })), ...(live ? [{ h: live.hash, t: live.temp }] : [])]);
  const dom = $derived.by(() => {
    if (!all.length) return { t0: 50, t1: 80, h0: 0, h1: 1, step: 0.5 };
    const ts = all.map((p) => p.t);
    const hs = all.map((p) => p.h);
    let t0 = Math.floor((Math.min(...ts) - 3) / 5) * 5;
    let t1 = Math.ceil((Math.max(...ts) + 3) / 5) * 5;
    if (reduceC != null && reduceC > t1 && reduceC - t1 <= 6) t1 = Math.ceil((reduceC + 1) / 5) * 5;
    if (t1 - t0 < 15) t0 = t1 - 15;
    // hashrate: whole nice steps in display units, rounded outward, so the ticks are round numbers and
    // a little measurement noise doesn't move them
    const k = unitScale(unit);
    const hMax = Math.max(...hs) / k;
    const hMin = Math.min(...hs) / k;
    const span = Math.max(hMax - hMin, hMax * 0.1, 1e-9);
    const step = niceStep(span / 3);
    let h0 = Math.floor((hMin - span * 0.06) / step) * step;
    let h1 = Math.ceil((hMax + span * 0.06) / step) * step;
    if (h0 < 0) h0 = 0;
    if (h1 <= h0) h1 = h0 + step;
    return { t0, t1, h0: h0 * k, h1: h1 * k, step: step * k };
  });
  function niceStep(raw: number) {
    const p = Math.pow(10, Math.floor(Math.log10(raw)));
    const f = raw / p;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
  }
  const x = (t: number) => PAD.l + ((t - dom.t0) / (dom.t1 - dom.t0)) * (w - PAD.l - PAD.r);
  const y = (h: number) => PAD.t + (1 - (h - dom.h0) / (dom.h1 - dom.h0 || 1)) * (height - PAD.t - PAD.b);

  const front = $derived(frontier(points));
  const path = $derived(front.map((p, i) => `${i ? 'L' : 'M'}${x(p.temp).toFixed(1)},${y(p.hash).toFixed(1)}`).join(''));
  const area = $derived(front.length > 1 ? `${path}L${x(front[front.length - 1].temp).toFixed(1)},${height - PAD.b}L${x(front[0].temp).toFixed(1)},${height - PAD.b}Z` : '');

  const xTicks = $derived.by(() => {
    const out: number[] = [];
    const step = dom.t1 - dom.t0 > 30 ? 10 : 5;
    for (let t = Math.ceil(dom.t0 / step) * step; t <= dom.t1; t += step) out.push(t);
    return out;
  });
  const yTicks = $derived.by(() => {
    const n = Math.round((dom.h1 - dom.h0) / dom.step);
    return Array.from({ length: n + 1 }, (_, i) => dom.h0 + i * dom.step);
  });
  const yDec = $derived.by(() => {
    const s = dom.step / unitScale(unit);
    return s >= 1 ? 0 : s >= 0.5 && Math.abs(s * 2 - Math.round(s * 2)) < 1e-9 ? 1 : 2;
  });
  const tickText = (h: number) => (h / unitScale(unit)).toFixed(yDec);

  // goal markers: merge goals that landed on the same point
  const markers = $derived.by(() => {
    const m = new Map<string, { p: BenchPoint; labels: string[]; goals: Goal[] }>();
    for (const g of goals) {
      const k = tuneKey(g.p);
      const e = m.get(k) ?? { p: g.p, labels: [], goals: [] };
      e.labels.push(g.label);
      e.goals.push(g.goal);
      m.set(k, e);
    }
    return [...m.values()];
  });
  const sel = $derived(goals.find((g) => g.goal === selected)?.p ?? null);

  /** the chosen point's settings, short enough for a chart label: "95 W", "+1000 mem", "Stock" */
  const setting = (p: BenchPoint) => (p.pl ? `${p.pl} W` : p.mem ? `+${p.mem} mem` : p.intensity ? `Intensity ${p.intensity}` : 'Stock');
  const labelText = (mk: { p: BenchPoint; labels: string[]; goals: Goal[] }) =>
    selected != null && mk.goals.includes(selected) ? joinMeta(...mk.labels, setting(mk.p)) : joinMeta(...mk.labels);

  type Box = { x0: number; y0: number; x1: number; y1: number };
  const hits = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

  /**
   * "Now" is a thin dashed vertical guide at the current temperature, labelled in its own row under
   * the °C axis — it never sits on a goal ring (the old ring collided with "Profit" at the top right).
   */
  const nowAt = (p: BenchPoint) => ({ x: x(p.temp), y: y(p.hash) });
  const NOW_ROW = 16;
  const H = $derived(height + (now ? NOW_ROW : 0));
  const nowXY = $derived(now ? nowAt(now) : null);

  /** the frontier in screen space, for keeping labels off the line */
  const frontXY = $derived(front.map((p) => ({ x: x(p.temp), y: y(p.hash) })));
  function crossesCurve(b: Box) {
    const pad = 1.5;
    for (let i = 1; i < frontXY.length; i++) {
      const a = frontXY[i - 1];
      const c = frontXY[i];
      const n = Math.max(1, Math.ceil(Math.hypot(c.x - a.x, c.y - a.y) / 2));
      for (let k = 0; k <= n; k++) {
        const sx = a.x + ((c.x - a.x) * k) / n;
        const sy = a.y + ((c.y - a.y) * k) / n;
        if (sx > b.x0 - pad && sx < b.x1 + pad && sy > b.y0 - pad && sy < b.y1 + pad) return true;
      }
    }
    return false;
  }
  /** unit normal to the frontier at a point, pointing up the screen (above-left on a rising curve) */
  function normalAt(px: number, py: number) {
    if (frontXY.length < 2) return { nx: 0, ny: -1 };
    let i = 0;
    for (let k = 1; k < frontXY.length; k++) if (Math.hypot(frontXY[k].x - px, frontXY[k].y - py) < Math.hypot(frontXY[i].x - px, frontXY[i].y - py)) i = k;
    const a = frontXY[Math.max(0, i - 1)];
    const c = frontXY[Math.min(frontXY.length - 1, i + 1)];
    const tx = c.x - a.x;
    const ty = c.y - a.y;
    const len = Math.hypot(tx, ty) || 1;
    let nx = ty / len;
    let ny = -tx / len;
    if (ny > 0) [nx, ny] = [-nx, -ny];
    return { nx, ny };
  }

  type Spot = { px: number; py: number; anchor: 'start' | 'middle' | 'end' };
  /**
   * Label placement with collision avoidance: the selected label is placed first, then the rest.
   * Each tries the side perpendicular to the curve (above-left on a rising stretch), the opposite
   * side, then above / below / beside the dot, and takes the first spot that is inside the plot,
   * clear of the Now ring, every dot, the labels already placed and the curve itself.
   */
  const labels = $derived.by(() => {
    const out = new Map<string, Spot>();
    const taken: Box[] = [];
    const dot = (cx: number, cy: number, r: number): Box => ({ x0: cx - r, y0: cy - r, x1: cx + r, y1: cy + r });
    if (nowXY) taken.push({ x0: nowXY.x - 2, y0: PAD.t, x1: nowXY.x + 2, y1: height - PAD.b });
    if (reduceC != null && reduceC >= dom.t0 && reduceC <= dom.t1) taken.push({ x0: x(reduceC) - 66, y0: PAD.t - 22, x1: x(reduceC) + 2, y1: PAD.t - 8 });
    for (const p of points) taken.push(dot(x(p.temp), y(p.hash), 4.5));
    for (const mk of markers) taken.push(dot(x(mk.p.temp), y(mk.p.hash), selected != null && mk.goals.includes(selected) ? 10 : 6.5));
    const order = [...markers].sort((a, b) => Number(selected != null && b.goals.includes(selected)) - Number(selected != null && a.goals.includes(selected)));
    for (const mk of order) {
      const px = x(mk.p.temp);
      const py = y(mk.p.hash);
      const tw = labelText(mk).length * 6.3;
      // centred over the dot, unless that would run off an edge (then it hangs inward from the dot)
      const over = (ly: number): Spot =>
        px - tw / 2 < 2 ? { px: px - 6, py: ly, anchor: 'start' } : px + tw / 2 > w - 2 ? { px: px + 6, py: ly, anchor: 'end' } : { px, py: ly, anchor: 'middle' };
      // a spot off the dot along (nx, ny): the box's near corner / edge sits `d` px out
      const along = (nx: number, ny: number, d = 9): Spot => {
        const cx = px + nx * d;
        const cy = py + ny * d;
        const anchor = nx < -0.3 ? 'end' : nx > 0.3 ? 'start' : 'middle';
        return { px: cx, py: ny < -0.3 ? cy - 2.5 : ny > 0.3 ? cy + 9 : cy + 3.25, anchor };
      };
      const { nx, ny } = normalAt(px, py);
      const cands: Spot[] = [
        along(nx, ny),
        along(-nx, -ny),
        over(py - 12),
        over(py - 21),
        over(py + 20),
        { px: px - 10, py: py + 4, anchor: 'end' },
        { px: px + 10, py: py + 4, anchor: 'start' },
        along(nx, ny, 18),
        along(-nx, -ny, 18),
      ];
      const boxOf = (c: Spot): Box => {
        const lx = c.anchor === 'start' ? c.px : c.anchor === 'end' ? c.px - tw : c.px - tw / 2;
        return { x0: lx, y0: c.py - 9, x1: lx + tw, y1: c.py + 2.5 };
      };
      // inside the plot horizontally too, so a label never sits on the y-axis tick numbers
      const inside = (b: Box) => b.y0 >= 0 && b.y1 <= height - PAD.b + 2 && b.x0 >= PAD.l - 4 && b.x1 <= w + 2;
      const free = (c: Spot) => inside(boxOf(c)) && !taken.some((t) => hits(t, boxOf(c)));
      const pick = cands.find((c) => free(c) && !crossesCurve(boxOf(c))) ?? cands.find(free) ?? cands[0];
      taken.push(boxOf(pick));
      out.set(tuneKey(mk.p), pick);
    }
    return out;
  });
  // When "Now" moves (a goal was applied) draw a fading trail from the old spot and a landing ripple,
  // so the eye follows the ring travelling to the chosen point.
  let trail = $state<{ x1: number; y1: number; x2: number; y2: number; k: number } | null>(null);
  let prevNow: BenchPoint | null = null;
  let trailK = 0;
  $effect(() => {
    const n = now;
    const p = prevNow;
    prevNow = n;
    if (!n || !p || sameTune(p, n)) return;
    const k = ++trailK;
    untrack(() => {
      const a = nowAt(p);
      const b = nowAt(n);
      trail = { x1: a.x, y1: a.y, x2: b.x, y2: b.y, k };
    });
    setTimeout(() => {
      if (trailK === k) trail = null;
    }, 1500);
  });

  const aria = $derived(
    `Hashrate versus GPU temperature, ${points.length} measured settings` +
      (sel ? `; ${selected} goal at ${Math.round(sel.temp)} degrees and ${hashNum(sel.hash, unit)} ${unit}` : ''),
  );
</script>

<div class="fc" bind:clientWidth={w} style="height:{H}px">
  <svg width={w} height={H} viewBox="0 0 {w} {H}" role="img" aria-label={aria}>
    <!-- grid -->
    {#each yTicks as h (h)}
      <line class="grid" x1={PAD.l} x2={w - PAD.r} y1={y(h)} y2={y(h)} />
      <text class="ax" x={PAD.l - 6} y={y(h) + 3.5} text-anchor="end">{tickText(h)}</text>
    {/each}
    {#each xTicks as t (t)}
      <text class="ax" x={x(t)} y={height - 6} text-anchor="middle">{t}°</text>
    {/each}
    <text class="unit" x={PAD.l - 6} y={PAD.t - 12} text-anchor="end">{unit}</text>

    <!-- thermal guard -->
    {#if reduceC != null && reduceC >= dom.t0 && reduceC <= dom.t1}
      <line class="guard" x1={x(reduceC)} x2={x(reduceC)} y1={PAD.t - 6} y2={height - PAD.b} />
      <text class="guardt" x={x(reduceC) - 4} y={PAD.t - 12} text-anchor="end">Guard {reduceC}°</text>
    {/if}

    <!-- frontier -->
    {#if area}<path class="area" d={area} />{/if}
    {#if front.length > 1}<path class="line" d={path} />{/if}

    <!-- measured points -->
    {#each points as p, i (tuneKey(p) + ':' + i)}
      <g style="transform:translate({x(p.temp)}px,{y(p.hash)}px)">
        <circle class="pt" class:thr={p.throttled} r="3.5" style="animation-delay:{i * 40}ms" />
      </g>
    {/each}

    <!-- now -->
    {#if trail}
      {#key trail.k}
        <line class="trail" x1={trail.x1} y1={trail.y1} x2={trail.x2} y2={trail.y2} />
        <g style="transform:translate({trail.x2}px,{trail.y2}px)">
          <circle class="land" r="7.5" />
        </g>
      {/key}
    {/if}
    {#if nowXY}
      <g class="nowg" style="transform:translateX({nowXY.x}px)">
        <line class="now" x1="0" x2="0" y1={PAD.t - 6} y2={height - PAD.b + 3} />
        <circle class="nowdot" cy={nowXY.y} r="3" />
        <text class="nowt" x="0" y={height + NOW_ROW - 3} text-anchor="middle">Now {Math.round(now!.temp)}°</text>
      </g>
    {/if}

    <!-- goal markers -->
    {#each markers as mk (tuneKey(mk.p))}
      {@const lp = labels.get(tuneKey(mk.p)) ?? { px: x(mk.p.temp), py: y(mk.p.hash) - 12, anchor: 'middle' }}
      {@const on = selected != null && mk.goals.includes(selected)}
      <g
        class="mk"
        class:on
        role="button"
        tabindex="-1"
        aria-label={mk.labels.join(' and ')}
        onclick={() => onpick?.(mk.goals[0])}
        onkeydown={(e) => e.key === 'Enter' && onpick?.(mk.goals[0])}
      >
        <circle class="hit" cx={x(mk.p.temp)} cy={y(mk.p.hash)} r="18" />
        <circle class="gdot" cx={x(mk.p.temp)} cy={y(mk.p.hash)} r="5" />
        <text class="gl" x={lp.px} y={lp.py} text-anchor={lp.anchor}>{labelText(mk)}</text>
      </g>
    {/each}

    <!-- selected (springs between goals) -->
    {#if sel}
      <g class="sel" style="transform:translate({x(sel.temp)}px,{y(sel.hash)}px)">
        <circle class="halo" r="11" />
        <circle class="sdot" r="6" />
      </g>
    {/if}

    <!-- live reading during a benchmark -->
    {#if live}
      <g class="live" style="transform:translate({x(live.temp)}px,{y(live.hash)}px)">
        <circle class="pulse" r="6" />
        <circle class="ldot" r="4.5" />
      </g>
    {/if}
  </svg>
</div>

<style>
  .fc {
    position: relative;
    width: 100%;
    user-select: none;
    -webkit-user-select: none;
  }
  svg {
    display: block;
    overflow: visible;
  }
  .grid {
    stroke: var(--hairline);
    stroke-width: 1;
  }
  .ax,
  .unit {
    font-size: 10.5px;
    fill: var(--label-3);
    font-variant-numeric: tabular-nums;
  }
  .unit {
    font-weight: 600;
  }
  .guard {
    stroke: var(--bad);
    stroke-width: 1.25;
    stroke-dasharray: 3 3;
    opacity: 0.55;
  }
  .guardt {
    font-size: 10.5px;
    font-weight: 600;
    fill: var(--bad);
    opacity: 0.8;
  }
  .area {
    fill: var(--accent);
    opacity: 0.08;
  }
  .line {
    fill: none;
    stroke: var(--accent);
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
    opacity: 0.55;
  }
  g {
    transition: transform 0.55s cubic-bezier(0.34, 1.36, 0.64, 1);
  }
  .pt {
    fill: var(--label-3);
    transform-box: fill-box;
    transform-origin: center;
    animation: pop 0.45s cubic-bezier(0.34, 1.56, 0.64, 1) both;
  }
  .pt.thr {
    fill: var(--warn);
  }
  .now {
    stroke: var(--label-2);
    stroke-width: 1;
    stroke-dasharray: 3 3;
  }
  .nowdot {
    fill: var(--label-2);
  }
  .nowt {
    font-size: 10.5px;
    font-weight: 600;
    fill: var(--label-2);
  }
  .nowg {
    transition: transform 0.8s cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  .trail {
    stroke: var(--accent);
    stroke-width: 2;
    stroke-linecap: round;
    stroke-dasharray: 3 4;
    animation: fadeout 1.2s ease-out both;
  }
  .land {
    fill: none;
    stroke: var(--accent);
    stroke-width: 2;
    transform-box: fill-box;
    transform-origin: center;
    animation: land 0.9s 0.55s ease-out both;
  }
  @keyframes fadeout {
    from {
      opacity: 0.9;
    }
    to {
      opacity: 0;
    }
  }
  @keyframes land {
    from {
      transform: scale(0.6);
      opacity: 0.6;
    }
    to {
      transform: scale(2.4);
      opacity: 0;
    }
  }
  .mk {
    cursor: pointer;
    outline: none;
  }
  .hit {
    fill: transparent;
  }
  .gdot {
    fill: var(--surface);
    stroke: var(--label-3);
    stroke-width: 2;
  }
  /* card-coloured halo so a label stays legible where it brushes the curve or a grid line */
  .gl {
    font-size: 11px;
    font-weight: 600;
    fill: var(--label-2);
    paint-order: stroke;
    stroke: var(--surface);
    stroke-width: 3.5px;
    stroke-linejoin: round;
    transition: fill 0.2s;
  }
  .mk.on .gl {
    fill: var(--accent);
  }
  .halo {
    fill: var(--accent);
    opacity: 0.2;
  }
  .sdot {
    fill: var(--accent);
    stroke: var(--surface);
    stroke-width: 2;
  }
  .ldot {
    fill: var(--accent);
  }
  .pulse {
    fill: var(--accent);
    transform-box: fill-box;
    transform-origin: center;
    animation: pulse 1.4s ease-out infinite;
  }
  @keyframes pop {
    from {
      transform: scale(0);
      opacity: 0;
    }
  }
  @keyframes pulse {
    from {
      transform: scale(1);
      opacity: 0.45;
    }
    to {
      transform: scale(3);
      opacity: 0;
    }
  }
  :global([data-motion='reduce']) g {
    transition: none;
  }
  :global([data-motion='reduce']) .pt,
  :global([data-motion='reduce']) .pulse {
    animation: none;
  }
  :global([data-motion='reduce']) .trail,
  :global([data-motion='reduce']) .land {
    display: none;
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    g {
      transition: none;
    }
    .pt,
    .pulse {
      animation: none;
    }
    .trail,
    .land {
      display: none;
      animation: none;
    }
  }
</style>
