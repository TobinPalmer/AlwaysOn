<!--
  "Using the Most": the three busiest processes from the live `system` topic (`top.cpu`), each with
  its CPU and memory. "End" reveals a hold-to-confirm End Task (POST /processes/kill-by-name, i.e.
  the whole app like Task Manager's End task). "See All" opens the Processes page.
-->
<script lang="ts">
  import { topic } from '$lib/core/live.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { nav } from '$lib/router/router.svelte';
  import type { SystemSample, TopProc } from '$lib/types/system';
  import type { WindowInfo } from '$lib/types/desktop';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { iconSrc } from './util';

  interface Props {
    windows: WindowInfo[];
  }
  let { windows }: Props = $props();

  const sys = topic<SystemSample>('system');
  let ended = $state<Record<string, true>>({});
  let open = $state<string | null>(null);
  let busy = $state<string | null>(null);

  const key = (n: string) => n.toLowerCase().replace(/\.exe$/, '');
  const procs = $derived((sys.value?.top?.cpu ?? []).filter((p) => !ended[key(p.name)] && p.cpu > 0.05).slice(0, 3));
  const winFor = (p: TopProc) => windows.find((w) => key(w.exe) === key(p.name));
  const label = (p: TopProc) => winFor(p)?.app ?? (key(p.name) === 'bzminer' ? 'BzMiner' : key(p.name) === 'vmmem' ? 'WSL (vmmem)' : p.name);
  const gb = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : `${Math.round(b / 1024 ** 2)} MB`);
  // the agent reports % of the whole machine; one decimal below 10 reads better
  const pct = (v: number) => (v >= 10 ? Math.round(v).toString() : v.toFixed(1));
  const heat = (v: number) => (v >= 25 ? 'bad' : v >= 10 ? 'warn' : '');

  async function end(p: TopProc) {
    const k = key(p.name);
    busy = k;
    try {
      const r = await api.post<{ killed: number }>('/processes/kill-by-name', { name: p.name });
      ended = { ...ended, [k]: true };
      open = null;
      toast.success(`Ended ${label(p)}`, { detail: r?.killed > 1 ? `${r.killed} processes` : undefined, icon: 'check-circle' });
    } catch (e) {
      haptic('error');
      toast.error(e);
    } finally {
      busy = null;
    }
  }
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
      <div class="item" class:open={open === k}>
        <div class="row">
          {#if w}<img class="ic" src={iconSrc(w.icon_url, 48)} alt="" />{:else}<span class="ic glyph"><Icon name={k === 'bzminer' ? 'pickaxe' : k === 'vmmem' ? 'terminal' : 'cpu'} size={16} stroke={2} /></span>{/if}
          <span class="grow">
            <span class="nm">{label(p)}</span>
            <span class="meta num"><b class={heat(p.cpu)}>{pct(p.cpu)}%</b> CPU · {gb(p.mem)}</span>
          </span>
          <Pressable
            class="end {open === k ? 'on' : ''}"
            label={open === k ? 'Cancel' : `End ${label(p)}`}
            haptic="tick"
            onclick={() => (open = open === k ? null : k)}
          >
            {open === k ? 'Cancel' : 'End'}
          </Pressable>
        </div>
        {#if open === k}
          <div class="confirm">
            <HoldButton label="Hold to End {label(p)}" holdingLabel="Ending…" icon="close" busy={busy === k} onconfirm={() => end(p)} />
            <p class="hint">Unsaved work in {label(p)} will be lost.</p>
          </div>
        {/if}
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
  .row :global(.end) {
    flex: none;
    min-width: 64px;
    height: 30px;
    padding: 0 12px;
    display: grid !important;
    place-items: center;
    border-radius: var(--r-pill);
    background: color-mix(in srgb, var(--bad) 13%, transparent);
    color: var(--bad);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    position: relative;
  }
  /* 44px hit area */
  .row :global(.end)::after {
    content: '';
    position: absolute;
    inset: -7px -4px;
  }
  .row :global(.end.on) {
    background: var(--fill-3);
    color: var(--label-2);
  }
  .confirm {
    padding: 0 var(--sp-4) var(--sp-3);
    animation: ao-rise-in 260ms var(--ease-out) both;
  }
  .hint {
    margin: 6px 0 0;
    text-align: center;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
</style>
