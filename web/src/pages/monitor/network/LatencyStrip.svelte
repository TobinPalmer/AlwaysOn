<!--
  Live latency strip: one bar per reply, newest at the right edge. While it warms up the strip
  only holds the samples collected so far (at least 10 slots; bars narrow as replies arrive instead
  of sitting on a mostly blank 30-slot track), then settles at `slots` bars and slides left as new replies arrive.
  Bars are reply times (coloured by latency), lost packets show a red tick, the dashed line is
  jitter (change from the previous reply).
    <LatencyStrip samples={[{ ms: 12 }, { ms: null }]} slots={30} />
-->
<script lang="ts">
  import { flip } from 'svelte/animate';
  import { latencyColor } from './net';

  interface Props {
    samples: { ms: number | null }[];
    slots?: number;
    height?: number;
  }
  let { samples, slots = 30, height = 72 }: Props = $props();

  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const vals = $derived(samples.slice(-slots));
  /** bars on screen: the samples so far, but at least 10 slots so the first replies are bars, not slabs */
  const n = $derived(Math.min(slots, Math.max(Math.min(10, slots), vals.length)));
  /** blank lead-in for the first couple of replies only */
  const pad = $derived(n - vals.length);
  /** absolute index of vals[0], so a bar keeps its element (and slides) as newer samples arrive */
  const base = $derived(samples.length - vals.length);
  const cells = $derived([
    ...Array.from({ length: pad }, (_, k) => ({ key: `e${k}`, s: null as { ms: number | null } | null })),
    ...vals.map((s, i) => ({ key: `s${base + i}`, s })),
  ]);
  const top = $derived.by(() => {
    const m = Math.max(10, ...vals.map((s) => s.ms ?? 0));
    for (const t of [10, 20, 30, 40, 60, 80, 100, 150, 200, 300, 500, 1000, 2000]) if (m <= t) return t;
    return Math.ceil(m / 1000) * 1000;
  });
  const jitter = $derived.by(() => {
    const pts: string[] = [];
    let prev: number | null = null;
    vals.forEach((s, i) => {
      if (s.ms == null) return;
      if (prev != null) {
        const j = Math.abs(s.ms - prev);
        pts.push(`${((pad + i + 0.5) / n) * 100},${100 - Math.min(1, j / top) * 100}`);
      }
      prev = s.ms;
    });
    return pts.join(' ');
  });
</script>

<div class="strip" style="--h:{height}px" role="img" aria-label="Latency over the last {vals.length} seconds">
  <div class="plot">
    <span class="grid" style="bottom:50%"></span>
    {#each cells as c (c.key)}
      <span class="slot" animate:flip={{ duration: reduce ? 0 : 320 }}>
        {#if c.s && c.s.ms != null}
          <span class="bar" style="transform:scaleY({Math.max(0.04, Math.min(1, c.s.ms / top))});background:{latencyColor(c.s.ms)}"></span>
        {:else if c.s}
          <span class="lost"></span>
        {/if}
      </span>
    {/each}
    {#if jitter}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <polyline points={jitter} fill="none" stroke="var(--label)" stroke-opacity="0.55" stroke-width="1.5" stroke-dasharray="3 3" vector-effect="non-scaling-stroke" stroke-linejoin="round" />
      </svg>
    {/if}
  </div>
  <div class="axis num" aria-hidden="true">
    <span>{top} ms</span>
    <span>{top / 2}</span>
    <span>0</span>
  </div>
</div>

<style>
  .strip {
    display: flex;
    gap: 6px;
    height: var(--h);
  }
  .plot {
    position: relative;
    flex: 1;
    display: flex;
    align-items: stretch;
    gap: 2px;
    border-bottom: 0.5px solid var(--separator);
  }
  .grid {
    position: absolute;
    left: 0;
    right: 0;
    border-top: 0.5px dashed var(--separator);
  }
  .slot {
    position: relative;
    flex: 1;
    min-width: 0;
  }
  .bar {
    position: absolute;
    inset: 0;
    border-radius: 2px 2px 0 0;
    transform-origin: bottom;
    transition: transform 360ms var(--spring-snappy);
    animation: in 360ms var(--spring-snappy) both;
  }
  .lost {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    bottom: 0;
    border-radius: 2px;
    background: color-mix(in oklch, var(--bad) 22%, transparent);
    border-top: 3px solid var(--bad);
    animation: ao-fade-in 200ms both;
  }
  @keyframes in {
    from {
      transform: scaleY(0);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .bar,
    .lost {
      animation: none;
      transition: none;
    }
  }
  svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: visible;
    pointer-events: none;
  }
  .axis {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    align-items: flex-end;
    min-width: 34px;
    font-size: var(--fs-caption2);
    color: var(--label-3);
    line-height: 1;
    margin-bottom: -4px;
    margin-top: -2px;
  }
</style>
