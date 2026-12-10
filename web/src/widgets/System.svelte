<!--
  System at a glance: three rings (CPU, GPU, memory) with live numbers, temps and throughput.
  medium — rings + footer.  large — adds ~3 min trend lines per ring and a per-core load strip.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Ring from '$lib/ui/Ring.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import Sparkline from '$lib/ui/Sparkline.svelte';
  import { duration, rate, temp } from '$lib/core/format';
  import type { SystemSample } from '$lib/types/system';
  import type { WidgetProps } from './index';
  import { trend } from './trend.svelte.js';

  let { size = 'medium' }: WidgetProps = $props();
  const large = $derived(size === 'large');

  const t = topic<SystemSample>('system');
  const s = $derived(t.value);
  const gpu = $derived(s?.gpu[0]);

  // large: shared rolling trend (seeded from /system/history once, then fed by the live topic)
  $effect(() => {
    if (large) trend.seed();
  });
  $effect(() => {
    if (large && s) trend.push(s);
  });
  const series = $derived(
    large
      ? { cpu: trend.series('cpu', 90), gpu: trend.series('gpu', 90), mem: trend.series('mem', 90) }
      : { cpu: [], gpu: [], mem: [] },
  );
  const cores = $derived(s?.cpu.per_core ?? []);

  // Busy is fine (a mining GPU sits at 97%); colour says whether it's *hot*, not whether it's working.
  const heat = (c: number | null | undefined) =>
    c == null ? 'var(--accent)' : c >= 90 ? 'var(--bad)' : c >= 80 ? 'var(--warn)' : 'var(--accent)';

  const rings = $derived(
    s
      ? [
          { key: 'cpu', label: 'CPU', value: s.cpu.usage, sub: temp(s.cpu.temp_c), color: heat(s.cpu.temp_c) },
          { key: 'gpu', label: 'GPU', value: gpu?.usage ?? null, sub: temp(gpu?.temp_c), color: heat(gpu?.temp_c) },
          {
            key: 'mem',
            label: 'Memory',
            value: s.mem.percent,
            sub: `${(s.mem.used / 2 ** 30).toFixed(1)} GB`,
            color: s.mem.percent >= 95 ? 'var(--bad)' : s.mem.percent >= 85 ? 'var(--warn)' : 'var(--cool)',
          },
        ]
      : [],
  );
</script>

<Card title="System" icon="cpu" to="system" stale={t.stale} ai={{ topic: 'system', title: 'System', data: s }}>
  {#if s}
    <div class="rings">
      {#each rings as r (r.key)}
        <div class="cell">
          <Ring value={r.value == null ? null : r.value / 100} size={78} stroke={7} color={r.color} label="{r.label} usage">
            <span class="rv"><NumberRoll value={r.value == null ? null : Math.round(r.value)} class="ring-num" /><span class="unit">%</span></span>
          </Ring>
          <span class="name">{r.label}</span>
          <span class="sub num">{r.sub}</span>
        </div>
      {/each}
    </div>
    {#if large}
      <div class="trends">
        {#each rings as r (r.key)}
          {@const data = series[r.key as 'cpu' | 'gpu' | 'mem']}
          {#if r.value != null}
            <div class="tr">
              <span class="tl">{r.key === 'mem' ? 'Mem' : r.label}</span>
              <div class="tsp">
                {#if data.length > 1}<Sparkline {data} color={r.color} height={28} min={0} max={100} strokeWidth={1.75} label="{r.label} trend" />{/if}
              </div>
              <span class="tv num">{Math.round(r.value)}%</span>
            </div>
          {/if}
        {/each}
        {#if cores.length > 1}
          <div class="tr">
            <span class="tl">Cores</span>
            <div class="cores" role="img" aria-label="{cores.length} threads, busiest at {Math.round(Math.max(...cores))}%">
              {#each cores as c, i (i)}
                <span class="core"><span style="transform: scaleY({Math.max(0.04, Math.min(1, c / 100))})"></span></span>
              {/each}
            </div>
            <span class="tv num">{cores.length}</span>
          </div>
        {/if}
      </div>
    {/if}
    <div class="foot num">
      <span><Icon name="arrow-down" size={13} stroke={2.25} />{rate(s.net.rx_bps / 8)}</span>
      <span><Icon name="arrow-up" size={13} stroke={2.25} />{rate(s.net.tx_bps / 8)}</span>
      <span class="sp"></span>
      <span class="end">{large ? `Up ${duration(s.uptime_s, 2)}` : `${s.process_count} processes`}</span>
    </div>
  {:else}
    <div class="rings">
      {#each [0, 1, 2] as i (i)}
        <div class="cell"><Skeleton w={78} h={78} r="50%" /><Skeleton w={44} h={12} /></div>
      {/each}
    </div>
  {/if}
</Card>

<style>
  .rings {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--sp-2);
  }
  .cell {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
  }
  .cell :global(.ring-num) {
    font-size: 22px;
    font-weight: var(--w-semibold);
    letter-spacing: -0.03em;
    font-family: var(--font-rounded);
  }
  .rv {
    display: inline-flex;
    align-items: flex-start;
    padding-left: 6px;
  }
  .unit {
    font-size: 11px;
    font-weight: var(--w-semibold);
    color: var(--label-3);
    margin-left: 1px;
    align-self: flex-start;
    margin-top: 6px;
  }
  .name {
    margin-top: 8px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .sub {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .foot {
    display: flex;
    gap: var(--sp-4);
    margin-top: var(--sp-4);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .foot span {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    white-space: nowrap;
  }
  .foot .end {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sp {
    flex: 1;
  }
  .trends {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: var(--sp-4);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
  }
  .tr {
    display: grid;
    grid-template-columns: 44px 1fr 40px;
    align-items: center;
    gap: var(--sp-3);
    min-height: 30px;
  }
  .tl {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .tsp {
    height: 28px;
    min-width: 0;
  }
  .tv {
    text-align: right;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .cores {
    display: flex;
    align-items: stretch;
    gap: 2px;
    height: 24px;
    min-width: 0;
  }
  .core {
    flex: 1;
    position: relative;
    border-radius: 2px;
    background: var(--track);
    overflow: hidden;
  }
  .core span {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: var(--accent);
    transform-origin: bottom;
    transition: transform 600ms var(--ease-out);
  }
</style>
