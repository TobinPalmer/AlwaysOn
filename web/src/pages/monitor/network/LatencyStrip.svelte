<!--
  Live latency strip: one bar per reply, newest at the right edge. While it warms up the strip
  only holds the samples collected so far (at least 10 slots; bars narrow as replies arrive instead
  of sitting on a mostly blank 30-slot track), then settles at `slots` bars and slides left as new replies arrive.
  Bars are reply times (coloured by latency), lost packets show a red tick. Jitter (change from the
  previous reply) is a separate thin grey band underneath, so it never covers the bars.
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
  /** |Δ| from the previous reply, per cell (null for blanks, losses and the first reply) */
  const jit = $derived.by(() => {
    let prev: number | null = null;
    return cells.map((c) => {
      const ms = c.s?.ms ?? null;
      const j = ms != null && prev != null ? Math.abs(ms - prev) : null;
      if (ms != null) prev = ms;
      return { key: c.key, j };
    });
  });
  const jtop = $derived(Math.max(4, ...jit.map((x) => x.j ?? 0)));
  const showJit = $derived(jit.some((x) => x.j != null));
</script>

<div class="wrap" role="img" aria-label="Latency of the last {vals.length} replies">
<div class="strip" style="--h:{height}px">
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
  </div>
  <div class="axis num" aria-hidden="true">
    <span>{top} ms</span>
    <span>{top / 2}</span>
    <span>0</span>
  </div>
</div>
{#if showJit}
  <div class="jrow" aria-hidden="true">
    <div class="jplot">
      {#each jit as x (x.key)}
        <span class="jslot" animate:flip={{ duration: reduce ? 0 : 320 }}>
          {#if x.j != null}<span class="jbar" style="transform:scaleY({Math.max(0.12, Math.min(1, x.j / jtop))})"></span>{/if}
        </span>
      {/each}
    </div>
    <span class="jax num">±{Math.round(jtop)}</span>
  </div>
{/if}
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
  .wrap {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .jrow {
    display: flex;
    gap: 6px;
    height: 10px;
  }
  .jplot {
    flex: 1;
    display: flex;
    align-items: stretch;
    gap: 2px;
  }
  .jslot {
    position: relative;
    flex: 1;
    min-width: 0;
  }
  .jbar {
    position: absolute;
    inset: 0;
    border-radius: 1px;
    background: var(--label-3);
    opacity: 0.7;
    transform-origin: top;
    transition: transform 360ms var(--spring-snappy);
  }
  .jax {
    min-width: 34px;
    text-align: right;
    font-size: var(--fs-caption2);
    color: var(--label-3);
    line-height: 10px;
  }
  @media (prefers-reduced-motion: reduce) {
    .jbar {
      transition: none;
    }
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
