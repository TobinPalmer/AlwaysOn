<!--
  AI cleanup proposal, three ways in: Biggest Wins (installers + duplicate copies + big stale files,
  largest first), old Installers in Downloads, and Duplicates (/files/duplicates, backend gap).
  Everything is pre-checked, one Confirm moves the checked items to the Recycle Bin
  (/files/delete) and the toast offers Undo (/files/restore).
-->
<script lang="ts" module>
  import type { FileEntry } from '$lib/types/system';

  export type CleanupView = 'biggest' | 'installers' | 'duplicates';
  /** proposed GET /files/duplicates?path=&min_size= */
  export interface DupGroup {
    size: number;
    /** path of the copy we suggest keeping */
    keep: string;
    entries: FileEntry[];
  }
  export interface DupResult {
    path: string | null;
    groups: DupGroup[];
    wasted: number;
    scanned: number;
    elapsed_ms: number;
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import type { FileList, FileRoot } from '$lib/types/system';
  import { api, ApiError } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { bytes } from '$lib/core/format';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import AiAnswer from '../AiAnswer.svelte';
  import FileThumb from '../FileThumb.svelte';
  import { CLEANUP_DAYS, KIND_LABEL, age, baseName, cleanupCandidates, installerLike, kindOf, parentPath } from '../files';
  import { trash } from './ops';

  interface Props {
    open: boolean;
    /** folder to clean (Downloads) */
    dir: string | null;
    aiOn: boolean;
    /** which list to show first */
    view?: CleanupView;
    /** drive the duplicate scan / "biggest wins" are about (null = every fixed drive) */
    scope?: FileRoot | null;
    onchange?: () => void;
  }
  let { open = $bindable(false), dir, aiOn, view = 'installers', scope = null, onchange }: Props = $props();

  type Tag = 'installer' | 'duplicate' | 'stale';
  interface Cand {
    e: FileEntry;
    tag: Tag;
    why: string;
  }

  const DUP_MIN = 1024 * 1024;
  const STALE_MIN = 100 * 1024 * 1024;
  const BIGGEST_MAX = 10;

  let tab = $state<CleanupView>('installers');
  let listing = $state<FileEntry[] | null>(null);
  let dup = $state<DupResult | null>(null);
  let listErr = $state<string | null>(null);
  let dupErr = $state<string | null>(null);
  let dupMissing = $state(false);
  let settled = $state(false);
  let picked = $state<Record<string, boolean>>({});
  let asked = $state<Partial<Record<CleanupView, number>>>({});
  let busy = $state(false);
  let seq = 0;

  const msg = (x: unknown, fb: string) => (x instanceof Error ? x.message : fb);

  async function load() {
    if (!dir) return;
    const my = ++seq;
    listing = null;
    dup = null;
    listErr = dupErr = null;
    dupMissing = false;
    settled = false;
    asked = {};
    const [l, d] = await Promise.allSettled([
      api.get<FileList>('/files/list', { query: { path: dir } }),
      api.get<DupResult>('/files/duplicates', { query: { ...(scope?.path ? { path: scope.path } : {}), min_size: DUP_MIN } }),
    ]);
    if (my !== seq) return;
    if (l.status === 'fulfilled') listing = l.value.entries;
    else listErr = msg(l.reason, 'Couldn’t look in this folder');
    if (d.status === 'fulfilled') dup = d.value;
    else if (d.reason instanceof ApiError && (d.reason.status === 404 || d.reason.status === 501)) dupMissing = true;
    else dupErr = msg(d.reason, 'Couldn’t look for duplicates');
    // everything starts checked: one tap frees the lot
    picked = Object.fromEntries([...installers, ...duplicates, ...stale].map((c) => [c.e.path, true]));
    settled = true;
  }
  $effect(() => {
    if (!open || !dir) return;
    tab = untrack(() => view);
    void load();
  });

  const folderOf = (p: string) => baseName(parentPath(p) ?? p);
  const installers = $derived<Cand[]>(
    cleanupCandidates(listing ?? []).map((e) => ({ e, tag: 'installer', why: `${KIND_LABEL[kindOf(e)]} · ${age(e.modified_ms)} old` })),
  );
  const duplicates = $derived<Cand[]>(
    (dup?.groups ?? [])
      .flatMap((g) => g.entries.filter((x) => x.path !== g.keep).map((e): Cand => ({ e, tag: 'duplicate', why: `Copy in ${folderOf(e.path)} · original stays in ${folderOf(g.keep)}` })))
      .sort((a, b) => (b.e.size ?? 0) - (a.e.size ?? 0)),
  );
  const stale = $derived.by<Cand[]>(() => {
    const cutoff = Date.now() - CLEANUP_DAYS * 86400e3;
    return (listing ?? [])
      .filter((e) => e.kind !== 'dir' && !installerLike(e) && (e.size ?? 0) >= STALE_MIN && (e.modified_ms ?? Date.now()) < cutoff)
      .map((e): Cand => ({ e, tag: 'stale', why: `Untouched for ${age(e.modified_ms)}` }));
  });
  const biggest = $derived.by<Cand[]>(() => {
    const seen = new Set<string>();
    return [...duplicates, ...installers, ...stale]
      .filter((c) => (seen.has(c.e.path) ? false : (seen.add(c.e.path), true)))
      .sort((a, b) => (b.e.size ?? 0) - (a.e.size ?? 0))
      .slice(0, BIGGEST_MAX);
  });
  const lists = $derived<Record<CleanupView, Cand[]>>({ biggest, installers, duplicates });

  const items = $derived<Cand[] | null>(!settled ? null : lists[tab]);
  const tabErr = $derived(
    tab === 'installers' ? listErr : tab === 'duplicates' ? dupErr : listErr && (dupErr || dupMissing) ? listErr : null,
  );
  const chosen = $derived((items ?? []).filter((c) => picked[c.e.path]).map((c) => c.e));
  const size = $derived(chosen.reduce((n, e) => n + (e.size ?? 0), 0));
  const all = $derived(!!items?.length && chosen.length === items.length);
  const totalAll = $derived((items ?? []).reduce((n, c) => n + (c.e.size ?? 0), 0));
  const where = $derived(dir ? baseName(dir) : 'Downloads');
  const on = $derived(scope?.name ?? 'your PC');

  const SUBTITLE: Record<CleanupView, (w: string, o: string) => string> = {
    biggest: (_w, o) => `Biggest wins on ${o}`,
    installers: (w) => `Old installers in ${w}`,
    duplicates: (_w, o) => `Duplicate copies on ${o}`,
  };
  const noun = (n: number) =>
    tab === 'installers' ? `installer${n === 1 ? '' : 's'} older than ${CLEANUP_DAYS} days` : tab === 'duplicates' ? `extra ${n === 1 ? 'copy' : 'copies'} · originals stay` : `file${n === 1 ? '' : 's'} that free the most space`;
  const QUESTION: Record<CleanupView, string> = {
    biggest: 'Which of these are safe to move to the Recycle Bin, and why these first? Keep it short.',
    installers: 'Are these installers in Downloads safe to move to the Recycle Bin? Keep it short.',
    duplicates: 'Are these duplicate copies safe to remove, and which copy stays? Keep it short.',
  };

  // explain each list once, the first time it is shown with something in it
  $effect(() => {
    if (!aiOn || !open || !items?.length) return;
    const t = tab;
    if (!untrack(() => asked[t])) asked[t] = Date.now();
  });

  function toggle(e: FileEntry) {
    haptic('select');
    picked[e.path] = !picked[e.path];
  }
  function toggleAll() {
    haptic('select');
    const v = !all;
    for (const c of items ?? []) picked[c.e.path] = v;
  }
  async function confirm() {
    if (!chosen.length || busy) return;
    busy = true;
    const kind = tab === 'installers' ? 'installers' : tab === 'duplicates' ? 'duplicate copies' : 'files';
    const ok = await trash(chosen, () => onchange?.(), { what: chosen.length === 1 ? `“${chosen[0].name}”` : `${chosen.length} ${kind}` });
    busy = false;
    if (ok) open = false;
  }
  const REASON: Record<Tag, string> = { installer: 'Old installer', duplicate: 'Duplicate copy', stale: 'Large, untouched' };
  const askCtx = $derived({
    topic: 'files.cleanup',
    title: `${tab === 'installers' ? where : on} cleanup`,
    data: {
      kind: tab,
      folder: where,
      drive: scope?.name ?? null,
      total: totalAll,
      items: (items ?? []).map((c) => ({
        name: c.e.name,
        size: c.e.size ?? 0,
        age_days: Math.floor((Date.now() - (c.e.modified_ms ?? Date.now())) / 86400e3),
        reason: REASON[c.tag],
      })),
    },
  });
</script>

<Sheet bind:open title="Free Up Space" subtitle={SUBTITLE[tab](where, on)} detents={['large']}>

  <div class="cl-seg">
    <Segmented
      bind:value={tab}
      size="sm"
      label="What to clean up"
      options={[
        { value: 'biggest', label: 'Biggest Wins' },
        { value: 'installers', label: 'Installers' },
        { value: 'duplicates', label: 'Duplicates' },
      ]}
    />
  </div>

  {#if tab === 'duplicates' && dupMissing}
    <EmptyState icon="copy" title="Duplicate finder needs an update" body="Update AlwaysOn on your PC to find duplicate copies. Installers and big files still work." action={{ label: 'Show Biggest Wins', onclick: () => (tab = 'biggest'), variant: 'tinted' }} />
  {:else if tabErr}
    <EmptyState compact icon="warning" tone="warn" title="Couldn’t check {tab === 'installers' ? where : on}" body={tabErr} action={{ label: 'Try Again', onclick: load, icon: 'refresh', variant: 'tinted' }} />
  {:else if items && !items.length}
    {#if tab === 'installers'}
      <EmptyState icon="check-circle" tone="good" title="Nothing to clear" body="There are no installers older than {CLEANUP_DAYS} days in {where}." />
    {:else if tab === 'duplicates'}
      <EmptyState icon="check-circle" tone="good" title="No duplicates" body="Every file over 1 MB on {on} is one of a kind." />
    {:else}
      <EmptyState icon="check-circle" tone="good" title="Nothing big to clear" body="No old installers, duplicate copies or large forgotten files on {on}." />
    {/if}
  {:else}
    <section class="cl-hero">
      <span class="cl-ic" aria-hidden="true"><Icon name={tab === 'duplicates' ? 'copy' : 'wand'} size={22} stroke={2} /></span>
      <div class="cl-t">
        {#if items}
          <p class="cl-big">{bytes(size)}</p>
          <p class="cl-sub">{chosen.length} of {items.length} {noun(items.length)}</p>
        {:else}
          <Skeleton w={120} h={28} r="8px" delay={0} />
          <Skeleton w={200} h={13} r="6px" delay={0} />
        {/if}
      </div>
    </section>

    {#if aiOn && asked[tab]}
      {#key tab}
        <div class="cl-ai"><AiAnswer context={askCtx} question={QUESTION[tab]} title="Why these" nonce={asked[tab] ?? 0} /></div>
      {/key}
    {/if}

    {#if items?.length}
      <div class="cl-bar">
        <Button variant="plain" size="sm" onclick={toggleAll}>{all ? 'Deselect All' : 'Select All'}</Button>
        <span class="cl-count">{items.length} {noun(items.length)}</span>
      </div>
    {/if}
    <div class="cl-list surface">
      {#if !items}
        {#each [0, 1, 2, 3, 4] as i (i)}
          <div class="cl-row sk"><Skeleton w={24} h={24} r="12px" delay={0} /><Skeleton w={36} h={36} r="9px" delay={0} /><span class="cl-m"><Skeleton w="{50 + ((i * 13) % 30)}%" h={14} r="7px" delay={0} /><Skeleton w="30%" h={11} r="6px" delay={0} /></span></div>
        {/each}
      {:else}
        {#each items as c (c.e.path)}
          <Pressable class="cl-row" feedback="highlight" role="switch" pressed={!!picked[c.e.path]} onclick={() => toggle(c.e)} label="{c.e.name}, {bytes(c.e.size)}, {c.why}">
            <span class="cl-ck" class:on={picked[c.e.path]} aria-hidden="true">{#if picked[c.e.path]}<Icon name="check" size={14} stroke={3} />{/if}</span>
            <FileThumb entry={c.e} size={36} radius={8} />
            <span class="cl-m">
              <span class="cl-n">{c.e.name}</span>
              <span class="cl-s">
                {#if tab === 'biggest'}<span class="cl-tag {c.tag}">{c.tag === 'installer' ? 'Installer' : c.tag === 'duplicate' ? 'Duplicate' : 'Old file'}</span>{/if}
                <span class="cl-w">{c.why}</span>
              </span>
            </span>
            <span class="cl-v">{bytes(c.e.size, 1)}</span>
          </Pressable>
        {/each}
      {/if}
    </div>
    <p class="cl-note">
      {#if tab === 'duplicates'}The copy in your library folder always stays.{' '}{/if}Items go to the Recycle Bin on your PC. You can undo right after, or restore them until the bin is emptied.
    </p>
  {/if}

  {#snippet footer()}
    {#if items?.length}
      <Button full size="lg" variant="destructive" icon="trash" loading={busy} disabled={!chosen.length} onclick={confirm}>
        {chosen.length ? `Move ${chosen.length} to Recycle Bin · ${bytes(size, 1)}` : 'Select Items to Remove'}
      </Button>
    {/if}
  {/snippet}
</Sheet>

<style>
  .cl-seg {
    margin-bottom: var(--sp-4);
  }
  .cl-hero {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 14px var(--sp-4);
    margin-bottom: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
  }
  .cl-ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 12px;
    color: var(--accent);
    background: var(--accent-soft);
  }
  .cl-t {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .cl-big {
    font-size: 28px;
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
    color: var(--label);
    font-variant-numeric: tabular-nums;
    line-height: 1.1;
  }
  .cl-sub {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .cl-ai {
    margin-bottom: var(--sp-4);
  }
  .cl-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 36px;
    padding: 0 var(--sp-4) 4px calc(var(--sp-4) - 10px);
  }
  .cl-count {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
  }
  .cl-list {
    border-radius: var(--r-card);
    overflow: hidden;
  }
  :global(.cl-row),
  .cl-row {
    display: flex !important;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 60px;
    padding: 8px var(--sp-4) !important;
    position: relative;
    text-align: left;
  }
  :global(.cl-row + .cl-row)::before,
  .cl-row + .cl-row::before {
    content: '';
    position: absolute;
    left: calc(var(--sp-4) + 84px);
    right: 0;
    top: 0;
    border-top: 0.5px solid var(--separator);
  }
  .cl-ck {
    flex: none;
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    box-shadow: inset 0 0 0 1.5px var(--label-4);
    color: #fff;
    transition: background 160ms var(--ease-out), box-shadow 160ms var(--ease-out);
  }
  .cl-ck.on {
    background: var(--accent);
    box-shadow: none;
  }
  .cl-m {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .cl-n {
    font-size: var(--fs-subhead);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .cl-s {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .cl-w {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .cl-tag {
    flex: none;
    padding: 1px 6px;
    border-radius: 5px;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    background: var(--fill-3);
  }
  .cl-tag.duplicate {
    color: var(--accent);
    background: var(--accent-soft);
  }
  .cl-v {
    flex: none;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    font-variant-numeric: tabular-nums;
  }
  .cl-note {
    padding: var(--sp-3) var(--sp-4) var(--sp-2);
    font-size: var(--fs-caption1);
    color: var(--label-3);
    text-align: center;
    line-height: 1.4;
  }
  :global([data-motion='reduce']) .cl-ck {
    transition: none;
  }
</style>
