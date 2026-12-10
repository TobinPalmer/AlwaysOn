<!--
  Hashrate area chart: wraps AreaChart with unit scaling, downsampling, a dashed average line and
  translucent bands over detected drops (positioned over AreaChart's plot area: right pad 34 px).
-->
<script lang="ts">
  import AreaChart, { type Series } from '$lib/ui/AreaChart.svelte';
  import { unitScale, toneVar, type Band } from './shared';
  import { timeOfDay, dayDate } from '$lib/core/format';

  interface Props {
    /** raw H/s */
    values: number[];
    times: number[];
    unit: string;
    color?: string;
    height?: number;
    bands?: Band[];
    avg?: boolean;
    label?: string;
    extra?: Series[];
  }
  let { values, times, unit, color = 'var(--warn)', height = 168, bands = [], avg = true, label = 'Hashrate', extra = [] }: Props = $props();

  const MAX = 180;
  const scale = $derived(unitScale(unit));
  const ds = $derived.by(() => {
    const n = values.length;
    if (n <= MAX) return { v: values.map((x) => x / scale), t: times };
    const v: number[] = [];
    const t: number[] = [];
    const size = n / MAX;
    for (let b = 0; b < MAX; b++) {
      const a = Math.floor(b * size);
      const z = Math.max(a + 1, Math.floor((b + 1) * size));
      let s = 0;
      for (let i = a; i < z; i++) s += values[i];
      v.push(s / (z - a) / scale);
      t.push(times[Math.floor((a + z - 1) / 2)]);
    }
    return { v, t };
  });
  const mean = $derived.by(() => {
    const on = ds.v.filter((x) => x > 0);
    return on.length ? on.reduce((a, b) => a + b, 0) / on.length : 0;
  });
  const span = $derived(times.length > 1 ? times[times.length - 1] - times[0] : 0);
  const fmtV = (v: number) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2));
  const series = $derived<Series[]>([
    { values: ds.v, color, label: unit, fill: true },
    ...(avg && mean > 0 && ds.v.length > 2 ? [{ values: ds.v.map(() => mean), color: 'var(--label-3)', label: 'Average', fill: false, dashed: true }] : []),
    ...extra,
  ]);
  const xLabel = (i: number) => {
    const ts = ds.t[i];
    if (ts == null) return '';
    return span > 36 * 3600e3 ? `${dayDate(ts)}${span < 8 * 86400e3 ? ` ${timeOfDay(ts)}` : ''}` : timeOfDay(ts);
  };
  const top = $derived.by(() => {
    let m = 0;
    for (const x of ds.v) if (x > m) m = x;
    return m;
  });
  /** tighter than the chart's 1/2/5 nice max so a steady 28 MH/s line isn't squashed under a 50 ceiling */
  const ceil = $derived.by(() => {
    if (top <= 0) return 1;
    const v = top * 1.1;
    const mag = 10 ** Math.floor(Math.log10(v));
    const f = [1, 1.2, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 8, 10].find((k) => k * mag >= v) ?? 10;
    return f * mag;
  });
</script>

<div class="hc">
  <AreaChart {series} {height} format={fmtV} {xLabel} max={ceil} {label} />
  {#if bands.length}
    <div class="bands" style="bottom:18px" aria-hidden="true">
      {#each bands as b}
        <span class="band" style="left:{b.f0 * 100}%; width:max(4px, {(b.f1 - b.f0) * 100}%); --b:{toneVar(b.tone)}"></span>
      {/each}
    </div>
  {/if}
</div>

<style>
  .hc {
    position: relative;
  }
  .bands {
    position: absolute;
    top: 6px;
    left: 0;
    right: 34px;
    pointer-events: none;
  }
  .band {
    position: absolute;
    top: 0;
    bottom: 0;
    background: color-mix(in srgb, var(--b) 16%, transparent);
    border-left: 1.5px solid color-mix(in srgb, var(--b) 55%, transparent);
    border-right: 1.5px solid color-mix(in srgb, var(--b) 55%, transparent);
    border-radius: 3px;
    animation: ao-fade-in 400ms var(--ease-out);
  }
</style>
