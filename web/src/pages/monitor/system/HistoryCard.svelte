<!--
  History chart: range (5 min / 1 h / 24 h, downsampled by the agent) × metric (CPU / GPU / Memory /
  Temp / Disk). CPU and GPU get dashed average + peak reference lines; Temp gets warm/hot bands that
  match the sensor tiles. Colours follow the app-wide metric palette (metrics.ts).
  Scrubbing the chart drives one shared readout of six metrics at that moment in place of the legend:
  the charted metric's own cells (always, highlighted), then CPU, GPU, memory, temps, fan, disk by
  priority, so a GPU spike can be lined up with the temperature and fan it caused without switching
  tabs. No instructional copy: the hairline cursor and a selection tick per sample make it obvious.
-->
<script lang="ts" module>
  export type ChartMetric = 'cpu' | 'gpu' | 'mem' | 'npu' | 'temp' | 'disk';
</script>

<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import AreaChart, { type Band, type Series } from '$lib/ui/AreaChart.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { niceMax } from '$lib/ui/chart';
  import { pct } from '$lib/core/format';
  import { haptic } from '$lib/core/haptics';
  import { RANGES, type RangeKey } from '../history.svelte.js';
  import { snap } from './snapshot.svelte.js';
  import { COLOR, TEMP_HOT, TEMP_WARN, avg, axisBps, bps, finite } from './metrics';
  import type { HistP } from './types';

  interface Props {
    metric: ChartMetric;
    onmetric: (m: ChartMetric) => void;
  }
  let { metric, onmetric }: Props = $props();

  const hist = snap.hist;
  const pts = $derived(hist.points as HistP[]);
  const hasGpu = $derived(!snap.s || snap.s.gpu.length > 0);
  const hasDisk = $derived(pts.some((p) => p.disk_read != null));
  const hasNpu = $derived(!!snap.s?.npu);
  const options = $derived(
    [
      { value: 'cpu', label: 'CPU' },
      ...(hasGpu ? [{ value: 'gpu', label: 'GPU' }] : []),
      { value: 'mem', label: 'Memory' },
      ...(hasNpu ? [{ value: 'npu', label: 'NPU' }] : []),
      { value: 'temp', label: 'Temp' },
      ...(hasDisk ? [{ value: 'disk', label: 'Disk' }] : []),
    ] as { value: ChartMetric; label: string }[],
  );
  const rangeOptions = (Object.keys(RANGES) as RangeKey[]).map((k) => ({ value: k, label: RANGES[k].label }));
  // the range lives in the snapshot store so ?range= deep links and other entry points stay in sync
  const range = $derived(snap.range);

  const val = (a: (number | null | undefined)[]) => a.map((v) => v ?? 0);
  const percent = (v: number) => pct(v);
  const deg = (v: number) => `${Math.round(v)}°`;

  interface Ref {
    label: string;
    value: number;
  }
  interface Chart {
    series: Series[];
    /** dashed reference lines (avg / peak) appended as constant series */
    refs: Ref[];
    max?: number;
    min?: number;
    bands?: Band[];
    format: (v: number) => string;
    axis?: (v: number) => string;
  }

  const chart = $derived.by((): Chart => {
    const withRefs = (label: string, values: number[], color: string): Chart => {
      const v = finite(values);
      const a = avg(v);
      const peak = v.length ? Math.max(...v) : null;
      return {
        series: [{ label, values, color }],
        refs: a == null || peak == null ? [] : [{ label: 'Average', value: a }, { label: 'Peak', value: peak }],
        max: 100,
        format: percent,
      };
    };
    switch (metric) {
      case 'gpu':
        return withRefs('GPU', val(pts.map((p) => p.gpu)), COLOR.gpu);
      case 'mem':
        return { series: [{ label: 'Memory', values: pts.map((p) => p.mem), color: COLOR.mem }], refs: [], max: 100, format: percent };
      case 'npu':
        return withRefs('NPU', val(pts.map((p) => p.npu)), COLOR.npu);
      case 'temp':
        return {
          series: [
            { label: 'CPU', values: val(pts.map((p) => p.cpu_temp)), color: COLOR.cpu },
            ...(hasGpu ? [{ label: 'GPU', values: val(pts.map((p) => p.gpu_temp)), color: COLOR.gpu, fill: false }] : []),
          ],
          refs: [],
          min: 20,
          max: 100,
          bands: [
            { from: TEMP_WARN, to: TEMP_HOT, color: 'var(--warn)', label: 'Warm' },
            { from: TEMP_HOT, to: 100, color: 'var(--bad)', label: 'Hot' },
          ],
          format: deg,
        };
      case 'disk':
        return {
          series: [
            { label: 'Read', values: val(pts.map((p) => p.disk_read)), color: COLOR.disk },
            { label: 'Write', values: val(pts.map((p) => p.disk_write)), color: COLOR.diskw, fill: false },
          ],
          refs: [],
          format: bps,
          axis: axisBps,
        };
      default:
        return withRefs('CPU', pts.map((p) => p.cpu), COLOR.cpu);
    }
  });

  const series = $derived<Series[]>([
    ...chart.refs.map((r, i) => ({ label: r.label, values: pts.map(() => r.value), color: i === 0 ? 'var(--label-3)' : chart.series[0].color, dashed: true, fill: false })),
    ...chart.series,
  ]);

  const legend = $derived(
    chart.series.map((x) => {
      const v = finite(x.values);
      return { label: x.label, color: x.color, avg: avg(v), peak: v.length ? Math.max(...v) : null };
    }),
  );

  const title = $derived(RANGES[range].title);

  // ------------------------------------------------------------------ shared scrub readout
  // AreaChart scrubs on its own (line + tooltip for the shown metric); we mirror its gesture on the
  // wrapper (events bubble from its canvas) and resolve the same index so the readout can show every
  // metric at that moment. Its right gutter is sized from the widest axis label, replicated here.
  let wrapEl = $state<HTMLDivElement>();
  let scrubI = $state<number | null>(null);
  let pid = -1;
  let sx = 0;
  let sy = 0;
  let decided = false;
  function gutter(w: number): number {
    const fmt = chart.axis ?? chart.format;
    const lo = chart.min ?? 0;
    let hi = chart.max;
    if (hi === undefined) {
      let m = 0;
      for (const x of series) for (const v of x.values) if (v > m) m = v;
      hi = niceMax(m * 1.08 || 1);
    }
    const c = document.createElement('canvas').getContext('2d');
    if (!c) return Math.min(34, w);
    c.font = `500 11px ${getComputedStyle(document.body).fontFamily}`;
    let lw = 0;
    for (const v of [lo, (lo + hi) / 2, hi]) lw = Math.max(lw, c.measureText(fmt(v)).width);
    return Math.max(24, Math.min(72, Math.ceil(lw) + 10));
  }
  function idxAt(x: number): number | null {
    const cv = wrapEl?.querySelector('canvas');
    const n = pts.length;
    if (!cv || n < 2) return null;
    const r = cv.getBoundingClientRect();
    const plotW = r.width - gutter(r.width);
    return Math.max(0, Math.min(n - 1, Math.round(((x - r.left) / plotW) * (n - 1))));
  }
  function sdown(e: PointerEvent) {
    if (pts.length < 2 || !(e.target instanceof HTMLCanvasElement)) return;
    pid = e.pointerId;
    sx = e.clientX;
    sy = e.clientY;
    decided = e.pointerType === 'mouse';
    if (decided) scrub(e.clientX);
  }
  function smove(e: PointerEvent) {
    if (e.pointerId !== pid) return;
    if (!decided) {
      const dx = Math.abs(e.clientX - sx);
      const dy = Math.abs(e.clientY - sy);
      if (dy > 8 && dy > dx) {
        pid = -1;
        return;
      }
      if (dx > 6) decided = true;
      else return;
    }
    scrub(e.clientX);
  }
  function sup(e: PointerEvent) {
    if (e.pointerId !== pid) return;
    pid = -1;
    scrubI = null;
  }
  /** Move the readout; a selection tick each time the scrub crosses into another sample (throttled
   *  so a fast swipe over 150 points doesn't buzz continuously). The first tick doubles as the
   *  "you're scrubbing" cue in place of any instructional copy. */
  let lastTick = 0;
  function scrub(x: number) {
    const i = idxAt(x);
    if (i === scrubI) return;
    const first = scrubI == null;
    scrubI = i;
    const now = performance.now();
    if (i != null && (first || now - lastTick > 45)) {
      lastTick = now;
      haptic('select');
    }
  }

  type Cell = { id: string; k: string; v: string; c: string; on: boolean };
  /** Display order of readout cells (stable, so cells don't jump around between metrics). */
  const ORDER = ['cpu', 'gpu', 'mem', 'npu', 'cpu_temp', 'gpu_temp', 'disk_r', 'disk_w', 'fan'];
  /** Which cells belong to each chart metric: always shown, highlighted. */
  const PIN: Record<ChartMetric, string[]> = { cpu: ['cpu'], gpu: ['gpu'], mem: ['mem'], npu: ['npu'], temp: ['cpu_temp', 'gpu_temp'], disk: ['disk_r', 'disk_w'] };
  /** Fill priority for the remaining slots. */
  const FILL = ['cpu', 'gpu', 'mem', 'cpu_temp', 'gpu_temp', 'fan', 'disk_r', 'disk_w', 'npu'];
  const SLOTS = 6;

  const readout = $derived.by(() => {
    if (scrubI == null) return null;
    const p = pts[scrubI];
    if (!p) return null;
    const fan = Math.max(p.fan_cpu ?? -1, p.fan_gpu ?? -1);
    const n = (v: number | null | undefined, f: (v: number) => string) => (v == null || !Number.isFinite(v) ? '–' : f(v));
    const pin = PIN[metric];
    const all: Cell[] = [
      { id: 'cpu', k: 'CPU', v: n(p.cpu, percent), c: COLOR.cpu, on: false },
      ...(hasGpu ? [{ id: 'gpu', k: 'GPU', v: n(p.gpu, percent), c: COLOR.gpu, on: false }] : []),
      { id: 'mem', k: 'Memory', v: n(p.mem, percent), c: COLOR.mem, on: false },
      ...(hasNpu ? [{ id: 'npu', k: 'NPU', v: n(p.npu, percent), c: COLOR.npu, on: false }] : []),
      { id: 'cpu_temp', k: 'CPU temp', v: n(p.cpu_temp, deg), c: metric === 'temp' ? COLOR.cpu : 'var(--label-3)', on: false },
      ...(hasGpu ? [{ id: 'gpu_temp', k: 'GPU temp', v: n(p.gpu_temp, deg), c: metric === 'temp' ? COLOR.gpu : 'var(--label-3)', on: false }] : []),
      ...(hasDisk
        ? [
            { id: 'disk_r', k: 'Read', v: n(p.disk_read, bps), c: COLOR.disk, on: false },
            { id: 'disk_w', k: 'Write', v: n(p.disk_write, bps), c: COLOR.diskw, on: false },
          ]
        : []),
      ...(fan >= 0 ? [{ id: 'fan', k: 'Fan', v: fan > 0 ? `${(fan / 1000).toFixed(1)}k rpm` : 'Off', c: 'var(--label-3)', on: false }] : []),
    ].map((c) => ({ ...c, on: pin.includes(c.id) }));
    // the selected metric's cells first, then fill the free slots by priority, then show in display order
    const pick = new Set(all.filter((c) => c.on).map((c) => c.id));
    for (const id of FILL) {
      if (pick.size >= SLOTS) break;
      if (all.some((c) => c.id === id)) pick.add(id);
    }
    const rows = all.filter((c) => pick.has(c.id)).sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
    return { when: hist.label(scrubI, pts.length), at: new Date(p.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), rows };
  });

  function pickRange(r: RangeKey) {
    haptic('select');
    snap.setRange(r);
  }
</script>

<Card {title} icon="chart">
  {#snippet accessory()}
    <div class="range">
      <Segmented options={rangeOptions} value={range} size="sm" label="Time range" onchange={(v) => pickRange(v as RangeKey)} />
    </div>
  {/snippet}
  <Segmented {options} value={metric} size="sm" label="Chart metric" onchange={(v) => onmetric(v as ChartMetric)} />
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="chart" class:dim={hist.loading && hist.loaded} bind:this={wrapEl} onpointerdown={sdown} onpointermove={smove} onpointerup={sup} onpointercancel={sup}>
    {#if !hist.loaded && pts.length < 2}
      <Skeleton h="172px" r="12px" />
    {:else if hist.failed && pts.length < 2}
      <EmptyState compact icon="warning" title="Couldn't load history" body="Your PC didn't answer. Check the connection and try again.">
        {#snippet action()}<Button variant="tinted" size="sm" onclick={() => hist.load()}>Try again</Button>{/snippet}
      </EmptyState>
    {:else if pts.length < 2}
      <EmptyState compact icon="chart" title="Collecting samples" body="The chart fills in over the next few seconds." />
    {:else}
      <AreaChart
        {series}
        height={172}
        max={chart.max}
        min={chart.min}
        bands={chart.bands}
        format={chart.axis ?? chart.format}
        xLabel={hist.label}
        label="{title}, {options.find((o) => o.value === metric)?.label ?? metric}"
      />
    {/if}
  </div>
  {#if readout}
    <div class="readout" aria-live="polite">
      <div class="rwhen"><span class="num">{readout.at}</span><span class="t-tertiary num">{readout.when}</span></div>
      <div class="rgrid">
        {#each readout.rows as r (r.id)}
          <div class="rcell" class:on={r.on}><span class="dot" style="background:{r.c}"></span><span class="rk">{r.k}</span><span class="rv num">{r.v}</span></div>
        {/each}
      </div>
    </div>
  {:else if pts.length >= 2}
    <div class="legend">
      {#each legend as l (l.label)}
        <div class="lg">
          <span class="dot" style="background:{l.color}"></span>
          <span class="lgname">{l.label}</span>
          <span class="num t-secondary">avg {l.avg == null ? '–' : chart.format(l.avg)}</span>
          <span class="num t-tertiary">peak {l.peak == null ? '–' : chart.format(l.peak)}</span>
        </div>
      {/each}
      {#if chart.refs.length}
        <div class="lg keys" aria-hidden="true">
          <span class="dash" style="--c:var(--label-3)"></span><span class="t-tertiary">avg</span>
          <span class="dash" style="--c:{chart.series[0].color}"></span><span class="t-tertiary">peak</span>
        </div>
      {/if}
      {#if metric === 'temp'}
        <div class="lg keys" aria-hidden="true">
          <span class="band" style="--c:var(--warn)"></span><span class="t-tertiary">≥ {TEMP_WARN}°</span>
          <span class="band" style="--c:var(--bad)"></span><span class="t-tertiary">≥ {TEMP_HOT}°</span>
        </div>
      {/if}
    </div>
  {/if}
</Card>

<style>
  .range {
    width: 156px;
    /* Card's .acc pulls 6px into the padding (built for icon buttons); keep the control flush with the body */
    margin-right: 6px;
  }
  .chart {
    margin-top: var(--sp-3);
    min-height: 172px;
    transition: opacity 200ms;
  }
  .chart.dim {
    opacity: 0.45;
  }
  .readout {
    margin-top: var(--sp-3);
    font-size: var(--fs-footnote);
    animation: ao-fade-in 120ms var(--ease-out);
  }
  .rwhen {
    display: flex;
    gap: var(--sp-2);
    margin-bottom: 6px;
    font-weight: var(--w-semibold);
  }
  .rgrid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px var(--sp-3);
  }
  .rcell {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    color: var(--label-2);
  }
  .rk {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rv {
    margin-left: auto;
    font-weight: var(--w-semibold);
    color: var(--label);
    white-space: nowrap;
  }
  .rcell.on .rk {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1) var(--sp-4);
    margin-top: var(--sp-3);
    font-size: var(--fs-footnote);
  }
  .lg {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .keys {
    margin-left: auto;
    gap: 5px;
  }
  .lgname {
    font-weight: var(--w-semibold);
    margin-right: 2px;
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }
  .dash {
    width: 14px;
    height: 0;
    border-top: 1.5px dashed var(--c);
  }
  .band {
    width: 10px;
    height: 10px;
    border-radius: 3px;
    background: var(--c);
    opacity: 0.35;
  }
  .keys .dash + span,
  .keys .band + span {
    margin-right: 4px;
  }
</style>
