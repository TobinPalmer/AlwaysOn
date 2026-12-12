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
  import { treemap, type Tile } from './treemap';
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
    trail = [];
    level = null;
    levelErr = null;
    pop = null;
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

  // ------------------------------------------------ drill-down: tap a folder tile/row to see inside it
  type Folder = Usage['folders'][number];
  type Item = Folder & { rest?: Folder[] };
  let trail = $state<{ name: string; path: string }[]>([]);
  let level = $state<Usage | null>(null);
  let levelErr = $state<string | null>(null);
  let lseq = 0;
  const view = $derived(trail.length ? level : data);
  async function loadLevel(path: string) {
    const my = ++lseq;
    level = null;
    levelErr = null;
    try {
      const u = await api.get<Usage>('/files/usage', { query: { path }, timeoutMs: 60_000 });
      if (my === lseq) level = u;
    } catch (x) {
      if (my === lseq) levelErr = x instanceof Error ? x.message : 'Couldn’t analyse this folder';
    }
  }
  const fileLike = (f: Folder) => f.items <= 1 && isFile(f.path);
  function drill(f: Folder) {
    pop = null;
    if (fileLike(f)) return openFolder(f.path);
    haptic('select');
    trail = [...trail, { name: f.name, path: f.path }];
    void loadLevel(f.path);
  }
  function crumb(i: number) {
    pop = null;
    if (i === trail.length - 1) return;
    haptic('tick');
    trail = trail.slice(0, i + 1);
    if (trail.length) void loadLevel(trail[i].path);
    else {
      lseq++;
      level = null;
      levelErr = null;
    }
  }

  // Every tile gets a label: if the smallest tiles would be too small to name, fold them into one
  // labelled "N more" tile (tap it for the list) rather than leaving anonymous colour blocks.
  const MIN_W = 58;
  const MIN_H = 40;
  function layout(folders: Folder[], w: number, h: number) {
    const list = folders.filter((f) => f.size > 0).sort((a, b) => b.size - a.size).slice(0, 12);
    let best: Tile<Item>[] = [];
    for (let k = list.length; k >= 1; k--) {
      const rest = list.slice(k);
      const items: Item[] = list.slice(0, k);
      if (rest.length === 1) continue; // one leftover is better shown as itself
      if (rest.length) items.push({ name: `${rest.length} more`, path: '\u0000other', size: rest.reduce((n, f) => n + f.size, 0), items: rest.reduce((n, f) => n + f.items, 0), rest });
      best = treemap(items, (f) => f.size, w, h);
      if (best.every((t) => t.w >= MIN_W && t.h >= MIN_H)) return best;
    }
    return best;
  }
  const tiles = $derived(view && tmW ? layout(view.folders, tmW, tmH) : []);
  const fmax = $derived(Math.max(1, ...(view?.folders ?? []).map((f) => f.size)));
  const viewSize = $derived(trail.length ? (view?.folders ?? []).reduce((n, f) => n + f.size, 0) : 0);

  /** the "N more" tile's popover: names + sizes of what it folds, each one drillable */
  let pop = $state<{ x: number; y: number; up: boolean; room: number; items: Folder[] } | null>(null);
  function tap(t: (typeof tiles)[number]) {
    if (!t.item.rest) return drill(t.item);
    haptic('light');
    // open toward whichever side has more room, and cap the height to that room so it never clips
    const up = t.y > tmH - (t.y + t.h);
    const room = Math.max(80, (up ? t.y : tmH - (t.y + t.h)) - 12);
    pop = pop?.items === t.item.rest ? null : { x: Math.min(Math.max(t.x + t.w / 2, 120), tmW - 120), y: up ? t.y : t.y + t.h, up, room, items: t.item.rest };
  }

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

    {#if trail.length}
      <nav class="st-crumbs" aria-label="Folder path">
        <Pressable class="st-back" haptic={false} onclick={() => crumb(trail.length - 2)} label="Back to {trail.length > 1 ? trail[trail.length - 2].name : drive.name}">
          <Icon name="chevron-left" size={17} stroke={2.4} />
        </Pressable>
        <div class="st-path">
          <Pressable class="st-crumb" haptic={false} onclick={() => crumb(-1)}>{drive.path?.replace(/[\\/]+$/, '') || drive.name}</Pressable>
          {#each trail as c, i (c.path)}
            <span class="st-sep" aria-hidden="true">›</span>
            <Pressable class="st-crumb {i === trail.length - 1 ? 'cur' : ''}" haptic={false} onclick={() => crumb(i)} label={c.name}>{c.name}</Pressable>
          {/each}
        </div>
        <Button variant="plain" size="sm" onclick={() => openFolder(trail[trail.length - 1].path)}>Open</Button>
      </nav>
      {#if view}<p class="st-lvl">{bytes(viewSize, 0)} in the largest {view.folders.length === 1 ? 'item' : `${view.folders.length} items`}</p>{/if}
    {:else}
      <h3 class="t-eyebrow st-h">Largest Items</h3>
    {/if}
    <div class="st-tm" data-chart bind:clientWidth={tmW} style="height:{tmH}px">
      {#if levelErr && trail.length}
        <div class="st-lerr"><Icon name="warning" size={18} /><span>{levelErr}</span><Button variant="plain" size="sm" onclick={() => loadLevel(trail[trail.length - 1].path)}>Retry</Button></div>
      {:else if !view}
        <Skeleton w="100%" h={tmH || 200} r="14px" delay={0} />
      {:else if !tiles.length}
        <div class="st-lerr"><Icon name="folder" size={18} /><span>Nothing here takes up space</span></div>
      {:else}
        {#each tiles as t, i (t.item.path)}
          <Pressable
            class="st-tile {t.item.rest ? 'more' : ''}"
            style="left:{t.x}px; top:{t.y}px; width:{t.w}px; height:{t.h}px; --c:{t.item.rest ? 'oklch(0.6 0.02 250)' : COLORS[i % COLORS.length]}"
            haptic={false}
            onclick={() => tap(t)}
            label="{t.item.rest ? `${t.item.rest.length} smaller items: ${t.item.rest.map((f) => f.name).join(', ')}` : t.item.name}, {bytes(t.item.size)}"
          >
            {#if t.w >= 40 && t.h >= 30}
              <span class="tn">{t.item.name}</span>
              <span class="ts">{bytes(t.item.size, 0)}</span>
            {/if}
          </Pressable>
        {/each}
        {#if pop}
          <button class="st-scrim" aria-label="Close" onclick={() => (pop = null)}></button>
          <div class="st-pop" class:up={pop.up} style="left:{pop.x}px; top:{pop.y}px; max-height:{pop.room}px" role="dialog" aria-label="Smaller items">
            {#each pop.items as f (f.path)}
              <Pressable class="st-pi" feedback="highlight" onclick={() => drill(f)} label="{f.name}, {bytes(f.size)}">
                <span class="pn">{f.name}</span><span class="ps">{bytes(f.size, f.size > 10e9 ? 0 : 1)}</span>
              </Pressable>
            {/each}
          </div>
        {/if}
      {/if}
    </div>

    {#if view}
      <ListGroup>
        {#each view.folders as f (f.path)}
          <Pressable class="st-row" feedback="highlight" onclick={() => drill(f)} label="{f.name}, {bytes(f.size)}">
            <FileIcon kind={fileLike(f) ? 'other' : 'folder'} size={30} />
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
  .st-crumbs {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 0 var(--sp-2) 2px 0;
  }
  .st-crumbs :global(.st-back) {
    display: grid !important;
    place-items: center;
    flex: none;
    width: 36px;
    height: 36px;
    border-radius: 18px;
    color: var(--accent);
  }
  .st-path {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 4px;
    overflow-x: auto;
    scrollbar-width: none;
    white-space: nowrap;
    mask-image: linear-gradient(to right, transparent, #000 10px);
    direction: rtl;
  }
  .st-path > :global(*) {
    direction: ltr;
  }
  .st-path :global(.st-crumb) {
    flex: none;
    padding: 6px 2px !important;
    font-size: var(--fs-subhead);
    color: var(--accent);
  }
  .st-path :global(.st-crumb.cur) {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .st-sep {
    flex: none;
    color: var(--label-3);
  }
  .st-lvl {
    padding: 0 var(--sp-4) 10px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .st-lerr {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    height: 100%;
    border-radius: 14px;
    background: var(--surface);
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .st-tm :global(.st-tile.more) {
    background: color-mix(in oklch, var(--c) 70%, var(--surface));
  }
  .st-scrim {
    position: absolute;
    inset: 0;
    border: 0;
    background: rgb(0 0 0 / 0.18);
    z-index: 1;
  }
  .st-pop {
    position: absolute;
    z-index: 2;
    width: 230px;
    overflow-y: auto;
    transform: translate(-50%, 8px);
    padding: 4px 0;
    border-radius: 14px;
    background: var(--bg-elevated, var(--surface));
    box-shadow: 0 10px 30px rgb(0 0 0 / 0.28);
    animation: st-pop 180ms var(--ease-out) both;
  }
  .st-pop.up {
    transform: translate(-50%, calc(-100% - 8px));
  }
  @keyframes st-pop {
    from {
      opacity: 0;
    }
  }
  .st-pop :global(.st-pi) {
    display: flex !important;
    align-items: baseline;
    gap: 10px;
    width: 100%;
    padding: 10px 14px !important;
    text-align: left;
  }
  .pn {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--fs-subhead);
    color: var(--label);
  }
  .ps {
    flex: none;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }
</style>
