<!--
  Top Processes: what is using the PC right now (topic `system` → top.cpu / top.mem, 2 s).
  Five busiest by CPU with a relative bar (rows glide when the order changes), and the two biggest
  memory users in the footer. Tap → Processes; the sparkle explains what these apps are doing.
-->
<script lang="ts">
  import { flip } from 'svelte/animate';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { bytes, num } from '$lib/core/format';
  import type { SystemSample, TopProc } from '$lib/types/system';
  import type { WidgetProps } from './index';

  let { params = {} }: WidgetProps = $props();

  const t = topic<SystemSample>('system');
  const s = $derived(t.value);

  const clean = (n: string) => n.replace(/\.exe$/i, '');
  // busiest first: the agent's list isn't guaranteed to be sorted (filter copies, then sort and take five)
  const rows = $derived(
    (s?.top.cpu ?? [])
      .filter((p) => p.cpu >= 0)
      .sort((a, b) => b.cpu - a.cpu)
      .slice(0, 5),
  );
  const peak = $derived(Math.max(5, ...rows.map((p) => p.cpu)));
  const mem = $derived((s?.top.mem ?? []).slice(0, 2));
  const pctText = (p: TopProc) => (p.cpu < 0.1 ? '0%' : `${p.cpu.toFixed(p.cpu < 10 ? 1 : 0)}%`);
  const dur = $derived(settings.reducedMotion || params.preview === '1' ? 0 : 320);
</script>

<Card
  title="Top Processes"
  icon="activity"
  to="processes"
  stale={t.stale}
  ai={s ? { topic: 'processes', title: 'Top Processes', data: { top: s.top, process_count: s.process_count, cpu: s.cpu.usage, mem_pct: s.mem.percent } } : undefined}
>
  {#if s}
    {#if rows.length}
      <div class="head-row" aria-hidden="true"><span>{s.process_count} running</span><span>CPU</span></div>
      <ol class="list">
        {#each rows as p (p.pid)}
          <li class="row" animate:flip={{ duration: dur, easing: (x) => 1 - Math.pow(1 - x, 3) }}>
            <span class="nm">{clean(p.name)}</span>
            <span class="bar" class:hot={p.cpu >= 50} aria-hidden="true"><span style="transform: scaleX({Math.min(1, p.cpu / peak)})"></span></span>
            <span class="pc num">{pctText(p)}</span>
          </li>
        {/each}
      </ol>
      {#if mem.length}
        <div class="foot">
          <Icon name="memory" size={14} stroke={2} />
          <span class="ml">Most memory</span>
          <span class="mv num">{mem.map((m) => `${clean(m.name)} ${bytes(m.mem)}`).join(' · ')}</span>
        </div>
      {/if}
    {:else}
      <span class="quiet"><Icon name="check-circle" size={16} />Nothing busy right now</span>
    {/if}
  {:else}
    <div class="list">
      {#each [0, 1, 2, 3, 4] as i (i)}
        <div class="row"><Skeleton w="70%" h={13} /><Skeleton h={6} r="3px" /><Skeleton w={30} h={13} /></div>
      {/each}
    </div>
  {/if}
</Card>

<style>
  .head-row {
    display: flex;
    justify-content: space-between;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    margin: -4px 0 4px;
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
  }
  .row {
    display: grid;
    grid-template-columns: minmax(0, 38%) 1fr 48px;
    align-items: center;
    gap: var(--sp-3);
    min-height: 32px;
  }
  .row + .row {
    border-top: 0.5px solid var(--separator);
  }
  .nm {
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .bar {
    position: relative;
    height: 6px;
    border-radius: 3px;
    background: var(--track);
    overflow: hidden;
  }
  .bar span {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: var(--accent);
    transform-origin: left;
    transition: transform 600ms var(--ease-out);
  }
  .bar.hot span {
    background: var(--warn);
  }
  .pc {
    text-align: right;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .foot {
    display: flex;
    align-items: center;
    gap: 5px;
    margin-top: var(--sp-2);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
    font-size: var(--fs-footnote);
    color: var(--label-2);
    min-width: 0;
  }
  .foot :global(svg) {
    flex-shrink: 0;
    color: var(--cool);
  }
  .ml {
    font-weight: var(--w-semibold);
    flex-shrink: 0;
  }
  .mv {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .quiet {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .quiet :global(svg) {
    color: var(--good);
  }
</style>
