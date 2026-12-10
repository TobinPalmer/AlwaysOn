<!--
  Processor: headline stats, the NPU, and per-thread load grouped by core cluster (Zen 5 / Zen 5c, or
  P/E cores). Every thread bar is a button ("Thread 3, 22%") that opens its core sheet.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Meter from '../Meter.svelte';
  import Stat from './Stat.svelte';
  import { ghz } from '../util';
  import { snap } from './snapshot.svelte.js';
  import { COLOR, avg, deg, tone, toneColor } from './metrics';
  import type { CoreCluster } from './types';

  interface Props {
    oncore: (i: number) => void;
    onnpu: () => void;
  }
  let { oncore, onnpu }: Props = $props();

  const s = $derived(snap.s);
  const cores = $derived(s?.cpu.per_core ?? []);
  const name = $derived((s?.cpu.name ?? '').replace(/\s+/g, ' ').replace(/\(R\)|\(TM\)/g, '').trim());

  /** Clusters from the agent, else one group; long groups wrap in rows of 8 so each bar stays tappable. */
  const groups = $derived.by((): (CoreCluster & { label: string })[] => {
    const cl = s?.cpu.clusters?.filter((c) => c.threads.length);
    if (cl?.length) return cl.map((c) => ({ ...c, label: c.kind === 'performance' ? 'Performance' : 'Efficiency' }));
    if (!cores.length) return [];
    return [{ name: 'Threads', kind: 'performance', cores: s?.cpu.cores ?? cores.length, threads: cores.map((_, i) => i), label: '' }];
  });
  const busiest = $derived.by(() => {
    if (!cores.length) return null;
    let i = 0;
    cores.forEach((c, j) => {
      if (c > cores[i]) i = j;
    });
    return { i, v: cores[i] };
  });
  const barColor = (v: number) => toneColor(tone(v, 101, 95), COLOR.cpu);
</script>

<Card title="Processor" icon="cpu" stale={snap.stale}>
  {#if s}
    <p class="model">
      <span class="mname">{name || 'CPU'}</span>
      {#if s.cpu.power_w != null}<span class="mpow"><span class="t-tertiary">Power</span> <span class="num">{Math.round(s.cpu.power_w)} W</span></span>{/if}
    </p>
    <!-- three stats: four squeezed "2.74 GHz" against "50°" on a phone; package power sits on the model line -->
    <div class="stats">
      <Stat label="Usage" value="{snap.cpu}%" color={toneColor(tone(snap.cpu, 75, 90), COLOR.cpu)} />
      <Stat label="Clock" value={ghz(s.cpu.freq_mhz)} />
      <Stat label="Temp" value={deg(snap.cpuTemp)} color={toneColor(tone(snap.cpuTemp))} />
    </div>

    {#each groups as g (g.name)}
      {@const loads = g.threads.map((t) => cores[t] ?? 0)}
      <div class="group" title={g.label ? `${g.label} cores · ${g.threads.length} threads` : undefined}>
        <div class="ghead">
          <span class="gname">{g.name}<span class="gkind">{` · ${g.cores} cores`}</span></span>
          <span class="gmeta num">{#if g.max_mhz}up to {ghz(g.max_mhz)} · {/if}avg {Math.round(avg(loads) ?? 0)}%</span>
        </div>
        <div class="bars" role="group" aria-label="{g.name} threads">
          {#each g.threads as t (t)}
            {@const c = cores[t] ?? 0}
            <Pressable class="bar" haptic="select" label="Thread {t + 1}, {Math.round(c)}%" onclick={() => oncore(t)}>
              <span class="track"><span class="fill" style="transform:scaleY({Math.max(0.03, c / 100)});background:{barColor(c)}"></span></span>
            </Pressable>
          {/each}
        </div>
      </div>
    {/each}
    {#if busiest}
      <p class="caption">
        Busiest: thread <span class="num">{busiest.i + 1}</span> at <span class="num">{Math.round(busiest.v)}%</span>
      </p>
    {/if}

    {#if s.npu}
      <div class="npuwrap">
      <Pressable class="npu" feedback="highlight" haptic="select" label="NPU {snap.npu}%, {s.npu.name}" onclick={onnpu}>
        <span class="nchip" style="color:{COLOR.npu}"><Icon name="sparkle" size={15} stroke={2.2} /></span>
        <span class="nmain">
          <span class="nhead"><span class="nname">NPU <span class="t-tertiary">· {s.npu.name}{s.npu.tops ? ` · ${s.npu.tops} TOPS` : ''}</span></span><span class="num nval">{snap.npu}%</span></span>
          <Meter value={(snap.npu ?? 0) / 100} color={COLOR.npu} height={4} label="NPU load" />
        </span>
        <span class="chev"><Icon name="chevron-right" size={14} stroke={2.4} /></span>
      </Pressable>
      </div>
    {/if}
  {:else}
    <Skeleton lines={4} />
  {/if}
</Card>

<style>
  .model {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--sp-3);
    margin: 0 0 var(--sp-3);
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .mname {
    min-width: 0;
    text-wrap: pretty;
  }
  .mpow {
    flex-shrink: 0;
    white-space: nowrap;
    color: var(--label-2);
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(3, minmax(4.75rem, 1fr));
    gap: var(--sp-3);
    font-variant-numeric: tabular-nums;
  }
  .group {
    margin-top: var(--sp-4);
  }
  .ghead {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    flex-wrap: wrap;
    column-gap: var(--sp-2);
    row-gap: 2px;
    margin-bottom: 6px;
    font-size: var(--fs-caption1);
  }
  .gname {
    font-weight: var(--w-semibold);
    color: var(--label-2);
    white-space: nowrap;
  }
  .gkind {
    font-weight: 400;
    color: var(--label-3);
  }
  .gmeta {
    color: var(--label-3);
    white-space: nowrap;
  }
  .bars {
    display: grid;
    grid-template-columns: repeat(8, 1fr);
    gap: 4px;
  }
  .bars :global(label.bar) {
    display: block;
    height: 40px;
    padding: 0;
    border-radius: 5px;
  }
  .track {
    position: relative;
    display: block;
    height: 100%;
    border-radius: 5px;
    background: var(--track);
    overflow: hidden;
  }
  .fill {
    position: absolute;
    inset: 0;
    transform-origin: bottom;
    transition:
      transform 700ms var(--ease-out),
      background-color 400ms;
  }
  .caption {
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .npuwrap :global(label.npu) {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: calc(100% + 2 * var(--card-pad));
    margin: var(--sp-3) calc(-1 * var(--card-pad)) calc(-1 * var(--card-pad) + 4px);
    padding: var(--sp-3) var(--card-pad);
    border-top: 0.5px solid var(--separator);
    min-height: 52px;
    text-align: left;
  }
  .nchip {
    width: 30px;
    height: 30px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    border-radius: 8px;
    background: var(--fill);
  }
  .nmain {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .nhead {
    display: flex;
    justify-content: space-between;
    gap: var(--sp-2);
    font-size: var(--fs-subhead);
  }
  .nname {
    font-weight: var(--w-semibold);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .nname .t-tertiary {
    font-weight: 400;
  }
  .nval {
    font-weight: var(--w-semibold);
  }
  .chev {
    color: var(--label-4);
    display: grid;
  }
  @media (prefers-reduced-motion: reduce) {
    .fill {
      transition: none;
    }
  }
</style>
