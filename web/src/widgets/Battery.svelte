<!--
  Battery (half): percentage, a battery glyph that fills, and time remaining / charge state.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { topic } from '$lib/core/live.svelte';
  import { duration } from '$lib/core/format';
  import type { PerfState, SystemSample } from '$lib/types/system';

  const sys = topic<SystemSample>('system');
  const perf = topic<PerfState>('perf');
  const b = $derived(sys.value?.battery ?? null);
  const limit = $derived(perf.value?.charge_limit ?? null);

  const tone = $derived(!b ? 'good' : b.state === 'charging' || b.plugged ? 'good' : b.percent <= 10 ? 'bad' : b.percent <= 20 ? 'warn' : 'good');
  const sub = $derived.by(() => {
    if (!b) return '';
    if (b.state === 'charging') return b.time_to_full_s ? `Full in ${duration(b.time_to_full_s, 1)}` : 'Charging';
    if (b.plugged && limit && b.percent >= limit - 1) return `Held at ${limit}%`;
    if (b.plugged) return b.state === 'full' ? 'Fully charged' : 'Plugged in';
    return b.time_to_empty_s ? `${duration(b.time_to_empty_s, 1)} left` : 'On battery';
  });
</script>

<Card title="Battery" icon={b?.state === 'charging' ? 'battery-charging' : 'battery'} tint="good" to="battery" stale={sys.stale} class="half">
  {#if sys.value}
    {#if b}
      <div class="big">
        <span class="metric pc"><NumberRoll value={Math.round(b.percent)} /><span class="u">%</span></span>
        {#if b.plugged}<span class="bolt"><Icon name="bolt" size={20} stroke={2} /></span>{/if}
      </div>
      <div class="cell tone-{tone}" aria-hidden="true"><span style="transform: scaleX({b.percent / 100})"></span>{#if limit}<i style="left: {limit}%"></i>{/if}</div>
      <span class="sub">{sub}</span>
    {:else}
      <span class="sub" style="margin-top:auto">No battery — desktop power</span>
    {/if}
  {:else}
    <Skeleton lines={2} />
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
  .cell span {
    position: absolute;
    inset: 0;
    border-radius: 4px;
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
</style>
