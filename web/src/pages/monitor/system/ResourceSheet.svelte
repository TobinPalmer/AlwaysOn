<!--
  Long-press a hero ring → this sheet: the resource's value in its metric colour, its history for the
  chosen range, and the top consumers (each opens in Processes, sorted by that resource).
  The NPU has no per-app attribution on Windows yet, so it shows the engine's own details instead.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { bytes, pct } from '$lib/core/format';
  import { nav } from '$lib/router/router.svelte.js';
  import { RANGES } from '../history.svelte.js';
  import { ghz } from '../util';
  import HistoryPanel from './HistoryPanel.svelte';
  import { snap } from './snapshot.svelte.js';
  import { COLOR, RES_LABEL, localLabel, localPeriod, type Res } from './metrics';
  import { friendlyName } from '../processes/signatures';

  interface Props {
    open?: boolean;
    res: Res;
    /** jump to the page's history chart at 1 h for this resource */
    onhour?: (r: Res) => void;
  }
  let { open = $bindable(false), res, onhour }: Props = $props();

  const s = $derived(snap.s);
  const pts = $derived(snap.hist.points);
  const SORT: Record<Res, string | null> = { cpu: 'cpu', mem: 'mem', gpu: 'gpu', npu: null };
  const clean = (n: string) => friendlyName(n, { short: true });

  const value = $derived(res === 'cpu' ? snap.cpu : res === 'gpu' ? snap.gpu : res === 'mem' ? snap.mem : snap.npu);
  const caption = $derived.by(() => {
    if (!s) return RES_LABEL[res];
    if (res === 'cpu') return (s.cpu.name || 'CPU').replace(/\(R\)|\(TM\)/g, '').replace(/\s+/g, ' ').trim();
    if (res === 'gpu') return s.gpu[0]?.name ?? 'GPU';
    if (res === 'mem') return `${bytes(s.mem.used, 1)} of ${bytes(s.mem.total, 0)} in use`;
    return s.npu?.name ?? 'NPU';
  });
  const values = $derived(res === 'npu' ? snap.local('npu') : pts.map((p) => (res === 'cpu' ? p.cpu : res === 'gpu' ? (p.gpu ?? 0) : p.mem)));
  const period = $derived(res === 'npu' ? localPeriod(values.length) : RANGES[snap.range].title);

  interface Row {
    pid: number;
    title: string;
    value: string;
    sub: string;
  }
  const rows = $derived.by((): Row[] => {
    if (!s) return [];
    if (res === 'cpu') return s.top.cpu.slice(0, 6).map((p) => ({ pid: p.pid, title: clean(p.name), value: `${p.cpu.toFixed(1)}%`, sub: `${bytes(p.mem, 1)} memory` }));
    if (res === 'mem') return s.top.mem.slice(0, 6).map((p) => ({ pid: p.pid, title: clean(p.name), value: bytes(p.mem, 1), sub: `${p.cpu.toFixed(1)}% CPU` }));
    if (res === 'gpu') return (s.top.gpu ?? []).slice(0, 6).map((p) => ({ pid: p.pid, title: clean(p.name), value: `${Math.round(p.gpu)}%`, sub: p.vram != null ? `${bytes(p.vram, 1)} video memory` : '' }));
    return [];
  });

  function go(params: Record<string, string | number>) {
    open = false;
    nav.push('processes', params);
  }
</script>

<Sheet bind:open title={RES_LABEL[res]} subtitle={res === 'npu' ? 'Neural engine' : 'Top consumers'} detents={['medium', 'large']} closeButton>
  <div class="sheet">
    <HistoryPanel
      value="{value ?? '–'}%"
      {caption}
      color={COLOR[res]}
      {values}
      {period}
      max={100}
      format={(v) => pct(v)}
      xLabel={res === 'npu' ? localLabel : snap.hist.label}
    />
    {#if res !== 'npu' && onhour}
      <Button variant="gray" full icon="history" onclick={() => onhour(res)}>{snap.range === '1h' ? 'Open in the history chart' : 'Show the last hour'}</Button>
    {/if}

    {#if res === 'npu'}
      {#if s?.npu}
        <ListGroup header="Engine" footer="Windows doesn't attribute NPU work to individual apps yet, so there's no per-app list.">
          <ListRow title="Name" value={s.npu.name} />
          <ListRow title="Clock" value={ghz(s.npu.clock_mhz)} />
          {#if s.npu.power_w != null}<ListRow title="Power" value="{s.npu.power_w.toFixed(1)} W" />{/if}
          {#if s.npu.tops}<ListRow title="Peak throughput" value="{s.npu.tops} TOPS" />{/if}
        </ListGroup>
      {/if}
    {:else}
      <ListGroup header="Using the most {RES_LABEL[res].toLowerCase()}" footer={rows.length ? 'Tap an app to see it in Processes.' : undefined}>
        {#each rows as r (r.pid)}
          <ListRow title={r.title} subtitle={r.sub || undefined} value={r.value} onclick={() => go({ sort: SORT[res]!, pid: r.pid })} haptic="light" />
        {:else}
          <ListRow title={res === 'gpu' ? 'No per-app GPU use reported' : 'Nothing busy right now'} subtitle={res === 'gpu' ? 'Your PC agent doesn’t report GPU use per process yet.' : undefined} chevron={false} />
        {/each}
      </ListGroup>
      <Button variant="tinted" full icon="apps" onclick={() => go({ sort: SORT[res]! })}>See all in Processes</Button>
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
</style>
