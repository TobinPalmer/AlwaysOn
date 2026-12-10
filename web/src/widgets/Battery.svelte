<!--
  Battery: percentage, a bar that fills (with the charge-limit tick) and the charge state.
  small  — half column square.
  medium — full width; adds time left / full in, the charge limit (or health) and power draw.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { duration } from '$lib/core/format';
  import type { PerfState, SystemSample } from '$lib/types/system';
  import type { WidgetProps } from './index';

  let { size = 'small' }: WidgetProps = $props();
  const small = $derived(size === 'small');

  const sys = topic<SystemSample>('system');
  const perf = topic<PerfState>('perf');
  const b = $derived(sys.value?.battery ?? null);
  const limit = $derived(perf.value?.charge_limit ?? null);
  const limitSupported = $derived(!!perf.value?.charge_limit_supported);

  const tone = $derived(!b ? 'good' : b.state === 'charging' || b.plugged ? 'good' : b.percent <= 10 ? 'bad' : b.percent <= 20 ? 'warn' : 'good');
  const held = $derived(!!b && b.plugged && !!limit && b.percent >= limit - 1 && b.state !== 'charging');
  const sub = $derived.by(() => {
    if (!b) return '';
    if (b.state === 'charging') return b.time_to_full_s ? `Full in ${duration(b.time_to_full_s, 1)}` : 'Charging';
    if (held) return `Held at ${limit}%`;
    if (b.plugged) return b.state === 'full' ? 'Fully charged' : 'Plugged in';
    return b.time_to_empty_s ? `${duration(b.time_to_empty_s, 1)} left` : 'On battery';
  });
  /** Medium status line: words only (the time lives in the stats row). */
  const status = $derived.by(() => {
    if (!b) return '';
    if (b.state === 'charging') return 'Charging';
    if (held) return 'Holding charge';
    if (b.plugged) return b.state === 'full' ? 'Fully charged' : 'Plugged in';
    return b.percent <= 10 ? 'Battery critically low' : b.percent <= 20 ? 'Battery low' : 'On battery';
  });

  type Stat = { label: string; value: string; tone?: string };
  const stats = $derived.by((): Stat[] => {
    if (!b) return [];
    const out: Stat[] = [];
    if (b.state === 'charging') out.push({ label: 'Full in', value: b.time_to_full_s ? duration(b.time_to_full_s, 1) : '—' });
    else if (!b.plugged) out.push({ label: 'Time left', value: b.time_to_empty_s ? duration(b.time_to_empty_s, 1) : '—', tone: tone === 'good' ? undefined : tone });
    if (limitSupported && limit) out.push({ label: 'Charge limit', value: `${limit}%` });
    // plugged in and not charging: health fills the slot the time would take
    if (b.health_pct != null && (out.length < 2 || (b.plugged && b.state !== 'charging'))) out.push({ label: 'Health', value: `${Math.round(b.health_pct)}%` });
    const w = b.power_w;
    out.push({ label: b.state === 'charging' ? 'Charging at' : 'Power', value: w == null ? '—' : w < 0.05 ? 'Idle' : `${w.toFixed(w < 10 ? 1 : 0)} W` });
    return out;
  });
</script>

<Card title="Battery" icon={b?.state === 'charging' ? 'battery-charging' : 'battery'} tint="good" to="battery" stale={sys.stale} class={small ? 'half' : ''}>
  {#if sys.value}
    {#if b}
      {#if small}
        <div class="big">
          <span class="metric pc"><NumberRoll value={Math.round(b.percent)} /><span class="u">%</span></span>
          {#if b.plugged}<span class="bolt"><Icon name="bolt" size={20} stroke={2} /></span>{/if}
        </div>
        <div class="cell tone-{tone}" aria-hidden="true"><span style="transform: scaleX({b.percent / 100})"></span>{#if limit}<i style="left: {limit}%"></i>{/if}</div>
        <span class="sub">{sub}</span>
      {:else}
        <div class="row">
          <span class="metric pc"><NumberRoll value={Math.round(b.percent)} /><span class="u">%</span></span>
          <span class="state tone-{tone}">
            {#if b.plugged}<Icon name="bolt" size={15} stroke={2.2} />{/if}
            {status}
          </span>
        </div>
        <div class="cell wide tone-{tone}" aria-hidden="true"><span style="transform: scaleX({b.percent / 100})"></span>{#if limit}<i style="left: {limit}%"></i>{/if}</div>
        <div class="stats">
          {#each stats as s (s.label)}
            <div class="stat">
              <span class="sl">{s.label}</span>
              <span class="sv metric" class:t-warn={s.tone === 'warn'} class:t-bad={s.tone === 'bad'}>{s.value}</span>
            </div>
          {/each}
        </div>
      {/if}
    {:else}
      <span class="sub" style="margin-top:auto">No battery — desktop power</span>
    {/if}
  {:else}
    <Skeleton lines={small ? 2 : 3} />
  {/if}
</Card>

<style>
  .big {
    margin-top: auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .pc {
    display: inline-flex;
    align-items: baseline;
    font-size: 40px;
    line-height: 1;
    font-weight: var(--w-regular);
    letter-spacing: -0.04em;
  }
  .u {
    font-size: 22px;
    color: var(--label-2);
    margin-left: 1px;
  }
  .bolt {
    color: var(--good);
  }
  .cell {
    position: relative;
    height: 8px;
    border-radius: 4px;
    background: var(--track);
    overflow: hidden;
    margin: var(--sp-3) 0 var(--sp-2);
  }
  .cell.wide {
    height: 10px;
    border-radius: 5px;
    margin: var(--sp-3) 0 var(--sp-3);
  }
  .cell span {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: var(--good);
    transform-origin: left;
    transition: transform 700ms var(--ease-out);
  }
  .tone-warn span {
    background: var(--warn);
  }
  .tone-bad span {
    background: var(--bad);
  }
  .cell i {
    position: absolute;
    top: 1px;
    bottom: 1px;
    width: 2px;
    margin-left: -1px;
    border-radius: 1px;
    background: var(--surface);
    opacity: 0.85;
  }
  .sub {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* medium */
  .row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--sp-3);
  }
  .state {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .state.tone-good :global(svg) {
    color: var(--good);
  }
  .state.tone-warn {
    color: var(--warn);
  }
  .state.tone-bad {
    color: var(--bad);
  }
  .stats {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
    border-top: 0.5px solid var(--separator);
    padding-top: var(--sp-3);
  }
  .stat {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    padding: 0 var(--sp-2);
  }
  .stat:first-child {
    padding-left: 0;
  }
  .stat + .stat {
    border-left: 0.5px solid var(--separator);
  }
  .sl {
    font-size: var(--fs-caption1, 12px);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sv {
    font-size: var(--fs-headline, 17px);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .t-warn {
    color: var(--warn);
  }
  .t-bad {
    color: var(--bad);
  }
</style>
