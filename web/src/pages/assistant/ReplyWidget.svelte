<!--
  Inline live widget inside an assistant reply (`done.widgets`):
    {kind:'sparkline', metric:'gpu_temp', window_ms: 7200000}  → "GPU temp · last 2 h" chart with now / min / max,
                                                                  a "2h ago … now" axis and drag-to-scrub (value + haptic ticks)
    {kind:'processes', sort:'cpu', limit:5}                      → the busiest apps right now (live)
  The header (or the whole processes card) opens the full page (System / Processes). A failed
  history fetch says so and offers Retry; "No history" is only for a genuinely empty series.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import AreaChart from '$lib/ui/AreaChart.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { api } from '$lib/core/api';
  import { topic } from '$lib/core/live.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { nav } from '$lib/router/router.svelte.js';
  import type { HistPoint, SystemSample } from '$lib/types/system';
  import type { Widget } from './store.svelte.js';

  interface Props {
    w: Widget;
  }
  let { w }: Props = $props();

  type Metric = { label: string; unit: string; key: keyof HistPoint; color: string; digits?: number; scale?: number };
  const METRICS: Record<string, Metric> = {
    gpu_temp: { label: 'GPU temp', unit: '°C', key: 'gpu_temp', color: 'var(--warn)' },
    cpu_temp: { label: 'CPU temp', unit: '°C', key: 'cpu_temp', color: 'var(--warn)' },
    cpu: { label: 'CPU', unit: '%', key: 'cpu', color: 'var(--accent)' },
    gpu: { label: 'GPU load', unit: '%', key: 'gpu', color: 'var(--accent)' },
    mem: { label: 'Memory', unit: '%', key: 'mem', color: 'var(--accent)' },
    gpu_power: { label: 'GPU power', unit: ' W', key: 'gpu_power', color: 'var(--accent)' },
    battery: { label: 'Battery', unit: '%', key: 'battery', color: 'var(--good)' },
  };

  const metric = $derived(w.kind === 'sparkline' ? (METRICS[w.metric] ?? { label: w.metric, unit: '', key: w.metric as keyof HistPoint, color: 'var(--accent)' }) : null);
  const windowMs = $derived(w.kind === 'sparkline' ? (w.window_ms ?? 2 * 3600e3) : 0);
  const span = $derived(windowMs >= 3600e3 ? `${Math.round(windowMs / 3600e3)} h` : `${Math.round(windowMs / 60e3)} min`);

  let series = $state<number[] | null>(null);
  let failed = $state(false);
  let attempt = $state(0);

  $effect(() => {
    if (w.kind !== 'sparkline' || !metric) return;
    const key = metric.key;
    void attempt;
    let live = true;
    failed = false;
    series = null;
    api
      .get<{ points?: HistPoint[] }>('/system/history', { query: { points: 72, window_ms: windowMs } })
      .then((r) => {
        if (!live) return;
        series = (r.points ?? []).map((p) => p[key]).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      })
      .catch(() => live && (failed = true));
    return () => {
      live = false;
    };
  });

  const stats = $derived.by(() => {
    if (!series?.length) return null;
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of series) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    return { now: series[series.length - 1], lo, hi };
  });
  const fmt = (v: number) => `${Math.round(v)}${metric?.unit ?? ''}`;
  // y range hugs the data (temps live in 60–70, not 0–100) with a little headroom
  const yMin = $derived(stats ? Math.max(0, Math.floor(stats.lo - Math.max(2, (stats.hi - stats.lo) * 0.25))) : 0);
  const yMax = $derived(stats ? Math.ceil(stats.hi + Math.max(2, (stats.hi - stats.lo) * 0.25)) : 1);
  // point i of n → "now" / "18m ago" / "1h 12m ago" (axis ends + scrub readout)
  function when(i: number, n: number): string {
    const ms = ((n - 1 - i) / Math.max(1, n - 1)) * windowMs;
    const m = Math.round(ms / 60e3);
    if (m < 1) return 'now';
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    const r = m % 60;
    return r && h < 6 ? `${h}h ${r}m ago` : `${Math.round(m / 60)}h ago`;
  }
  function retry() {
    haptic('light');
    attempt++;
  }

  // processes: live from the `system` topic
  const sys = topic<SystemSample>('system');
  const procs = $derived(w.kind === 'processes' ? ((w.sort === 'mem' ? sys.value?.top?.mem : sys.value?.top?.cpu) ?? []).slice(0, Math.min(8, w.limit ?? 5)) : []);
  const gb = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : `${Math.round(b / 1024 ** 2)} MB`);
  const cpuPct = (v: number) => (v >= 10 ? Math.round(v).toString() : v.toFixed(1));
  // friendly names for the usual suspects (the agent reports image names: chrome, Code, vmmem…)
  const FRIENDLY: Record<string, string> = { chrome: 'Chrome', msedge: 'Edge', firefox: 'Firefox', code: 'VS Code', vmmem: 'WSL', vmmemwsl: 'WSL', discord: 'Discord', bzminer: 'BzMiner', dwm: 'Desktop Window Manager', explorer: 'File Explorer', msmpeng: 'Defender', spotify: 'Spotify', steam: 'Steam' };
  const appName = (n: string) => {
    const base = n.replace(/\.exe$/i, '');
    return FRIENDLY[base.toLowerCase()] ?? base;
  };

  function open() {
    haptic('tick');
    if (w.kind === 'processes') nav.push('processes', { sort: w.sort ?? 'cpu' });
    else nav.push('system');
  }
</script>

{#if w.kind === 'sparkline' && metric}
  <div class="wd spark" role="group" aria-label="{metric.label}, last {span}{stats ? `: now ${fmt(stats.now)}, low ${fmt(stats.lo)}, high ${fmt(stats.hi)}` : ''}">
    <button class="hd link" onclick={open} aria-label="{metric.label}, last {span}. Open System">
      <span class="ttl"><Icon name={metric.key.toString().includes('temp') ? 'thermometer' : 'activity'} size={14} stroke={2.2} />{metric.label} · last {span}</span>
      <Icon name="chevron-right" size={14} stroke={2.4} />
    </button>
    {#if failed}
      <div class="fail" role="alert">
        <span class="empty">Couldn’t load history</span>
        <button class="retry" onclick={retry}><Icon name="refresh" size={14} stroke={2.4} />Retry</button>
      </div>
    {:else if stats && series && series.length > 1}
      <div class="body">
        <span class="now num">{fmt(stats.now)}</span>
        <span class="range num"><span>Low {fmt(stats.lo)}</span><span>High {fmt(stats.hi)}</span></span>
      </div>
      <AreaChart
        series={[{ values: series, color: metric.color, label: metric.label }]}
        height={72}
        min={yMin}
        max={yMax}
        grid={false}
        format={fmt}
        xLabel={when}
        label="{metric.label} over the last {span}. Drag to read values"
      />
    {:else if series}
      <span class="empty">No history for this yet.</span>
    {:else}
      <div class="body"><Skeleton w="100%" h={72} r="8px" /></div>
    {/if}
  </div>
{:else if w.kind === 'processes'}
  <button class="wd procs" onclick={open} aria-label="{w.label ?? 'Busiest apps'}. Open Processes">
    <span class="hd">
      <span class="ttl"><Icon name="activity" size={14} stroke={2.2} />{w.label ?? (w.sort === 'mem' ? 'Most memory' : 'Busiest apps')} · now</span>
      <Icon name="chevron-right" size={14} stroke={2.4} />
    </span>
    {#if procs.length}
      <span class="tbl" role="table" aria-label="Processes">
        <span class="tr th" role="row"><span role="columnheader">App</span><span role="columnheader">CPU</span><span role="columnheader">Memory</span></span>
        {#each procs as p (p.pid)}
          <span class="tr" role="row">
            <span class="nm" role="cell">{appName(p.name)}</span>
            <span class="num" role="cell">{cpuPct(p.cpu)}%</span>
            <span class="num" role="cell">{gb(p.mem)}</span>
          </span>
        {/each}
      </span>
    {:else}
      <span class="body"><Skeleton w="100%" h={88} r="8px" /></span>
    {/if}
  </button>
{/if}

<style>
  .wd {
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: min(100%, 420px);
    margin-top: 12px;
    padding: 12px 14px;
    border-radius: 16px;
    background: var(--fill-3);
    color: var(--label);
    text-align: left;
    transition: transform var(--dur-press) var(--ease-out);
    animation: ao-rise-in var(--dur-spring-smooth) var(--spring-smooth) both;
  }
  button.wd:active {
    transform: scale(0.98);
  }
  .wd:focus-visible,
  .link:focus-visible,
  .retry:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  .spark {
    gap: 4px;
  }
  /* the header row is the "open System" target (44pt tall), the chart below scrubs */
  .link {
    min-height: 44px;
    margin: -12px -14px 0;
    padding: 0 14px;
    border-radius: 16px 16px 0 0;
    text-align: left;
    transition: opacity var(--dur-press) var(--ease-out);
  }
  .link:active {
    opacity: 0.6;
  }
  .fail {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 44px;
  }
  .retry {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 44px;
    padding: 0 4px 0 12px;
    color: var(--accent);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    transition: opacity var(--dur-press) var(--ease-out);
  }
  .retry:active {
    opacity: 0.5;
  }
  .hd {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    color: var(--label-3);
  }
  .ttl {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--label-2);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
  .body {
    display: flex;
    align-items: flex-end;
    gap: 12px;
    min-height: 28px;
  }
  .now {
    flex: none;
    font-size: var(--fs-title2);
    font-weight: var(--w-semibold);
    line-height: 1;
    padding-bottom: 2px;
    font-variant-numeric: tabular-nums;
  }
  .range {
    display: flex;
    flex: 1;
    justify-content: flex-end;
    gap: 12px;
    padding-bottom: 2px;
    color: var(--label-3);
    font-size: var(--fs-caption1);
    font-variant-numeric: tabular-nums;
  }
  .empty {
    color: var(--label-3);
    font-size: var(--fs-footnote);
  }
  .tbl {
    display: flex;
    flex-direction: column;
  }
  .tr {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 56px 72px;
    align-items: center;
    gap: 8px;
    min-height: 30px;
    font-size: var(--fs-subhead);
    font-variant-numeric: tabular-nums;
  }
  .tr + .tr {
    border-top: 0.5px solid var(--separator);
  }
  .tr > :not(:first-child) {
    text-align: right;
  }
  .th {
    min-height: 24px;
    color: var(--label-3);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
  }
  .nm {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  :global([data-motion='reduce']) .wd {
    animation: none;
  }
</style>
