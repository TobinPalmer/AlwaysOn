<!--
  24-hour battery history + drain forecast for one Bluetooth device.
  Pods mode charts Left / Right / Case and adds a streamed one-line AI forecast; device mode charts
  the single `percent` series. Fetches GET /bluetooth/battery/history?address= itself.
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
  import { timeOfDay } from '$lib/core/format';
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
          { values: pick('right'), color: 'var(--cool)', label: 'Right', fill: false },
          { values: pick('case'), color: 'var(--label-3)', label: 'Case', fill: false, dashed: true },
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
  let aiError = $state(false);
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
      aiError = false;
      aiText = '';
      let out = '';
      try {
        const q = 'In one or two short sentences, when will my AirPods run out and what should I do? No preamble.';
        const data = { bud: f.side, hours: Math.round(f.hours * 100) / 100, left: live.left, right: live.right, case: live.case, threshold };
        for await (const piece of ask(q, { topic: 'bluetooth.battery', title: 'AirPods battery', data }, ctl.signal)) {
          out += piece;
          aiText = out;
        }
        aiCache.set(key, { text: out.trim(), at: Date.now() });
      } catch {
        if (!ctl.signal.aborted) aiError = true;
      } finally {
        if (!ctl.signal.aborted) aiBusy = false;
      }
    })();
    return () => ctl.abort();
  });

  /** "**bold** text" → segments (no HTML injection) */
  const segs = (s: string) => s.split('**').map((t, i) => ({ t, b: i % 2 === 1 }));
</script>

<div class="hist">
  {#if error}
    <div class="err">
      <Icon name="warning" size={16} />
      <span>{error}</span>
      <Button size="sm" variant="gray" label="Retry" onclick={load} />
    </div>
  {:else if !points}
    <div class="skel" aria-busy="true">
      <Skeleton w="70%" h="20px" />
      <Skeleton h="{height}px" r="12px" />
    </div>
  {:else}
    {#if forecast}
      <p class="forecast">
        {#if 'hours' in forecast}
          <Icon name="clock" size={18} />
          <span><strong>{forecast.who}</strong> will last about <strong>{remaining(forecast.hours)}</strong> at this rate</span>
        {:else}
          <Icon name="check-circle" size={18} />
          <span>{forecast.idle}</span>
        {/if}
      </p>
    {/if}
    {#if series}
      {@const ts = series.ts}
      <AreaChart
        series={series.lines}
        {height}
        max={100}
        min={0}
        format={(v) => `${Math.round(v)}%`}
        xLabel={(i, n) => (i >= n - 1 ? 'Now' : timeOfDay(ts[Math.min(i, ts.length - 1)]))}
        bands={threshold ? [{ from: 0, to: threshold, color: 'var(--bad)', label: `Alert · ${threshold}%` }] : []}
        label="{name} battery, last 24 hours"
      />
      {#if mode === 'pods'}
        <div class="legend" aria-hidden="true">
          <span><i style="background:var(--accent)"></i>Left</span>
          <span><i style="background:var(--cool)"></i>Right</span>
          <span><i class="dash"></i>Case</span>
        </div>
      {/if}
    {:else}
      <p class="none">No battery readings in the last 24 hours.</p>
    {/if}
    {#if ai && (aiText || aiBusy || aiError)}
      <p class="ai" class:busy={aiBusy && !aiText}>
        <span class="spark"><Icon name="sparkle" size={14} stroke={2} /></span>
        <span>
          {#if aiError}Couldn’t get an AI forecast right now.{:else if !aiText}Thinking…{:else}{#each segs(aiText) as s, i (i)}{#if s.b}<strong>{s.t}</strong>{:else}{s.t}{/if}{/each}{/if}
        </span>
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
    background: repeating-linear-gradient(90deg, var(--label-3) 0 3px, transparent 3px 5px);
  }
  .ai {
    margin: 0;
    display: flex;
    gap: var(--sp-2);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
    font-size: var(--fs-subhead);
    line-height: 1.4;
    color: var(--label);
  }
  .ai.busy {
    color: var(--label-3);
  }
  .ai strong {
    font-weight: var(--w-semibold);
  }
  .spark {
    flex: none;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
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
