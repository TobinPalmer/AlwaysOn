<!--
  Hashrate chart (home + History). Renders through MinerChart so every miner chart shares the
  same axis rules: uniform y precision with the unit on the top tick, calendar x ticks with day
  context, grey hatched "Paused" spans (gaps, not cliffs to 0), tappable warn drop bands and an
  optional shared scrub crosshair.

  Backward compatible: <HashChart {values} {times} {unit} {bands} {height} /> still works.
  · values   raw H/s per point (0 = not mining → paused gap, unless the point is inside a band)
  · bands    Band[] (f0/f1 as 0..1 fractions of the points index range, e.g. from anomalies)
  · onband   (band, i) => void — makes the bands tappable (≥ 44 px hit areas)
  · scrub    bindable 0..1 fraction of the time domain; bind the same $state on stacked charts
  · paused   explicit paused regions; default: derived from values ≤ 0 outside bands
  · tail     {t, label}: the miner isn't mining now — hatch from t to Now with that caption
             ("On hold since 2:14 PM"), replacing any derived region it overlaps
-->
<script lang="ts">
  import type { Series } from '$lib/ui/AreaChart.svelte';
  import MinerChart, { type ChartBand, type ChartSeries, type RefLine, type XRegion } from './MinerChart.svelte';
  import { bucketize, bucketValues, fracOf, regionsOf } from './chartdata';
  import { unitScale, type Band } from './shared';

  interface Props {
    values: number[];
    times: number[];
    unit: string;
    color?: string;
    height?: number;
    bands?: Band[];
    avg?: boolean;
    label?: string;
    /** legacy: extra overlay series (raw H/s, same length as values) */
    extra?: Series[];
    onband?: (b: Band, i: number) => void;
    scrub?: number | null;
    paused?: XRegion[];
    pausedLabel?: string;
    /** bucket the series down to at most this many points */
    points?: number;
    /** shared y-label gutter (bind the same $state on stacked charts) */
    gutter?: number;
    /** spoken value while scrubbed (e.g. a combined readout of stacked charts) */
    readout?: string | null;
    /** not mining now: hatch from `t` to the right edge, captioned `label` */
    tail?: { t: number; label: string; tone?: string } | null;
    /** event ticks along the bottom (e.g. crash times), ms timestamps */
    marks?: number[];
    markColor?: string;
  }

  let {
    values,
    times,
    unit,
    color = 'var(--good)',
    height = 168,
    bands = [],
    avg = true,
    label = 'Hashrate',
    extra = [],
    onband,
    scrub = $bindable(null),
    paused,
    pausedLabel = 'Paused',
    points = 180,
    gutter = $bindable(),
    readout = null,
    tail = null,
    marks = [],
    markColor = 'var(--bad)',
  }: Props = $props();

  const scale = $derived(unitScale(unit));
  const n = $derived(values.length);
  // band membership per raw index (bands are index fractions)
  const inBand = $derived.by(() => {
    const m = new Uint8Array(n);
    if (n < 2) return m;
    for (const b of bands) {
      const a = Math.max(0, Math.floor(b.f0 * (n - 1)));
      const z = Math.min(n - 1, Math.ceil(b.f1 * (n - 1)));
      for (let i = a; i <= z; i++) m[i] = 1;
    }
    return m;
  });
  const on = (i: number) => values[i] > 0 || inBand[i] === 1;

  const bs = $derived(bucketize(times, on, points));
  const ts = $derived(bs.map((b) => b.t));
  const hv = $derived(bucketValues(bs, (i) => values[i] / scale, on));
  const mean = $derived.by(() => {
    let s = 0;
    let k = 0;
    for (const v of hv)
      if (v != null && v > 0) {
        s += v;
        k++;
      }
    return k ? s / k : 0;
  });
  const baseRegions = $derived(
    paused ??
      regionsOf(
        bs.map((b) => !b.on),
        ts,
        pausedLabel,
      ),
  );
  // the "since" region always shows as a sliver at least (history may lag the state by a sample)
  const regions = $derived.by<XRegion[]>(() => {
    if (!tail || ts.length < 2) return baseRegions;
    const f0 = Math.min(fracOf(ts, tail.t), 0.97);
    return [...baseRegions.filter((r) => r.f1 < f0), ...baseRegions.filter((r) => r.f0 < f0 && r.f1 >= f0).map((r) => ({ ...r, f1: f0 })), { f0, f1: 1, label: tail.label, edge: true, tone: tail.tone }];
  });
  const cmarks = $derived(ts.length > 1 ? marks.filter((t) => t >= ts[0] && t <= ts[ts.length - 1] + 60e3).map((t) => ({ f: fracOf(ts, t), color: markColor })) : []);

  const series = $derived<ChartSeries[]>([
    { values: hv, color, label, fill: true, width: 2 },
    ...extra.map((e) => ({
      values: bucketValues(bs, (i) => (e.values[i] ?? 0) / scale, on),
      color: e.color,
      label: e.label ?? '',
      fill: false,
      dashed: e.dashed,
      width: 1.5,
    })),
  ]);
  const refs = $derived<RefLine[]>(avg && mean > 0 ? [{ value: mean, color: 'var(--label-3)', label: 'Average', dashed: true }] : []);
  const cbands = $derived<ChartBand[]>(bands.map((b) => ({ f0: b.f0, f1: b.f1, tone: b.tone, label: b.label })));
  const fmt = (v: number) => `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${unit}`;
</script>

<MinerChart
  {series}
  times={ts}
  {height}
  min={0}
  {unit}
  format={fmt}
  {refs}
  paused={regions}
  bands={cbands}
  marks={cmarks}
  onband={onband ? (_b, i) => onband(bands[i], i) : undefined}
  bind:scrub
  bind:gutter
  {readout}
  {label}
/>
