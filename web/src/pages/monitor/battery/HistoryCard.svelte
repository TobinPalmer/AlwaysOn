<!--
  Battery history card: 24 h / 7 d from GET /system/history, level or power, with charging /
  on-battery shading, the charge limit as a labelled band edge, a header that answers "when will it
  be full?" / "how long has it been on battery?", and time-in-state totals underneath.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Button from '$lib/ui/Button.svelte';
  import BatteryChart from './BatteryChart.svelte';
  import { LiveHistory } from '../history.svelte.js';
  import { pref } from '../util';
  import { batteryStretchStart, classify, hm, segments, startOfToday, totals, withBattery, type BState } from './analysis';
  import type { BatteryInfo, SystemSample } from '$lib/types/system';

  interface Props {
    b: BatteryInfo | null | undefined;
    sample: SystemSample | undefined;
    limit: number | null;
    /** charge target while charging (100 during "charge to 100% once") */
    target: number;
  }
  let { b, sample, limit, target }: Props = $props();

  type Range = '24h' | '7d';
  const DAY = 86400e3;
  const WIN: Record<Range, number> = { '24h': DAY, '7d': 7 * DAY };
  const hists: Record<Range, LiveHistory> = { '24h': new LiveHistory(DAY, 288), '7d': new LiveHistory(7 * DAY, 336) };

  const rangePref = pref<Range>('battery.range', '24h');
  const metricPref = pref<'level' | 'power'>('battery.metric', 'level');
  let range = $state<Range>(rangePref.get() === '7d' ? '7d' : '24h');
  let metric = $state<'level' | 'power'>(metricPref.get() === 'power' ? 'power' : 'level');
  const hist = $derived(hists[range]);

  $effect(() => {
    const h = hists[range];
    if (!h.loaded && !h.loading) h.load();
  });
  $effect(() => {
    if (!sample) return;
    for (const h of Object.values(hists)) if (h.loaded) h.push(sample);
  });

  export function reload() {
    for (const h of Object.values(hists)) if (h.loaded) h.load();
  }

  // live state for the newest interval (more reliable than the slope)
  const live = $derived.by((): BState | null => {
    if (!b) return null;
    if (!b.plugged) return 'battery';
    return b.state === 'charging' ? 'charging' : 'ac';
  });

  const now = $derived(sample?.ts ?? Date.now());
  const pts = $derived(withBattery(hist.points));
  const states = $derived(classify(pts, live));
  const segs = $derived(segments(pts, states));
  const from = $derived(now - WIN[range]);
  const t = $derived(totals(segs, from));
  const today = $derived(totals(segs, startOfToday(now)));
  const span = $derived(pts.length > 1 ? pts.at(-1)!.ts - pts[0].ts : 0);
  const short = $derived(range === '7d' && hist.loaded && pts.length > 1 && span < 2 * DAY);

  const meta = $derived.by(() => {
    if (!b) return undefined;
    if (b.state === 'charging' && b.time_to_full_s) return `${target >= 100 ? 'Full' : `${target}%`} in ${hm(b.time_to_full_s * 1000)}`;
    if (!b.plugged) {
      const start = batteryStretchStart(segs);
      if (start) return `${hm(now - start)} on battery`;
      return b.time_to_empty_s ? `${hm(b.time_to_empty_s * 1000)} left` : 'On battery';
    }
    // from the same sessions the chart and the totals row show, over the selected range
    if (t.battery < 60e3) return range === '7d' ? 'On AC all week' : 'On AC all day';
    const when = range === '7d' ? 'this week' : today.battery >= t.battery - 60e3 ? 'today' : 'in 24 h';
    return `${hm(t.battery)} on battery ${when}`;
  });

  const title = $derived(range === '24h' ? 'Last 24 hours' : 'Last 7 days');

  function setRange(v: Range) {
    rangePref.set(v);
  }
  function setMetric(v: 'level' | 'power') {
    metricPref.set(v);
  }
</script>

<Card {title} icon="chart" {meta}>
  <div class="ctl">
    <Segmented
      options={[
        { value: '24h', label: '24 h' },
        { value: '7d', label: '7 d' },
      ]}
      bind:value={range}
      onchange={setRange}
      size="sm"
      label="History range"
    />
    <Segmented
      options={[
        { value: 'level', label: 'Level' },
        { value: 'power', label: 'Power' },
      ]}
      bind:value={metric}
      onchange={setMetric}
      size="sm"
      label="History metric"
    />
  </div>
  <div class="chart">
    {#if !hist.loaded && pts.length < 2}
      <Skeleton h="176px" r="12px" />
    {:else if hist.failed && pts.length < 2}
      <div class="state">
        <EmptyState compact icon="warning" title="Couldn't load history" body="Your PC didn't send its battery history." />
        <Button variant="tinted" size="sm" onclick={() => hist.load()}>Try again</Button>
      </div>
    {:else if pts.length < 2}
      <EmptyState compact icon="chart" title="Collecting samples" body="The chart fills in over the next few minutes." />
    {:else}
      <BatteryChart {pts} {states} {segs} {metric} {limit} {from} to={now} {range} />
    {/if}
  </div>
  {#if pts.length > 1}
    <dl class="stats">
      <div>
        <dt><i style="background:var(--good)"></i>Charging</dt>
        <dd class="num">{hm(t.charging)}</dd>
      </div>
      <div>
        <dt><i style="background:var(--warn)"></i>On battery</dt>
        <dd class="num">{#if t.unplugs > 0}<span class="sub">{t.unplugs} {t.unplugs === 1 ? 'session' : 'sessions'}&nbsp;·</span>{/if}{hm(t.battery)}</dd>
      </div>
      <div>
        <dt><i style="background:var(--label-3);opacity:.5"></i>On AC</dt>
        <dd class="num">{hm(t.ac)}</dd>
      </div>
    </dl>
    {#if short}
      <p class="note">Your PC keeps about {Math.max(1, Math.round(span / 3600e3))} hours of battery history, so earlier days are empty.</p>
    {:else if t.unplugs > 1 && t.longest > 10 * 60e3}
      <p class="note">Longest stretch on battery: {hm(t.longest)}.</p>
    {/if}
  {/if}
</Card>

<style>
  .ctl {
    display: flex;
    gap: var(--sp-2);
  }
  .ctl > :global(*) {
    flex: 1;
  }
  .chart {
    margin-top: var(--sp-3);
    min-height: 176px;
  }
  .state {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-2);
  }
  .stats {
    display: grid;
    grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.4fr) minmax(0, 0.8fr);
    gap: var(--sp-2);
    margin: var(--sp-3) 0 0;
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
  }
  .stats div {
    min-width: 0;
  }
  .stats dt {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    font-weight: 500;
    white-space: nowrap;
  }
  .stats i {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
  }
  .stats dd {
    margin: 2px 0 0;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    white-space: nowrap;
  }
  .sub {
    margin-right: 0.3em;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    font-weight: 500;
  }
  .note {
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.4;
  }
</style>
