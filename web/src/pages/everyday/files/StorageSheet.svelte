<!--
  Storage analysis for one drive: category bar (like iPhone Storage), a squarified treemap of the
  largest folders, and the same folders as a list. GET /files/usage?path=<drive>.
-->
<script lang="ts" module>
  export interface Usage {
    path: string;
    total: number | null;
    free: number | null;
    used: number;
    categories: { id: string; label: string; size: number }[];
    folders: { name: string; path: string; size: number; items: number; note?: string }[];
    scanned_ms: number | null;
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import type { FileRoot } from '$lib/types/system';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { bytes } from '$lib/core/format';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import AiAnswer from '../AiAnswer.svelte';
  import FileIcon from '../FileIcon.svelte';
  import { treemap } from './treemap';
  import { when } from '../files';

  interface Props {
    open: boolean;
    drive: FileRoot | null;
    aiOn: boolean;
    onopen: (path: string) => void;
    oncleanup: () => void;
    /** start "Explain My Storage" as soon as the scan lands (root AI chip "What's taking space?") */
    explain?: boolean;
  }
  let { open = $bindable(false), drive, aiOn, onopen, oncleanup, explain = false }: Props = $props();

  let data = $state<Usage | null>(null);
  let err = $state<string | null>(null);
  let nonce = $state(0);
  let seq = 0;

  async function load() {
    if (!drive?.path) return;
    const my = ++seq;
    data = null;
    err = null;
    nonce = 0;
    try {
      const u = await api.get<Usage>('/files/usage', { query: { path: drive.path }, timeoutMs: 60_000 });
      if (my !== seq) return;
      data = u;
      if (aiOn && untrack(() => explain)) nonce = Date.now();
    } catch (x) {
      if (my === seq) err = x instanceof Error ? x.message : 'Couldn’t analyse this drive';
    }
  }
  $effect(() => {
    if (open && drive?.path) void load();
  });

  const COLORS = ['var(--accent)', 'oklch(0.7 0.15 160)', 'oklch(0.78 0.15 75)', 'oklch(0.68 0.17 28)', 'oklch(0.72 0.11 215)', 'oklch(0.66 0.13 330)'];
  const colorOf = (i: number, id?: string) => (id === 'other' || id === 'system' ? (id === 'system' ? 'oklch(0.62 0.02 250)' : 'var(--label-4)') : COLORS[i % COLORS.length]);

  const total = $derived(data?.total ?? drive?.total ?? null);
  const used = $derived(data?.used ?? (drive?.total && drive.free != null ? drive.total - drive.free : 0));
  const frac = $derived(total ? used / total : 0);
  const tone = $derived(frac > 0.95 ? 'bad' : frac > 0.85 ? 'warn' : 'accent');

  let tmW = $state(0);
  const tmH = $derived(Math.round(Math.min(300, Math.max(180, tmW * 0.62))));
  const tiles = $derived(data && tmW ? treemap(data.folders.slice(0, 9), (f) => f.size, tmW, tmH) : []);
  const fmax = $derived(Math.max(1, ...(data?.folders ?? []).map((f) => f.size)));

  const isFile = (p: string) => /\.[a-z0-9]{2,4}$/i.test(p) && !/\\(Program Files|AppData)/i.test(p);
  function openFolder(p: string) {
    haptic('tick');
    open = false;
    onopen(isFile(p) ? p.slice(0, p.lastIndexOf('\\')) || p : p);
  }
  const askCtx = $derived({
    topic: 'files.storage',
    title: drive?.name ?? 'Drive',
    data: { drive: drive?.name, total, free: data?.free ?? drive?.free, folders: (data?.folders ?? []).slice(0, 8).map((f) => ({ name: f.name, size: f.size, note: f.note })) },
  });
</script>

<Sheet bind:open title={drive?.name ?? 'Storage'} subtitle={data?.scanned_ms ? `Analysed ${when(data.scanned_ms).replace(/^Today /, 'at ')}` : 'Storage'} detents={['large']}>
  {#if drive}
    <section class="st-head">
      <p class="st-big">
        <span class="st-num">{bytes(used, 0)}</span>
        <span class="st-of">used of {bytes(total, 0)}</span>
      </p>
      {#if data}
        <div class="st-bar" role="img" aria-label="Storage by category">
          {#each data.categories as c, i (c.id)}
            <span style="flex:{c.size}; background:{colorOf(i, c.id)}"></span>
          {/each}
          <span class="st-free" style="flex:{Math.max(0, (total ?? 0) - used)}"></span>
        </div>
        <ul class="st-legend">
          {#each data.categories as c, i (c.id)}
            <li><span class="dot" style="background:{colorOf(i, c.id)}"></span>{c.label}<span class="sz">{bytes(c.size, 0)}</span></li>
          {/each}
          {#if total}<li><span class="dot free"></span>Free<span class="sz">{bytes(total - used, 0)}</span></li>{/if}
        </ul>
      {:else if err}
        <p class="st-err">{err} <Button variant="plain" size="sm" onclick={load}>Retry</Button></p>
      {:else}
        <Skeleton w="100%" h={22} r="7px" delay={0} />
        <div class="st-sk-leg"><Skeleton w="30%" h={12} r="6px" delay={0} /><Skeleton w="26%" h={12} r="6px" delay={0} /><Skeleton w="34%" h={12} r="6px" delay={0} /></div>
      {/if}
      {#if frac > 0.85}
        <div class="st-warn tone-{tone}">
          <Icon name="warning" size={16} stroke={2.2} />
          <span>{frac > 0.95 ? 'Almost full.' : 'Running low.'} Windows needs about 10% free to update and stay fast.</span>
        </div>
      {/if}
    </section>

    <div class="st-ai">
      {#if aiOn && nonce}
        <AiAnswer context={askCtx} question="What's using the most space on this drive and what can I safely clear?" title="Storage advice" {nonce} onclose={() => (nonce = 0)} />
      {:else}
        <div class="st-btns">
          {#if aiOn}<Button variant="tinted" icon="sparkle" disabled={!data} onclick={() => (nonce = Date.now())}>Explain My Storage</Button>{/if}
          <Button variant="gray" icon="wand" onclick={() => ((open = false), oncleanup())}>Free Up Space</Button>
        </div>
      {/if}
    </div>

    <h3 class="t-eyebrow st-h">Largest Items</h3>
    <div class="st-tm" bind:clientWidth={tmW} style="height:{tmH}px">
      {#if !data}
        <Skeleton w="100%" h={tmH || 200} r="14px" delay={0} />
      {:else}
        {#each tiles as t, i (t.item.path)}
          <Pressable
            class="st-tile"
            style="left:{t.x}px; top:{t.y}px; width:{t.w}px; height:{t.h}px; --c:{COLORS[i % COLORS.length]}"
            onclick={() => openFolder(t.item.path)}
            label="{t.item.name}, {bytes(t.item.size)}"
          >
            {#if t.w > 54 && t.h > 42}
              <span class="tn">{t.item.name}</span>
              <span class="ts">{bytes(t.item.size, 0)}</span>
            {/if}
          </Pressable>
        {/each}
      {/if}
    </div>

    {#if data}
      <ListGroup>
        {#each data.folders as f (f.path)}
          <Pressable class="st-row" feedback="highlight" onclick={() => openFolder(f.path)} label="{f.name}, {bytes(f.size)}">
            <FileIcon kind={isFile(f.path) ? 'other' : 'folder'} size={30} />
            <span class="sr-m">
              <span class="sr-t"><span class="sr-n">{f.name}</span><span class="sr-v">{bytes(f.size, f.size > 10e9 ? 0 : 1)}</span></span>
              <span class="sr-b"><span style="transform:scaleX({Math.max(0.015, f.size / fmax)})"></span></span>
              <span class="sr-s">{f.note ? `${f.note} · ` : ''}{f.items > 1 ? `${f.items.toLocaleString()} items` : 'File'}</span>
            </span>
            <span class="sr-c" aria-hidden="true"><Icon name="chevron-right" size={14} stroke={2.25} /></span>
          </Pressable>
        {/each}
      </ListGroup>
    {/if}
  {/if}
</Sheet>

<style>
  .st-head {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 14px var(--sp-4) 16px;
    margin-bottom: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
  }
  .st-big {
    display: flex;
    align-items: baseline;
    gap: 8px;
    flex-wrap: wrap;
  }
  .st-num {
    font-size: 28px;
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
    color: var(--label);
    font-variant-numeric: tabular-nums;
  }
  .st-of {
    font-size: var(--fs-subhead);
    color: var(--label-3);
  }
  .st-bar {
    display: flex;
    gap: 2px;
    height: 22px;
    border-radius: 7px;
    overflow: hidden;
    background: var(--track);
  }
  .st-bar > span {
    min-width: 3px;
  }
  .st-bar > .st-free {
    background: var(--track);
  }
  .st-legend {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 14px;
    list-style: none;
    margin: 0;
    padding: 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .st-legend li {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .st-legend .sz {
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
  }
  .dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
  }
  .dot.free {
    background: var(--track);
    box-shadow: inset 0 0 0 1px var(--separator);
  }
  .st-sk-leg {
    display: flex;
    gap: 10px;
  }
  .st-err {
    font-size: var(--fs-subhead);
    color: var(--bad);
  }
  .st-warn {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 10px 12px;
    border-radius: 12px;
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label);
    background: color-mix(in oklch, var(--tone) 14%, transparent);
  }
  .st-warn :global(svg) {
    color: var(--tone);
    flex: none;
    margin-top: 1px;
  }
  .tone-warn {
    --tone: var(--warn);
  }
  .tone-bad {
    --tone: var(--bad);
  }
  .tone-accent {
    --tone: var(--accent);
  }
  .st-ai {
    margin-bottom: var(--sp-5);
  }
  .st-btns {
    display: grid;
    grid-template-columns: 1fr;
    gap: 10px;
  }
  .st-h {
    padding: 0 var(--sp-4) 8px;
  }
  .st-tm {
    position: relative;
    margin-bottom: var(--sp-5);
    border-radius: 14px;
    overflow: hidden;
  }
  .st-tm :global(.st-tile) {
    position: absolute !important;
    display: flex !important;
    flex-direction: column;
    justify-content: flex-end;
    align-items: flex-start;
    gap: 1px;
    padding: 7px 8px !important;
    box-sizing: border-box;
    border: 1.5px solid var(--bg-grouped, var(--bg));
    border-radius: 6px;
    background: color-mix(in oklch, var(--c) 82%, var(--surface));
    color: #fff;
    text-align: left;
    overflow: hidden;
    animation: st-in 420ms var(--ease-out) both;
  }
  @keyframes st-in {
    from {
      opacity: 0;
      transform: scale(0.96);
    }
  }
  .tn {
    max-width: 100%;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-shadow: 0 1px 2px rgb(0 0 0 / 0.2);
  }
  .ts {
    font-size: var(--fs-caption2);
    opacity: 0.88;
    font-variant-numeric: tabular-nums;
  }
  :global(.st-row) {
    display: flex !important;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 64px;
    padding: 9px var(--sp-4) !important;
    position: relative;
    text-align: left;
  }
  :global(.st-row + .st-row)::before {
    content: '';
    position: absolute;
    left: calc(var(--sp-4) + 42px);
    right: 0;
    top: 0;
    border-top: 0.5px solid var(--separator);
  }
  .sr-m {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .sr-t {
    display: flex;
    align-items: baseline;
    gap: 8px;
  }
  .sr-n {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-body);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sr-v {
    flex: none;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }
  .sr-b {
    display: block;
    height: 4px;
    border-radius: 2px;
    background: var(--track);
    overflow: hidden;
  }
  .sr-b > span {
    display: block;
    height: 100%;
    background: var(--accent);
    border-radius: 2px;
    transform-origin: left;
  }
  .sr-s {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .sr-c {
    flex: none;
    color: var(--label-4);
    display: grid;
  }
  :global([data-motion='reduce']) .st-tm :global(.st-tile) {
    animation: none;
  }
</style>
