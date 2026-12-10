<!--
  Stacked bar chart of AI requests per hour (24h) or per day (7d), coloured by feature.
  Drag / hover / arrow keys scrub a bar (selection haptic per bar); tapping the selected bar again
  clears it. Bars grow with a transform spring from 60 % (never from zero) and fade in.
-->
<script lang="ts" module>
  import type { Series } from '../usage';

  export interface Bar {
    start_ms: number;
    series: Record<Series, number>;
    calls: number;
    errors: number;
  }

  const fullHour = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  const fullDay = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  /** "Tue 3:00 PM" / "Tuesday, Dec 9" */
  export function describe(b: { start_ms: number }, m: 'hour' | 'day') {
    return m === 'day' ? fullDay.format(b.start_ms) : fullHour.format(b.start_ms);
  }
</script>

<script lang="ts">
  import { haptic } from '$lib/core/haptics';
  import { SERIES, SERIES_COLOR, niceCeil, seriesLabel } from '../usage';

  interface Props {
    bars: Bar[];
    mode: 'hour' | 'day';
    selected?: number | null;
  }
  let { bars, mode, selected = $bindable(null) }: Props = $props();

  // fine nice-number steps (…, 6, 8, 10): a 7-request peak gets an 8 axis, not 10
  const max = $derived(niceCeil(Math.max(1, ...bars.map((b) => b.calls)), 2));
  const mid = $derived(Number.isInteger(max / 2) ? max / 2 : null);

  const hourFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric' });
  const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
  function tick(i: number): string | null {
    const b = bars[i];
    if (!b) return null;
    if (mode === 'day') return i === bars.length - 1 ? 'Today' : dayFmt.format(b.start_ms);
    if (i === bars.length - 1) return 'Now';
    const h = new Date(b.start_ms).getHours();
    // keep clear of the right-aligned "Now" label (an hour label is ~3 bars wide)
    return h % 6 === 0 && i < bars.length - Math.max(3, Math.ceil(bars.length / 6)) ? hourFmt.format(b.start_ms) : null;
  }

  let plot = $state<HTMLDivElement>();
  let dragging = false;
  let downAt = -1;
  function idxAt(x: number) {
    if (!plot || !bars.length) return null;
    const r = plot.getBoundingClientRect();
    return Math.max(0, Math.min(bars.length - 1, Math.floor(((x - r.left) / r.width) * bars.length)));
  }
  function setSel(i: number | null) {
    if (i === selected) return;
    selected = i;
    if (i != null) haptic('select', true);
  }
  function down(e: PointerEvent) {
    const i = idxAt(e.clientX);
    downAt = i === selected ? (i ?? -1) : -1;
    dragging = true;
    plot?.setPointerCapture?.(e.pointerId);
    setSel(i);
  }
  function move(e: PointerEvent) {
    if (!dragging) return;
    const i = idxAt(e.clientX);
    if (i !== downAt) downAt = -1;
    setSel(i);
  }
  function up(e: PointerEvent) {
    if (dragging && downAt >= 0 && idxAt(e.clientX) === downAt && e.type === 'pointerup') {
      // tapped the bar that was already selected → clear
      selected = null;
    }
    dragging = false;
    downAt = -1;
  }
  function key(e: KeyboardEvent) {
    if (!bars.length) return;
    const cur = selected ?? bars.length;
    if (e.key === 'ArrowLeft') setSel(Math.max(0, cur - 1));
    else if (e.key === 'ArrowRight') setSel(Math.min(bars.length - 1, selected == null ? bars.length - 1 : cur + 1));
    else if (e.key === 'Escape') selected = null;
    else return;
    e.preventDefault();
  }
  const sel = $derived(selected != null ? bars[selected] : null);
</script>

<div class="chart" class:hasSel={selected != null}>
  <div class="yaxis" aria-hidden="true">
    <span style="bottom:100%">{max}</span>
    {#if mid != null}<span style="bottom:50%">{mid}</span>{/if}
    <span style="bottom:0">0</span>
  </div>
  <div
    class="plot"
    bind:this={plot}
    role="slider"
    tabindex="0"
    aria-label={mode === 'day' ? 'Requests per day, last 7 days' : 'Requests per hour, last 24 hours'}
    aria-valuemin={1}
    aria-valuemax={bars.length}
    aria-valuenow={(selected ?? bars.length - 1) + 1}
    aria-valuetext={sel ? `${describe(sel, mode)}: ${sel.calls} requests${sel.errors ? `, ${sel.errors} failed` : ''}` : 'No bar selected'}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
    onpointerleave={(e) => e.pointerType === 'mouse' && up(e)}
    onkeydown={key}
  >
    <div class="grid" aria-hidden="true"><i style="bottom:100%"></i>{#if mid != null}<i style="bottom:50%"></i>{/if}<i style="bottom:0"></i></div>
    {#each bars as b, i (b.start_ms)}
      <div class="col" class:on={i === selected} class:now={i === bars.length - 1}>
        <div class="stack" style="--s:{b.calls / max}; --i:{i}">
          {#each SERIES as s (s)}
            {#if b.series[s]}
              <span class="seg" style="flex-grow:{b.series[s]}; background:{SERIES_COLOR[s]}" title={seriesLabel(s)}></span>
            {/if}
          {/each}
        </div>
        {#if b.errors}<span class="errdot" aria-hidden="true"></span>{/if}
      </div>
    {/each}
  </div>
  <div class="xaxis" aria-hidden="true">
    {#each bars as b, i (b.start_ms)}
      {@const t = tick(i)}
      <span class:on={i === selected}>{#if t}<em>{t}</em>{/if}</span>
    {/each}
  </div>
</div>

<style>
  .chart {
    position: relative;
    display: grid;
    grid-template-columns: 1fr auto;
    grid-template-rows: auto auto;
    column-gap: 6px;
  }
  .plot {
    grid-column: 1;
    grid-row: 1;
    position: relative;
    display: flex;
    align-items: flex-end;
    gap: 2px;
    height: 148px;
    touch-action: pan-y;
    cursor: crosshair;
    outline: none;
    border-radius: var(--r-xs);
    user-select: none;
    -webkit-user-select: none;
  }
  .plot:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .grid {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }
  .grid i {
    position: absolute;
    left: 0;
    right: 0;
    border-top: 0.5px dashed var(--separator);
  }
  .grid i:last-child {
    border-top-style: solid;
  }
  .yaxis {
    grid-column: 2;
    grid-row: 1;
    position: relative;
    width: 2.2em;
    font-size: var(--fs-caption2);
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
  }
  .yaxis span {
    position: absolute;
    left: 0;
    transform: translateY(50%);
    line-height: 1;
  }
  .col {
    position: relative;
    flex: 1;
    min-width: 0;
    height: 100%;
    display: flex;
    align-items: flex-end;
  }
  .stack {
    display: flex;
    flex-direction: column-reverse;
    width: 100%;
    height: 100%;
    border-radius: 3px 3px 1px 1px;
    overflow: hidden;
    transform: scaleY(var(--s));
    transform-origin: bottom;
    transition:
      transform 520ms var(--ease-spring, cubic-bezier(0.34, 1.3, 0.64, 1)),
      opacity var(--dur-fast, 160ms) ease;
    animation: rise 560ms var(--ease-spring, cubic-bezier(0.34, 1.3, 0.64, 1)) both;
    animation-delay: calc(var(--i) * 10ms);
  }
  .seg {
    display: block;
    flex-basis: 0;
    min-height: 0;
  }
  .seg + .seg {
    box-shadow: inset 0 -1px 0 color-mix(in oklab, var(--surface) 70%, transparent);
  }
  .hasSel .col:not(.on) .stack {
    opacity: 0.38;
  }
  .errdot {
    position: absolute;
    left: 50%;
    bottom: -7px;
    width: 4px;
    height: 4px;
    margin-left: -2px;
    border-radius: 50%;
    background: var(--bad);
  }
  .xaxis {
    grid-column: 1;
    grid-row: 2;
    display: flex;
    gap: 2px;
    margin-top: 10px;
    font-size: var(--fs-caption2);
    color: var(--label-3);
  }
  .xaxis span {
    position: relative;
    flex: 1;
    min-width: 0;
    height: 1.2em;
  }
  .xaxis em {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    font-style: normal;
    white-space: nowrap;
  }
  .xaxis span:last-child em {
    left: auto;
    right: 0;
    transform: none;
  }
  .xaxis span.on em {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: scaleY(calc(var(--s) * 0.6));
    }
  }
  :global([data-motion='reduce']) .stack {
    animation: none;
    transition: opacity var(--dur-fast, 160ms) ease;
  }
</style>
