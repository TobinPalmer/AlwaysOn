<!--
  System at a glance: three rings (CPU, GPU, memory) with live numbers, temps and throughput.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Ring from '$lib/ui/Ring.svelte';
  import NumberRoll from '$lib/ui/NumberRoll.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { topic } from '$lib/core/live.svelte';
  import { rate, temp } from '$lib/core/format';
  import type { SystemSample } from '$lib/types/system';

  const t = topic<SystemSample>('system');
  const s = $derived(t.value);
  const gpu = $derived(s?.gpu[0]);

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
    <div class="foot num">
      <span><Icon name="arrow-down" size={13} stroke={2.25} />{rate(s.net.rx_bps / 8)}</span>
      <span><Icon name="arrow-up" size={13} stroke={2.25} />{rate(s.net.tx_bps / 8)}</span>
      <span class="sp"></span>
      <span>{s.process_count} processes</span>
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
  }
  .sp {
    flex: 1;
  }
</style>
