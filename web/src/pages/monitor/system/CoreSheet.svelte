<!--
  Tap a thread bar → its sheet: load history since the page opened, current clock and range, which
  cluster (Zen 5 / Zen 5c, P / E) and physical core it belongs to. Step through threads in the header.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Sparkline from '$lib/ui/Sparkline.svelte';
  import { haptic } from '$lib/core/haptics';
  import { pct } from '$lib/core/format';
  import { ghz } from '../util';
  import HistoryPanel from './HistoryPanel.svelte';
  import { snap } from './snapshot.svelte.js';
  import { COLOR, finite, localLabel, localPeriod, tone, toneColor } from './metrics';

  interface Props {
    open?: boolean;
    core: number;
  }
  let { open = $bindable(false), core = $bindable(0) }: Props = $props();

  const s = $derived(snap.s);
  const n = $derived(s?.cpu.per_core.length ?? 0);
  const load = $derived(s?.cpu.per_core[core] ?? null);
  const mhz = $derived(s?.cpu.per_core_mhz?.[core] ?? s?.cpu.freq_mhz ?? null);
  const clusters = $derived(s?.cpu.clusters?.filter((c) => c.threads.length) ?? []);
  const cluster = $derived(clusters.find((c) => c.threads.includes(core)) ?? null);
  const smt = $derived(!!s?.cpu.cores && s.cpu.threads > s.cpu.cores);
  /** physical core number across the package (SMT siblings share one) */
  const phys = $derived(smt ? Math.floor(core / 2) + 1 : core + 1);
  const loads = $derived(snap.local(`core:${core}`));
  const clocks = $derived(snap.local(`mhz:${core}`));
  const clockRange = $derived.by(() => {
    const v = finite(clocks);
    return v.length ? { lo: Math.min(...v), hi: Math.max(...v) } : null;
  });

  function step(d: number) {
    if (!n) return;
    haptic('select');
    core = (core + d + n) % n;
  }
  function jump(t: number) {
    haptic('select');
    core = t;
  }
</script>

<Sheet
  bind:open
  title="Thread {core + 1}"
  subtitle={cluster ? `${cluster.name} · ${cluster.cores} cores${cluster.max_mhz ? ` · up to ${ghz(cluster.max_mhz)}` : ''}` : `of ${n}`}
  detents={['medium', 'large']}
  closeButton
>
  {#snippet trailing()}
    <div class="steps">
      <Button variant="gray" size="sm" round icon="chevron-left" label="Previous thread" onclick={() => step(-1)} />
      <Button variant="gray" size="sm" round icon="chevron-right" label="Next thread" onclick={() => step(1)} />
    </div>
  {/snippet}
  <div class="sheet">
    <HistoryPanel
      value={load == null ? '–' : `${Math.round(load)}%`}
      caption="load · {ghz(mhz)}"
      color={COLOR.cpu}
      valueColor={toneColor(tone(load, 101, 95), COLOR.cpu)}
      values={loads}
      period={localPeriod(loads.length)}
      max={100}
      format={(v) => pct(v)}
      xLabel={localLabel}
    />

    <ListGroup header="Clock" footer={smt ? `Threads ${phys * 2 - 1} and ${phys * 2} share physical core ${phys}.` : undefined}>
      <ListRow title="Now">
        {#snippet accessory()}
          <span class="clk">
            {#if clocks.length >= 2}<span class="spark"><Sparkline data={clocks} color={COLOR.cpu} height={22} dot={false} label="Clock history" /></span>{/if}
            <span class="num">{ghz(mhz)}</span>
          </span>
        {/snippet}
      </ListRow>
      {#if clockRange}<ListRow title="Range while open" value="{ghz(clockRange.lo)} – {ghz(clockRange.hi)}" />{/if}
      {#if cluster?.max_mhz}<ListRow title="Max boost" value={ghz(cluster.max_mhz)} />{/if}
      <ListRow title="Physical core" value="Core {phys}" />
    </ListGroup>

    {#if clusters.length}
      <ListGroup header="Clusters">
        {#each clusters as c (c.name)}
          {@const here = c === cluster}
          <ListRow
            title="{c.name} · {c.cores} cores"
            subtitle="{c.kind === 'performance' ? 'Performance' : 'Efficiency'} · threads {c.threads[0] + 1}–{c.threads[c.threads.length - 1] + 1}"
            value={c.max_mhz ? `up to ${ghz(c.max_mhz)}` : undefined}
            onclick={here ? undefined : () => jump(c.threads[0])}
            chevron={!here}
          >
            {#snippet leading()}<span class="dot" class:on={here} aria-label={here ? 'This thread' : undefined}></span>{/snippet}
          </ListRow>
        {/each}
      </ListGroup>
    {/if}
  </div>
</Sheet>

<style>
  .sheet {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-6);
  }
  .sheet :global(.group) {
    margin: 0;
  }
  .steps {
    display: flex;
    gap: 6px;
  }
  .clk {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    color: var(--label-2);
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    box-shadow: inset 0 0 0 1.5px var(--label-3);
  }
  .dot.on {
    background: var(--accent);
    box-shadow: none;
  }
  .spark {
    width: 64px;
    display: block;
  }
</style>
