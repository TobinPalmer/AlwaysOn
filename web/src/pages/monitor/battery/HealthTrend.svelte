<!--
  Battery wear trend: health (full ÷ design capacity) as a line over months, with cycles added each
  month as bars along the bottom. Static sparkline (no scrubbing) — the numbers sit beside it.
  <HealthTrend points={[{ ts, full_wh, design_wh, cycles }]} />
-->
<script lang="ts">
  import type { HealthPoint } from './analysis';

  interface Props {
    points: HealthPoint[];
    height?: number;
  }
  let { points, height = 92 }: Props = $props();

  const uid = `ht${Math.random().toString(36).slice(2, 8)}`;
  const BARS = 22; // bar band height
  const LBL = 16; // month labels
  let w = $state(0);

  const pts = $derived([...points].filter((p) => p.design_wh > 0).sort((a, b) => a.ts - b.ts));
  const hp = $derived(pts.map((p) => (p.full_wh / p.design_wh) * 100));
  // y range: from a little below the lowest reading (never above 80 so the threshold shows) to 100
  const lo = $derived(Math.min(80, Math.floor((Math.min(...hp, 100) - 2) / 5) * 5));
  const lineH = $derived(height - BARS - LBL - 6);
  const x = (i: number) => (pts.length < 2 ? 0 : (i / (pts.length - 1)) * (w - 8) + 4);
  const y = (v: number) => 4 + ((100 - v) / (100 - lo)) * (lineH - 4);

  const line = $derived(hp.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(''));
  const area = $derived(hp.length > 1 ? `${line}L${x(hp.length - 1).toFixed(1)},${lineH}L${x(0).toFixed(1)},${lineH}Z` : '');
  const added = $derived(pts.map((p, i) => (i ? Math.max(0, p.cycles - pts[i - 1].cycles) : 0)));
  const maxAdded = $derived(Math.max(1, ...added));
  const barW = $derived(pts.length > 1 ? Math.max(3, Math.min(12, (w - 8) / pts.length - 3)) : 6);

  const monthFmt = new Intl.DateTimeFormat(undefined, { month: 'short' });
  /** "Jul '25" (a bare "Jul 25" reads as a day of the month) */
  const monthYear = (ts: number) => `${monthFmt.format(ts)} ’${String(new Date(ts).getFullYear()).slice(-2)}`;
  const labels = $derived.by(() => {
    if (pts.length < 2) return [];
    const idx = [0, Math.round((pts.length - 1) / 2), pts.length - 1];
    return idx.map((i, k) => ({ x: x(i), label: k === 2 ? 'Now' : monthYear(pts[i].ts), anchor: k === 0 ? 'start' : k === 2 ? 'end' : 'middle' }));
  });
  const desc = $derived(
    pts.length > 1
      ? `Health went from ${Math.round(hp[0])}% in ${monthFmt.format(pts[0].ts)} to ${Math.round(hp.at(-1)!)}% now over ${pts.at(-1)!.cycles - pts[0].cycles} cycles`
      : 'Not enough history',
  );
</script>

<div class="ht" bind:clientWidth={w} style="height:{height}px">
  {#if w > 0 && pts.length > 1}
    <svg width={w} {height} role="img" aria-label={desc}>
      <defs>
        <linearGradient id="{uid}-g" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" style="stop-color:var(--good);stop-opacity:0.26" />
          <stop offset="1" style="stop-color:var(--good);stop-opacity:0" />
        </linearGradient>
      </defs>
      <!-- 80 % "healthy" threshold -->
      <line x1="0" x2={w} y1={Math.round(y(80)) + 0.5} y2={Math.round(y(80)) + 0.5} class="thr" />
      <text x={w - 2} y={y(80) - 4} class="thrl" text-anchor="end">80%</text>
      <path d={area} fill="url(#{uid}-g)" />
      <path d={line} class="line" />
      <circle cx={x(hp.length - 1)} cy={y(hp.at(-1)!)} r="3.5" class="dot" />
      <!-- cycles added per month -->
      {#each added as a, i (i)}
        {#if i > 0}
          {@const h = Math.max(2, (a / maxAdded) * (BARS - 4))}
          <rect x={Math.min(w - barW, Math.max(0, x(i) - barW / 2))} y={lineH + 6 + BARS - h} width={barW} height={h} rx={Math.min(2, barW / 2)} class="bar" />
        {/if}
      {/each}
      {#each labels as l (l.label + l.x)}
        <text x={l.x} y={height - 2} class="xl" text-anchor={l.anchor}>{l.label}</text>
      {/each}
    </svg>
  {/if}
</div>

<style>
  .ht {
    width: 100%;
    position: relative;
  }
  svg {
    display: block;
    overflow: visible;
  }
  .line {
    fill: none;
    stroke: var(--good);
    stroke-width: 2;
    stroke-linejoin: round;
    stroke-linecap: round;
  }
  .dot {
    fill: var(--good);
    stroke: var(--surface);
    stroke-width: 2;
  }
  .thr {
    stroke: var(--label-4);
    stroke-width: 1;
    stroke-dasharray: 3 3;
  }
  .thrl,
  .xl {
    font-size: 10px;
    font-weight: 600;
    fill: var(--label-3);
    font-variant-numeric: tabular-nums;
  }
  .bar {
    fill: var(--cool);
    opacity: 0.55;
  }
</style>
