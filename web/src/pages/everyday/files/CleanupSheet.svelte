<!--
  AI cleanup proposal: old installers in Downloads. Everything is pre-checked, one Confirm moves
  the checked items to the Recycle Bin (/files/delete) and the toast offers Undo (/files/restore).
-->
<script lang="ts">
  import type { FileEntry, FileList } from '$lib/types/system';
  import { api } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { bytes } from '$lib/core/format';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import AiAnswer from '../AiAnswer.svelte';
  import FileIcon from '../FileIcon.svelte';
  import { CLEANUP_DAYS, KIND_LABEL, age, baseName, cleanupCandidates, kindOf } from '../files';
  import { trash } from './ops';

  interface Props {
    open: boolean;
    /** folder to clean (Downloads) */
    dir: string | null;
    aiOn: boolean;
    onchange?: () => void;
  }
  let { open = $bindable(false), dir, aiOn, onchange }: Props = $props();

  let items = $state<FileEntry[] | null>(null);
  let picked = $state<Record<string, boolean>>({});
  let err = $state<string | null>(null);
  let busy = $state(false);
  let nonce = $state(0);
  let seq = 0;

  async function load() {
    if (!dir) return;
    const my = ++seq;
    items = null;
    err = null;
    nonce = 0;
    try {
      const l = await api.get<FileList>('/files/list', { query: { path: dir } });
      if (my !== seq) return;
      const c = cleanupCandidates(l.entries);
      picked = Object.fromEntries(c.map((e) => [e.path, true]));
      items = c;
      if (c.length && aiOn) nonce = Date.now();
    } catch (x) {
      if (my === seq) err = x instanceof Error ? x.message : 'Couldn’t look in this folder';
    }
  }
  $effect(() => {
    if (open && dir) void load();
  });

  const chosen = $derived((items ?? []).filter((e) => picked[e.path]));
  const size = $derived(chosen.reduce((n, e) => n + (e.size ?? 0), 0));
  const all = $derived(!!items?.length && chosen.length === items.length);
  const where = $derived(dir ? baseName(dir) : 'Downloads');
  const totalAll = $derived((items ?? []).reduce((n, e) => n + (e.size ?? 0), 0));

  function toggle(e: FileEntry) {
    haptic('select');
    picked[e.path] = !picked[e.path];
  }
  function toggleAll() {
    haptic('select');
    const v = !all;
    picked = Object.fromEntries((items ?? []).map((e) => [e.path, v]));
  }
  async function confirm() {
    if (!chosen.length || busy) return;
    busy = true;
    const ok = await trash(chosen, () => onchange?.(), { what: chosen.length === 1 ? `“${chosen[0].name}”` : `${chosen.length} installers` });
    busy = false;
    if (ok) open = false;
  }
  const askCtx = $derived({
    topic: 'files.cleanup',
    title: `${where} cleanup`,
    data: { folder: where, total: totalAll, items: (items ?? []).map((e) => ({ name: e.name, size: e.size ?? 0, age_days: Math.floor((Date.now() - (e.modified_ms ?? Date.now())) / 86400e3) })) },
  });
</script>

<Sheet bind:open title="Free Up Space" subtitle="Old installers in {where}" detents={['large']}>
  {#snippet trailing()}
    {#if items?.length}
      <Button variant="plain" size="sm" onclick={toggleAll}>{all ? 'Deselect All' : 'Select All'}</Button>
    {/if}
  {/snippet}

  {#if err}
    <EmptyState compact icon="warning" tone="warn" title="Couldn’t check {where}" body={err} action={{ label: 'Try Again', onclick: load, icon: 'refresh', variant: 'tinted' }} />
  {:else if items && !items.length}
    <EmptyState icon="check-circle" tone="good" title="Nothing to clear" body="There are no installers older than {CLEANUP_DAYS} days in {where}." />
  {:else}
    <section class="cl-hero">
      <span class="cl-ic" aria-hidden="true"><Icon name="wand" size={22} stroke={2} /></span>
      <div class="cl-t">
        {#if items}
          <p class="cl-big">{bytes(size)}</p>
          <p class="cl-sub">{chosen.length} of {items.length} installers older than {CLEANUP_DAYS} days</p>
        {:else}
          <Skeleton w={120} h={28} r="8px" delay={0} />
          <Skeleton w={200} h={13} r="6px" delay={0} />
        {/if}
      </div>
    </section>

    {#if aiOn && nonce}
      <div class="cl-ai"><AiAnswer context={askCtx} question="Are these installers in Downloads safe to move to the Recycle Bin? Keep it short." title="Why these" {nonce} /></div>
    {/if}

    <div class="cl-list surface">
      {#if !items}
        {#each [0, 1, 2, 3, 4] as i (i)}
          <div class="cl-row sk"><Skeleton w={24} h={24} r="12px" delay={0} /><Skeleton w={36} h={36} r="9px" delay={0} /><span class="cl-m"><Skeleton w="{50 + ((i * 13) % 30)}%" h={14} r="7px" delay={0} /><Skeleton w="30%" h={11} r="6px" delay={0} /></span></div>
        {/each}
      {:else}
        {#each items as e (e.path)}
          <Pressable class="cl-row" feedback="highlight" role="switch" pressed={!!picked[e.path]} onclick={() => toggle(e)} label="{e.name}, {bytes(e.size)}">
            <span class="cl-ck" class:on={picked[e.path]} aria-hidden="true">{#if picked[e.path]}<Icon name="check" size={14} stroke={3} />{/if}</span>
            <FileIcon kind={kindOf(e)} ext={e.ext} size={36} />
            <span class="cl-m">
              <span class="cl-n">{e.name}</span>
              <span class="cl-s">{KIND_LABEL[kindOf(e)]} · {age(e.modified_ms)} old</span>
            </span>
            <span class="cl-v">{bytes(e.size, 1)}</span>
          </Pressable>
        {/each}
      {/if}
    </div>
    <p class="cl-note">Items go to the Recycle Bin on your PC. You can undo right after, or restore them until the bin is emptied.</p>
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
    font-size: var(--fs-caption1);
    color: var(--label-3);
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
