<!--
  24-hour battery history + drain forecast for one Bluetooth device.
  Pods mode charts Left (accent, filled) / Right (contrasting hue, dashed) / Case (thin, grey) with a
  legend; the forecast headline says when the lowest bud runs out ("Right bud runs out around 2:09 AM",
  with "3h 35m left" beneath) and the streamed AI footnote only adds advice. The x-axis reads "24h ago"
  … "Now" so it never changes width with the time of day. Drag across the chart to inspect any
  point (AreaChart's scrub callout). Device mode charts the single `percent` series. A chart-shaped
  skeleton holds the space while loading. Fetches GET /bluetooth/battery/history?address= itself.
    <BatteryHistory address={a} mode="pods" live={{ left: 64, right: 61, case: 52 }} threshold={20} ai />
-->
<script lang="ts" module>
  // one AI forecast per few minutes per device is plenty
  const aiCache = new Map<string, { text: string; at: number }>();
</script>

<script lang="ts">
  import AreaChart from '$lib/ui/AreaChart.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { ask } from '$lib/core/ai';
  import { settings } from '$lib/core/settings.svelte.js';
  import { drainRate, remaining, type Side } from './device';
  import type { BatteryHistory, HistoryPoint } from './types';

  interface Props {
    address: string;
    mode: 'pods' | 'device';
    /** current live values (the forecast starts from these, not the last history point) */
    live: { left?: number | null; right?: number | null; case?: number | null; percent?: number | null };
    /** low-battery alert threshold, drawn as a shaded band */
    threshold?: number | null;
    /** device name for copy ("Mouse will last…") */
    name?: string;
    ai?: boolean;
    height?: number;
    /** the agent doesn't serve battery history (404/501) — the parent hides the section */
    onunsupported?: () => void;
  }
  let { address, mode, live, threshold = null, name = 'Battery', ai = false, height = 120, onunsupported }: Props = $props();

  let points = $state<HistoryPoint[] | null>(null);
  let error = $state<string | null>(null);

  async function load() {
    error = null;
    try {
      const r = await api.get<BatteryHistory>('/bluetooth/battery/history', { query: { address } });
      points = r.points ?? [];
    } catch (e) {
      if (e instanceof ApiError && (e.unsupported || e.status === 404 || e.status === 501)) {
        error = 'Battery history isn’t available from this PC yet.';
        onunsupported?.();
        return;
      }
      error = e instanceof ApiError && e.offline ? 'Can’t reach your PC.' : 'Couldn’t load battery history.';
    }
  }
  $effect(() => {
    void address;
    points = null;
    load();
    const id = setInterval(load, 5 * 60_000);
    return () => clearInterval(id);
  });

  // Left is the accent; Right takes a clearly different hue (amber), or sky blue when the accent is
  // itself warm, so the two buds never read as one line.
  const rightColor = $derived(['amber', 'orange', 'red', 'pink'].includes(settings.current.accent) ? 'var(--cool)' : 'var(--warn)');

  // carry values forward over gaps (pods) / drop empty points (devices)
  const series = $derived.by(() => {
    if (!points) return null;
    const pick = (side: Side) => {
      let last: number | null = null;
      return points!.map((p) => (last = p[side] ?? last)).map((v) => v ?? 0);
    };
    if (mode === 'pods') {
      if (points.length < 2) return null;
      return {
        ts: points.map((p) => p.ts),
        lines: [
          { values: pick('left'), color: 'var(--accent)', label: 'Left' },
          { values: pick('right'), color: rightColor, label: 'Right', fill: false, dashed: true },
          { values: pick('case'), color: 'var(--label-3)', label: 'Case', fill: false },
        ],
      };
    }
    const pts = points.filter((p) => p.percent != null);
    if (pts.length < 3) return null;
    return { ts: pts.map((p) => p.ts), lines: [{ values: pts.map((p) => p.percent as number), color: 'var(--good)', label: 'Battery' }] };
  });

  type Forecast = { who: string; hours: number; side: Side } | { idle: string } | null;
  const forecast = $derived.by<Forecast>(() => {
    if (!points) return null;
    if (mode === 'pods') {
      const cand = (['left', 'right'] as const)
        .map((s) => {
          const rate = drainRate(points!, s);
          const now = live[s];
          return rate && now != null ? { side: s as Side, who: s === 'left' ? 'Left bud' : 'Right bud', hours: now / rate } : null;
        })
        .filter((x) => x != null);
      if (!cand.length) return { idle: live.left === 100 && live.right === 100 ? 'Both buds are fully charged.' : 'Not enough listening yet to forecast.' };
      return cand.sort((a, b) => a.hours - b.hours)[0];
    }
    const rate = drainRate(points, 'percent', 0.05);
    if (!rate || live.percent == null) return { idle: 'Battery is holding steady.' };
    return { side: 'percent', who: name, hours: live.percent / rate };
  });

  // ------------------------------------------------------------------ AI line
  let aiText = $state('');
  let aiBusy = $state(false);
  const aiKey = $derived(forecast && 'hours' in forecast ? `${address}:${forecast.side}:${Math.round(forecast.hours * 4)}` : '');
  $effect(() => {
    if (!ai || !aiKey || !forecast || !('hours' in forecast)) return;
    const hit = aiCache.get(aiKey);
    if (hit && Date.now() - hit.at < 10 * 60_000) {
      aiText = hit.text;
      return;
    }
    const f = forecast;
    const key = aiKey;
    const ctl = new AbortController();
    (async () => {
      aiBusy = true;
      aiText = '';
      let out = '';
      try {
        const q = 'The forecast of when my AirPods run out is already on screen. In one short sentence, give one practical tip to keep listening — do not repeat the time. No preamble.';
        const data = { advice: true, bud: f.side, hours: Math.round(f.hours * 100) / 100, left: live.left, right: live.right, case: live.case, threshold };
        for await (const piece of ask(q, { topic: 'bluetooth.battery', title: 'AirPods battery', data }, ctl.signal)) {
          out += piece;
          aiText = out;
        }
        aiCache.set(key, { text: out.trim(), at: Date.now() });
      } catch {
        /* the AI line is optional — the deterministic forecast above already covers it */
      } finally {
        if (!ctl.signal.aborted) aiBusy = false;
      }
    })();
    return () => ctl.abort();
  });

  /** "**bold** text" → segments (no HTML injection) */
  const segs = (s: string) => s.split('**').map((t, i) => ({ t, b: i % 2 === 1 }));

  // ------------------------------------------------------------------ axis labels
  const hourFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric' });
  const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
  const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
  const longDayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
  const midnight = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  /** when the forecast hits empty: "2:09 AM" (within ~18 h), "Friday 3 PM" (this week), else "Friday" */
  function untilLabel(hours: number): string {
    const at = Date.now() + hours * 3_600_000;
    if (hours < 18) return timeFmt.format(at);
    if (hours < 6 * 24) return `${longDayFmt.format(at)} ${hourFmt.format(Math.round(at / 3_600_000) * 3_600_000)}`;
    return longDayFmt.format(at);
  }
  /** relative window start, stable at any render time: "24h ago" (or "6h ago" for a short history) */
  function startLabel(ts: number[]): string {
    const h = Math.max(1, Math.round((Date.now() - ts[0]) / 3_600_000));
    return `${h}h ago`;
  }
  /** axis: "24h ago" … "Now" (right-aligned by AreaChart); scrubbing: "Yesterday 9:45 PM" · "2:15 PM" */
  function whenLabel(i: number, n: number, ts: number[]): string {
    if (i >= n - 1) return 'Now';
    if (i === 0) return startLabel(ts);
    const at = ts[Math.min(i, ts.length - 1)];
    const days = Math.round((midnight(Date.now()) - midnight(at)) / 86_400_000);
    const time = new Date(at).getMinutes() === 0 ? hourFmt.format(at) : timeFmt.format(at);
    return days <= 0 ? time : `${days === 1 ? 'Yesterday' : dayFmt.format(at)} ${time}`;
  }

  // the alert band's caption, drawn as HTML so it can use --label-2 (AreaChart paints labels in the band colour)
  const PAD_TOP = 6;
  const PAD_BOTTOM = 18; // AreaChart's x-label gutter
  const bandTop = $derived(threshold ? PAD_TOP + (height - PAD_TOP - PAD_BOTTOM) * (1 - threshold / 100) : 0);
</script>

<div class="hist">
  {#if error}
    <div class="err">
      <Icon name="warning" size={16} />
      <span>{error}</span>
      <Button size="sm" variant="gray" label="Retry" onclick={load} />
    </div>
  {:else if !points}
    <div class="skel" aria-busy="true" aria-label="Loading battery history">
      <Skeleton w="72%" h="18px" />
      <div class="skel-chart" style="height:{height}px">
        <svg viewBox="0 0 300 100" preserveAspectRatio="none" aria-hidden="true">
          <path class="sk-area" d="M0 18 L60 18 L80 58 L95 22 L130 62 L150 20 L205 20 L300 70 L300 100 L0 100 Z" />
          <path class="sk-line" d="M0 18 L60 18 L80 58 L95 22 L130 62 L150 20 L205 20 L300 70" />
        </svg>
        <span class="grid g1"></span><span class="grid g2"></span><span class="grid g3"></span>
      </div>
      {#if mode === 'pods'}
        <div class="legend"><Skeleton w="44px" h="10px" /><Skeleton w="48px" h="10px" /><Skeleton w="44px" h="10px" /></div>
      {/if}
    </div>
  {:else}
    {#if forecast}
      <p class="forecast">
        {#if 'hours' in forecast}
          <Icon name="clock" size={18} />
          <span class="fc-text">
            <span class="fc-head"><strong>{forecast.who}</strong> runs out around <strong class="nw">{untilLabel(forecast.hours)}</strong></span>
            <span class="fc-sub">{remaining(forecast.hours)} left</span>
          </span>
        {:else}
          <Icon name="check-circle" size={18} />
          <span>{forecast.idle}</span>
        {/if}
      </p>
    {/if}
    {#if series}
      {@const ts = series.ts}
      <div class="chart">
        <AreaChart
          series={series.lines}
          {height}
          max={100}
          min={0}
          format={(v) => `${Math.round(v)}%`}
          xLabel={(i, n) => whenLabel(i, n, ts)}
          bands={threshold ? [{ from: 0, to: threshold, color: 'var(--bad)' }] : []}
          label="{name} battery, last 24 hours"
        />
        {#if threshold}
          <span class="band-cap" style="top:{bandTop + 3}px" aria-hidden="true">Alert · {threshold}%</span>
        {/if}
      </div>
      {#if mode === 'pods'}
        <div class="legend">
          <span aria-hidden="true"><i style="background:var(--accent)"></i>Left</span>
          <span aria-hidden="true"><i class="dash" style="--c:{rightColor}"></i>Right</span>
          <span aria-hidden="true"><i style="background:var(--label-3)"></i>Case</span>
          <span class="scrub-hint"><Icon name="hand" size={12} stroke={2} />Drag to inspect</span>
        </div>
      {:else}
        <div class="legend"><span class="scrub-hint"><Icon name="hand" size={12} stroke={2} />Drag across the chart to inspect</span></div>
      {/if}
    {:else}
      <p class="none">No battery readings in the last 24 hours.</p>
    {/if}
    {#if ai && aiText}
      <!-- streamed straight into one footnote line; nothing shows until the first words arrive -->
      <p class="ai" aria-live="polite">
        <span class="spark"><Icon name="sparkle" size={12} stroke={2.2} /></span>{#each segs(aiText.trim()) as s, i (i)}{#if s.b}<strong>{s.t}</strong>{:else}{s.t}{/if}{/each}{#if aiBusy}<span class="caret" aria-hidden="true"></span>{/if}
      </p>
    {/if}
  {/if}
</div>

<style>
  .hist {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .skel {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .forecast {
    margin: 0;
    display: flex;
    align-items: flex-start;
    gap: var(--sp-2);
    font-size: var(--fs-body);
    line-height: 1.3;
    color: var(--label-2);
  }
  .forecast :global(svg) {
    flex: none;
    margin-top: 1px;
    color: var(--label-2);
  }
  .forecast strong {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .fc-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .fc-sub {
    font-size: var(--fs-subhead);
    font-variant-numeric: tabular-nums;
    color: var(--label-2);
  }
  .nw {
    white-space: nowrap;
  }
  .legend {
    display: flex;
    gap: var(--sp-4);
    font-size: var(--fs-caption1);
    color: var(--label-2);
  }
  .legend span {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .legend i {
    width: 10px;
    height: 3px;
    border-radius: 2px;
  }
  .legend i.dash {
    width: 12px;
    background: repeating-linear-gradient(90deg, var(--c) 0 4px, transparent 4px 7px);
  }
  .legend .scrub-hint {
    margin-left: auto;
    gap: 4px;
    color: var(--label-3);
  }
  .chart {
    position: relative;
  }
  .band-cap {
    position: absolute;
    left: 4px;
    font-size: 10px;
    font-weight: var(--w-semibold);
    line-height: 12px;
    color: var(--label-2);
    pointer-events: none;
  }
  .skel-chart {
    position: relative;
    overflow: hidden;
    margin-right: 32px; /* the y-axis gutter */
  }
  .skel-chart svg {
    position: absolute;
    inset: 6px 0 18px;
    width: 100%;
    height: calc(100% - 24px);
    animation: sk-pulse 1.4s ease-in-out infinite alternate;
  }
  .sk-area {
    fill: var(--skeleton);
    opacity: 0.55;
  }
  .sk-line {
    fill: none;
    stroke: var(--skeleton-hi);
    stroke-width: 2.5;
    vector-effect: non-scaling-stroke;
    stroke-linejoin: round;
  }
  .grid {
    position: absolute;
    left: 0;
    right: 0;
    border-top: 1px dashed var(--separator);
  }
  .g1 {
    top: 6px;
  }
  .g2 {
    top: calc(6px + (100% - 24px) / 2);
  }
  .g3 {
    bottom: 18px;
  }
  @keyframes sk-pulse {
    from {
      opacity: 0.55;
    }
    to {
      opacity: 1;
    }
  }
  :global([data-motion='reduce']) .skel-chart svg {
    animation: none;
  }
  .ai {
    margin: 0;
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-2);
    animation: ai-in var(--dur-ui) var(--ease-out) both;
  }
  .ai strong {
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .spark {
    display: inline-flex;
    vertical-align: -1px;
    margin-right: 5px;
    color: var(--accent);
  }
  .caret {
    display: inline-block;
    width: 6px;
    height: 6px;
    margin-left: 3px;
    border-radius: 50%;
    background: var(--accent);
    vertical-align: 1px;
    animation: sk-pulse 0.6s ease-in-out infinite alternate;
  }
  @keyframes ai-in {
    from {
      opacity: 0;
    }
  }
  :global([data-motion='reduce']) .ai,
  :global([data-motion='reduce']) .caret {
    animation: none;
  }
  .none,
  .err {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .err {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    color: var(--label-2);
  }
  .err span {
    flex: 1;
  }
</style>
