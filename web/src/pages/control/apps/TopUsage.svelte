<!--
  "Using the Most": the three busiest apps, ranked by CPU, GPU or Memory (segmented control). Data
  comes from the live `processes` topic (per-process `gpu` % from the Windows GPU Engine counters),
  grouped by app like Task Manager; older agents without it fall back to the `system` topic's
  `top.cpu`. Until you pick a sort it follows whatever is busiest right now (a miner pinning the GPU
  ranks by GPU), and each row leads with its dominant resource ("69% GPU") before the others. No
  destructive button on the row: swipe left (or long-press) for End Task. Ending hides the row at
  once and shows an undo toast; the actual POST /processes/kill-by-name (the whole app, like Task
  Manager's End task) is only sent after the 5 s undo window (or when leaving the page). Tap a row
  for its details on the Processes page.
-->
<script lang="ts">
  import { onDestroy } from 'svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { nav } from '$lib/router/router.svelte.js';
  import type { ProcInfo, SystemSample } from '$lib/types/system';
  import type { WindowInfo } from '$lib/types/desktop';
  import type { MenuItem } from '$lib/ui/ContextMenu.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import SwipeRow from './SwipeRow.svelte';
  import ProcTile from './ProcTile.svelte';
  import { iconSrc } from './util';
  import { procKey as key, procLook } from './proc';

  interface Props {
    windows: WindowInfo[];
    /** bring a window to the front (context menu) */
    onfocus?: (w: WindowInfo) => void;
  }
  let { windows, onfocus }: Props = $props();

  type Metric = 'cpu' | 'gpu' | 'mem';
  /** one app: its processes summed (gpu = busiest engine %, capped at 100) */
  interface Use {
    name: string;
    cpu: number;
    mem: number;
    gpu: number | null;
  }
  /** `processes` topic row (API: ProcInfo + optional gpu %) */
  type ProcRow = ProcInfo & { gpu?: number | null };

  const sys = topic<SystemSample>('system');
  const live = topic<{ ts: number; total: number; processes: ProcRow[] }>('processes');
  /** ended rows are hidden right away (kill still pending in `pending`, or already sent) */
  let ended = $state<Record<string, true>>({});
  let open = $state<string | null>(null);
  /** null = follow the busiest resource */
  let picked = $state<Metric | null>(null);
  const pending = new Map<string, { p: Use; timer: ReturnType<typeof setTimeout> }>();

  const memTotal = $derived(sys.value?.mem?.total ?? 32 * 1024 ** 3);
  const all = $derived.by((): Use[] => {
    const rows = live.value?.processes;
    if (rows?.length) {
      const by = new Map<string, Use>();
      for (const p of rows) {
        const k = key(p.name);
        const u = by.get(k) ?? { name: p.name, cpu: 0, mem: 0, gpu: null };
        u.cpu += p.cpu || 0;
        u.mem += p.mem || 0;
        if (typeof p.gpu === 'number') u.gpu = Math.min(100, (u.gpu ?? 0) + p.gpu);
        by.set(k, u);
      }
      return [...by.values()];
    }
    return (sys.value?.top?.cpu ?? []).map((p) => ({ name: p.name, cpu: p.cpu, mem: p.mem, gpu: null }));
  });
  const hasGpu = $derived(all.some((u) => u.gpu != null));
  /** each resource as a share of the machine, so "69% GPU" beats "3% CPU" and "9 GB of 32" */
  const share = (u: Use, m: Metric) => (m === 'cpu' ? u.cpu : m === 'gpu' ? (u.gpu ?? 0) : (u.mem / memTotal) * 100);
  const dominant = (u: Use): Metric => (['gpu', 'cpu', 'mem'] as Metric[]).reduce((a, m) => (share(u, m) > share(u, a) ? m : a), 'cpu');
  const auto = $derived.by((): Metric => {
    const top = (m: Metric) => Math.max(0, ...all.map((u) => share(u, m)));
    return hasGpu && top('gpu') >= 20 && top('gpu') > top('cpu') ? 'gpu' : 'cpu';
  });
  const sort = $derived<Metric>(picked ?? auto);
  const procs = $derived(
    all
      .filter((u) => !ended[key(u.name)] && share(u, sort) > 0.05)
      .sort((a, b) => share(b, sort) - share(a, sort))
      .slice(0, 3),
  );
  const winFor = (p: Use) => windows.find((w) => key(w.exe) === key(p.name));
  // processes without a window get a known name (BzMiner, Ollama, WSL…) and their own tile
  const label = (p: Use) => winFor(p)?.app ?? procLook(p.name).name;
  const gb = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : `${Math.round(b / 1024 ** 2)} MB`);
  // the agent reports % of the whole machine; one decimal below 10 reads better
  const pct = (v: number) => (v >= 10 ? Math.round(v).toString() : v.toFixed(1));
  const heat = (v: number) => (v >= 25 ? 'bad' : v >= 10 ? 'warn' : '');
  const fmt = (u: Use, m: Metric) => (m === 'cpu' ? `${pct(u.cpu)}% CPU` : m === 'gpu' ? `${pct(u.gpu ?? 0)}% GPU` : gb(u.mem));
  /** the dominant resource first, then the rest (GPU only when the agent reports it) */
  const order = (u: Use): Metric[] => {
    const d = dominant(u);
    return [d, ...(['cpu', 'gpu', 'mem'] as Metric[]).filter((m) => m !== d && (m !== 'gpu' || (u.gpu != null && u.gpu >= 0.5)))];
  };
  /** bar: the sort metric, full at 50% CPU / 100% GPU / 25% of RAM */
  const fill = (u: Use) => Math.min(1, share(u, sort) / (sort === 'cpu' ? 50 : sort === 'gpu' ? 100 : 25));
  const OPTS: { value: Metric; label: string }[] = [
    { value: 'cpu', label: 'CPU' },
    { value: 'gpu', label: 'GPU' },
    { value: 'mem', label: 'Memory' },
  ];

  async function commit(k: string) {
    const it = pending.get(k);
    if (!it) return;
    clearTimeout(it.timer);
    pending.delete(k);
    try {
      const r = await api.post<{ killed: number }>('/processes/kill-by-name', { name: it.p.name });
      if (r?.killed > 1) toast.show(`Ended ${label(it.p)}`, { detail: `${r.killed} processes`, icon: 'check-circle' });
    } catch (e) {
      const { [k]: _, ...rest } = ended;
      ended = rest;
      haptic('error');
      toast.error(e);
    }
  }
  function end(p: Use) {
    const k = key(p.name);
    if (pending.has(k)) return;
    haptic('medium');
    open = null;
    ended = { ...ended, [k]: true };
    pending.set(k, { p, timer: setTimeout(() => commit(k), 5000) });
    toast.undo(
      `Ending ${label(p)}`,
      () => {
        const it = pending.get(k);
        if (it) clearTimeout(it.timer);
        pending.delete(k);
        const { [k]: _, ...rest } = ended;
        ended = rest;
        haptic('light');
      },
      { icon: 'close', detail: 'Unsaved work will be lost.' },
    );
  }
  onDestroy(() => {
    for (const k of [...pending.keys()]) void commit(k);
  });

  const details = (p: Use) => nav.push('processes', { name: p.name });
  const menu = (p: Use): MenuItem[] => {
    const w = winFor(p);
    return [
      { label: 'Show in Processes', icon: 'cpu', run: () => details(p) },
      ...(w && onfocus ? [{ label: 'Bring to Front', icon: 'window', run: () => onfocus(w) } satisfies MenuItem] : []),
      { label: 'End Task', icon: 'close', destructive: true, run: () => end(p) },
    ];
  };
</script>

<ListGroup header="Using the Most" class="top-use">
  {#snippet action()}
    <Pressable class="see-all" label="See all processes" onclick={() => nav.push('processes', { sort })}>
      See All <Icon name="chevron-right" size={14} stroke={2.4} />
    </Pressable>
  {/snippet}
  {#if hasGpu || live.value}
    <div class="seg">
      <Segmented label="Rank by" size="sm" options={OPTS} value={sort} onchange={(v) => (haptic('select'), (picked = v), (open = null))} />
    </div>
  {/if}
  {#if !sys.value && !live.value}
    {#each Array(3) as _, i (i)}
      <div class="row sk"><Skeleton w={30} h={30} r="8px" /><span class="grow"><Skeleton w="48%" h={13} /></span><Skeleton w={52} h={13} /></div>
    {/each}
  {:else if !procs.length}
    <div class="row calm"><Icon name="check-circle" size={18} stroke={2} /> {sort === 'gpu' ? 'Nothing is using the GPU right now.' : 'Nothing is working hard right now.'}</div>
  {:else}
    {#each procs as p (key(p.name))}
      {@const w = winFor(p)}
      {@const k = key(p.name)}
      {@const ms = order(p)}
      <div class="item">
        <SwipeRow
          actions={[{ label: 'End Task', icon: 'close', tone: 'bad', run: () => end(p) }]}
          menu={menu(p)}
          title={label(p)}
          label="{label(p)}, {ms.map((m) => fmt(p, m)).join(', ')}. Swipe left or long-press to end."
          open={open === k}
          onopenchange={(o) => (open = o ? k : open === k ? null : open)}
          onclick={() => details(p)}
        >
          <div class="row">
            {#if w}<img class="ic" src={iconSrc(w.icon_url, 48)} alt="" />{:else}<ProcTile name={p.name} />{/if}
            <span class="grow">
              <span class="nm">{label(p)}</span>
              <span class="meta num">
                {#each ms as m, i (m)}{#if i}<span class="sep"> · </span>{/if}{#if i === 0}<b class={m === 'mem' ? '' : heat(share(p, m))}>{fmt(p, m)}</b>{:else}{fmt(p, m)}{/if}{/each}
              </span>
            </span>
            <span class="bar {sort === 'mem' ? '' : heat(share(p, sort))}" class:gpu={sort === 'gpu'} aria-hidden="true"><i style="transform:scaleX({fill(p)})"></i></span>
            <Icon name="chevron-right" size={14} stroke={2.4} class="chev" />
          </div>
        </SwipeRow>
      </div>
    {/each}
  {/if}
</ListGroup>

<style>
  :global(.top-use) :global(.see-all) {
    display: inline-flex !important;
    align-items: center;
    gap: 2px;
    min-height: 44px;
    margin: -6px 0;
    padding: 0 8px;
    color: var(--accent);
    font-size: var(--fs-subhead);
  }
  .item,
  .sk {
    position: relative;
  }
  .seg {
    padding: 10px var(--sp-4) 4px;
  }
  .item + .item::before,
  .sk + .sk::before {
    content: '';
    position: absolute;
    z-index: 1;
    left: calc(var(--sp-4) + 30px + var(--sp-3));
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 56px;
    padding: 8px var(--sp-4);
  }
  .row.calm {
    color: var(--label-2);
    font-size: var(--fs-subhead);
    gap: var(--sp-2);
  }
  .row.calm :global(svg) {
    color: var(--good);
  }
  .ic {
    width: 30px;
    height: 30px;
    border-radius: 7px;
    flex: none;
  }
  .grow {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .nm {
    font-size: var(--fs-body);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .meta b {
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .meta b.warn {
    color: var(--warn);
  }
  .meta b.bad {
    color: var(--bad);
  }
  .bar {
    flex: none;
    width: 44px;
    height: 5px;
    border-radius: 3px;
    background: var(--fill-3);
    overflow: hidden;
  }
  .bar i {
    display: block;
    height: 100%;
    background: var(--accent);
    transform-origin: left;
    transition: transform 600ms var(--ease-out);
  }
  .bar.warn i {
    background: var(--warn);
  }
  .bar.bad i {
    background: var(--bad);
  }
  .row :global(.chev) {
    flex: none;
    color: var(--label-4, var(--label-3));
    margin-right: -4px;
  }
</style>
