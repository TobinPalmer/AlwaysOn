<!--
  The readout at the top of every System sheet: a big live value in its metric colour, a caption,
  the history chart and a min / average / peak row.
    <HistoryPanel value="61°" caption="CPU package" color={COLOR.cpu} values={…} format={deg} />
-->
<script lang="ts">
  import AreaChart, { type Band } from '$lib/ui/AreaChart.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import { hairline, splitUnit, avg, finite } from './metrics';

  interface Props {
    value: string;
    caption: string;
    color: string;
    /** colour of the big value (default: `color`) */
    valueColor?: string;
    values: number[];
    /** chart period, e.g. "Last 5 minutes" */
    period: string;
    format: (v: number) => string;
    axis?: (v: number) => string;
    xLabel?: (i: number, n: number) => string;
    max?: number;
    min?: number;
    bands?: Band[];
    /** second series (e.g. clock under load) */
    extra?: { label: string; values: number[]; color: string };
  }
  let { value, caption, color, valueColor, values, period, format, axis, xLabel, max, min, bands, extra }: Props = $props();

  const m = $derived(splitUnit(value));
  const v = $derived(finite(values));
  const stats = $derived(v.length ? { lo: Math.min(...v), mean: avg(v) ?? 0, hi: Math.max(...v) } : null);
</script>

<section class="surface pane" aria-label={caption}>
  <div class="top">
    <span class="big metric" style="color:{valueColor ?? color}">
      {#if m && m.unit}{m.n}{#if m.word}{hairline}<span class="u">{m.unit}</span>{:else}{m.unit}{/if}{:else}{value}{/if}
    </span>
    <span class="cap">{caption}</span>
  </div>
  <div class="chart">
    {#if values.length >= 2}
      <AreaChart
        series={[{ label: caption, values, color }, ...(extra ? [{ ...extra, fill: false }] : [])]}
        height={132}
        {max}
        {min}
        {bands}
        format={axis ?? format}
        {xLabel}
        label="{caption}, {period}"
      />
    {:else}
      <EmptyState compact icon="chart" title="Collecting samples" body="History fills in while this page is open." />
    {/if}
  </div>
  <div class="row">
    <span class="t-tertiary">{period}</span>
    {#if stats}
      <span class="num">min <b>{format(stats.lo)}</b></span>
      <span class="num">avg <b>{format(stats.mean)}</b></span>
      <span class="num">peak <b>{format(stats.hi)}</b></span>
    {/if}
  </div>
</section>

<style>
  .pane {
    padding: var(--card-pad);
  }
  .top {
    display: flex;
    align-items: baseline;
    gap: var(--sp-2);
    flex-wrap: wrap;
  }
  .big {
    font-size: var(--fs-title1);
    line-height: 1.05;
    transition: color 300ms;
  }
  .u {
    font-size: 0.62em;
    font-weight: var(--w-semibold);
    letter-spacing: 0.01em;
    color: var(--label-2);
  }
  .cap {
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .chart {
    margin-top: var(--sp-3);
    min-height: 132px;
  }
  .row {
    display: flex;
    gap: var(--sp-3);
    flex-wrap: wrap;
    margin-top: var(--sp-3);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .row > :first-child {
    margin-right: auto;
  }
  .row b {
    font-weight: var(--w-semibold);
    color: var(--label);
  }
</style>
