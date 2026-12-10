<!--
  Hashrate vs GPU temperature for the Optimize page. Measured benchmark points, the frontier through
  them, the three goals as labelled points (the selected one springs between them), "Now" as a ring,
  an optional live reading (pulsing) while a benchmark runs, and the thermal-guard line.

    <FrontierChart points={result.points} unit="MH/s" goals={[{ goal: 'profit', label: 'Profit', p }]} selected="balanced" now={p0} reduceC={85} />
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import type { Goal } from './prefs.svelte';
  import { frontier, type BenchPoint } from './tune.svelte';
  import { hashNum, joinMeta } from './shared';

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
    if (!all.length) return { t0: 50, t1: 80, h0: 0, h1: 1 };
    const ts = all.map((p) => p.t);
    const hs = all.map((p) => p.h);
    let t0 = Math.floor((Math.min(...ts) - 3) / 5) * 5;
    let t1 = Math.ceil((Math.max(...ts) + 3) / 5) * 5;
    if (reduceC != null && reduceC > t1 && reduceC - t1 <= 6) t1 = Math.ceil((reduceC + 1) / 5) * 5;
    if (t1 - t0 < 15) t0 = t1 - 15;
    const hMax = Math.max(...hs);
    const hMin = Math.min(...hs);
    const span = Math.max(hMax - hMin, hMax * 0.1);
    return { t0, t1, h0: Math.max(0, hMin - span * 0.18), h1: hMax + span * 0.12 };
  });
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
    const n = 3;
    return Array.from({ length: n }, (_, i) => dom.h0 + ((i + 0.5) / n) * (dom.h1 - dom.h0));
  });

  // goal markers: merge goals that landed on the same point
  const markers = $derived.by(() => {
    const m = new Map<number, { p: BenchPoint; labels: string[]; goals: Goal[] }>();
    for (const g of goals) {
      const k = g.p.intensity;
      const e = m.get(k) ?? { p: g.p, labels: [], goals: [] };
      e.labels.push(g.label);
      e.goals.push(g.goal);
      m.set(k, e);
    }
    return [...m.values()];
  });
  const sel = $derived(goals.find((g) => g.goal === selected)?.p ?? null);

  function labelPos(p: BenchPoint) {
    const px = x(p.temp);
    const anchor = px < PAD.l + 40 ? 'start' : px > w - PAD.r - 40 ? 'end' : 'middle';
    return { px, py: y(p.hash) - 12, anchor };
  }
  // When "Now" moves (a goal was applied) draw a fading trail from the old spot and a landing ripple,
  // so the eye follows the ring travelling to the chosen point.
  let trail = $state<{ x1: number; y1: number; x2: number; y2: number; k: number } | null>(null);
  let prevNow: BenchPoint | null = null;
  let trailK = 0;
  $effect(() => {
    const n = now;
    const p = prevNow;
    prevNow = n;
    if (!n || !p || p.intensity === n.intensity) return;
    const k = ++trailK;
    untrack(() => (trail = { x1: x(p.temp), y1: y(p.hash), x2: x(n.temp), y2: y(n.hash), k }));
    setTimeout(() => {
      if (trailK === k) trail = null;
    }, 1500);
  });

  const aria = $derived(
    `Hashrate versus GPU temperature, ${points.length} measured settings` +
      (sel ? `; ${selected} goal at ${Math.round(sel.temp)} degrees and ${hashNum(sel.hash, unit)} ${unit}` : ''),
  );
</script>

<div class="fc" bind:clientWidth={w} style="height:{height}px">
  <svg width={w} {height} viewBox="0 0 {w} {height}" role="img" aria-label={aria}>
    <!-- grid -->
    {#each yTicks as h (h)}
      <line class="grid" x1={PAD.l} x2={w - PAD.r} y1={y(h)} y2={y(h)} />
      <text class="ax" x={PAD.l - 6} y={y(h) + 3.5} text-anchor="end">{hashNum(h, unit)}</text>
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
    {#each points as p, i (p.intensity)}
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
    {#if now}
      <g class="nowg" style="transform:translate({x(now.temp)}px,{y(now.hash)}px)">
        <circle class="now" r="7.5" />
      </g>
    {/if}

    <!-- goal markers -->
    {#each markers as mk (mk.p.intensity)}
      {@const lp = labelPos(mk.p)}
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
        <circle class="hit" cx={lp.px} cy={y(mk.p.hash)} r="18" />
        <circle class="gdot" cx={lp.px} cy={y(mk.p.hash)} r="5" />
        <text class="gl" x={lp.px} y={lp.py} text-anchor={lp.anchor}>{joinMeta(...mk.labels)}</text>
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
    fill: none;
    stroke: var(--label-2);
    stroke-width: 1.5;
    stroke-dasharray: 2.5 2.5;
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
  .gl {
    font-size: 11px;
    font-weight: 600;
    fill: var(--label-2);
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
</style>
