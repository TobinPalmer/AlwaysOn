<!--
  "Using the Most": the three busiest processes from the live `system` topic (`top.cpu`), each with
  its CPU and memory as text plus a small load bar. No destructive button on the row: swipe left
  (or long-press) for End Task. Ending hides the row at once and shows an undo toast; the actual
  POST /processes/kill-by-name (the whole app, like Task Manager's End task) is only sent after
  the 5 s undo window (or when leaving the page). Tap a row for its details on the Processes page.
-->
<script lang="ts">
  import { onDestroy } from 'svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { nav } from '$lib/router/router.svelte.js';
  import type { SystemSample, TopProc } from '$lib/types/system';
  import type { WindowInfo } from '$lib/types/desktop';
  import type { MenuItem } from '$lib/ui/ContextMenu.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import SwipeRow from './SwipeRow.svelte';
  import { iconSrc } from './util';

  interface Props {
    windows: WindowInfo[];
    /** bring a window to the front (context menu) */
    onfocus?: (w: WindowInfo) => void;
  }
  let { windows, onfocus }: Props = $props();

  const sys = topic<SystemSample>('system');
  /** ended rows are hidden right away (kill still pending in `pending`, or already sent) */
  let ended = $state<Record<string, true>>({});
  let open = $state<string | null>(null);
  const pending = new Map<string, { p: TopProc; timer: ReturnType<typeof setTimeout> }>();

  const key = (n: string) => n.toLowerCase().replace(/\.exe$/, '');
  const procs = $derived((sys.value?.top?.cpu ?? []).filter((p) => !ended[key(p.name)] && p.cpu > 0.05).slice(0, 3));
  const winFor = (p: TopProc) => windows.find((w) => key(w.exe) === key(p.name));
  const label = (p: TopProc) => winFor(p)?.app ?? (key(p.name) === 'bzminer' ? 'BzMiner' : key(p.name) === 'vmmem' ? 'WSL (vmmem)' : p.name);
  const gb = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : `${Math.round(b / 1024 ** 2)} MB`);
  // the agent reports % of the whole machine; one decimal below 10 reads better
  const pct = (v: number) => (v >= 10 ? Math.round(v).toString() : v.toFixed(1));
  const heat = (v: number) => (v >= 25 ? 'bad' : v >= 10 ? 'warn' : '');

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
  function end(p: TopProc) {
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

  const details = (p: TopProc) => nav.push('processes', { name: p.name });
  const menu = (p: TopProc): MenuItem[] => {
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
    <Pressable class="see-all" label="See all processes" onclick={() => nav.push('processes', { sort: 'cpu' })}>
      See All <Icon name="chevron-right" size={14} stroke={2.4} />
    </Pressable>
  {/snippet}
  {#if !sys.value}
    {#each Array(3) as _, i (i)}
      <div class="row sk"><Skeleton w={30} h={30} r="8px" /><span class="grow"><Skeleton w="48%" h={13} /></span><Skeleton w={52} h={13} /></div>
    {/each}
  {:else if !procs.length}
    <div class="row calm"><Icon name="check-circle" size={18} stroke={2} /> Nothing is working hard right now.</div>
  {:else}
    {#each procs as p (key(p.name))}
      {@const w = winFor(p)}
      {@const k = key(p.name)}
      <div class="item">
        <SwipeRow
          actions={[{ label: 'End Task', icon: 'close', tone: 'bad', run: () => end(p) }]}
          menu={menu(p)}
          title={label(p)}
          label="{label(p)}, {pct(p.cpu)}% CPU, {gb(p.mem)}. Swipe left or long-press to end."
          open={open === k}
          onopenchange={(o) => (open = o ? k : open === k ? null : open)}
          onclick={() => details(p)}
        >
          <div class="row">
            {#if w}<img class="ic" src={iconSrc(w.icon_url, 48)} alt="" />{:else}<span class="ic glyph"><Icon name={k === 'bzminer' ? 'pickaxe' : k === 'vmmem' ? 'terminal' : 'cpu'} size={16} stroke={2} /></span>{/if}
            <span class="grow">
              <span class="nm">{label(p)}</span>
              <span class="meta num"><b class={heat(p.cpu)}>{pct(p.cpu)}%</b> CPU · {gb(p.mem)}</span>
            </span>
            <span class="bar {heat(p.cpu)}" aria-hidden="true"><i style="transform:scaleX({Math.min(1, p.cpu / 50)})"></i></span>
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
  .glyph {
    display: grid;
    place-items: center;
    background: var(--fill-2);
    color: var(--label-2);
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
