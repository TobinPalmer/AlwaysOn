<!--
  Move / Copy destination picker (iOS Files "Move" sheet): quick locations and drives at the top
  level, then folder-by-folder navigation. The footer button acts on the folder being shown.
-->
<script lang="ts">
  import type { FileEntry, FileList, FileRoots } from '$lib/types/system';
  import type { IconName } from '$lib/ui/icons';
  import { api, ApiError } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import FileIcon from '../FileIcon.svelte';
  import FileThumb from '../FileThumb.svelte';
  import { baseName, crumbs, parentPath, sortEntries } from '../files';

  interface Props {
    open: boolean;
    op: 'move' | 'copy';
    items: FileEntry[];
    roots: FileRoots | null;
    /** folder to start in (usually the items' current folder) */
    start?: string | null;
    onpick: (dest: string) => void | Promise<unknown>;
  }
  let { open = $bindable(false), op, items, roots, start = null, onpick }: Props = $props();

  const QUICK_GLYPH: Record<string, IconName> = {
    desktop: 'screen', downloads: 'download', documents: 'file', pictures: 'image', videos: 'play', music: 'music', home: 'user',
  };

  let cur = $state<string | null>(null);
  let dirs = $state<FileEntry[] | null>(null);
  let err = $state<string | null>(null);
  let busy = $state(false);
  let seq = 0;

  $effect(() => {
    if (open) {
      cur = start;
      busy = false;
    }
  });

  $effect(() => {
    const p = cur;
    dirs = null;
    err = null;
    if (!p || !open) return;
    const my = ++seq;
    api
      .get<FileList>('/files/list', { query: { path: p } })
      .then((l) => my === seq && (dirs = sortEntries(l.entries.filter((e) => e.kind === 'dir' && !e.hidden), 'name', false)))
      .catch((e) => my === seq && (err = e instanceof ApiError && e.status === 403 ? 'Windows won’t let AlwaysOn open this folder.' : 'Couldn’t open this folder.'));
  });

  const norm = (p: string) => p.replace(/[\\/]+$/, '').toLowerCase();
  const sameDir = $derived(!!cur && items.length > 0 && items.every((e) => norm(parentPath(e.path) ?? '') === norm(cur!)));
  const intoSelf = $derived(!!cur && items.some((e) => e.kind === 'dir' && (norm(cur!) === norm(e.path) || norm(cur!).startsWith(norm(e.path) + '\\') || norm(cur!).startsWith(norm(e.path) + '/'))));
  const blocked = (p: string) => items.some((e) => e.kind === 'dir' && norm(p) === norm(e.path));
  const trail = $derived(cur ? crumbs(cur, roots) : []);
  const here = $derived(cur ? (trail.at(-1)?.name ?? baseName(cur)) : '');
  const verb = $derived(op === 'move' ? 'Move' : 'Copy');
  const reason = $derived(!cur ? 'Choose a folder' : intoSelf ? `Can’t ${op} a folder into itself` : op === 'move' && sameDir ? `Already in ${here}` : '');

  function go(p: string | null) {
    haptic('tick');
    cur = p;
  }
  function up() {
    if (!cur) return;
    go(trail.length > 1 ? trail[trail.length - 2].path : null);
  }
  async function pick() {
    if (!cur || reason || busy) return;
    busy = true;
    try {
      await onpick(cur);
      open = false;
    } finally {
      busy = false;
    }
  }
  const what = $derived(items.length === 1 ? items[0].name : `${items.length} items`);
</script>

<Sheet bind:open title={cur ? here : `${verb} ${items.length === 1 ? 'Item' : `${items.length} Items`}`} subtitle={cur ? `${verb} “${what}” here` : what} detents={['large']}>
  {#snippet leading()}
    {#if cur}
      <Button variant="plain" round icon="chevron-left" label="Back" onclick={up} />
    {/if}
  {/snippet}

  {#if items.length}
    <div class="fpk-items" aria-hidden="true">
      {#each items.slice(0, 4) as e, i (e.path)}
        <span class="fpk-it" style="--i:{i}">
          {#if e.kind === 'dir'}<FileIcon kind="folder" size={34} />{:else}<FileThumb entry={e} size={34} />{/if}
        </span>
      {/each}
      <span class="fpk-n">{what}</span>
    </div>
  {/if}

  {#if !cur}
    <ListGroup header="Locations">
      {#each (roots?.quick ?? []).filter((r) => r.path) as r (r.id)}
        <ListRow title={r.name} onclick={() => go(r.path)} chevron>
          {#snippet leading()}<FileIcon kind="folder" size={30} glyph={QUICK_GLYPH[r.id] ?? 'folder'} />{/snippet}
        </ListRow>
      {/each}
    </ListGroup>
    {#if roots && (roots.drives.length || roots.other.length)}
      <ListGroup header="Drives">
        {#each [...roots.drives, ...roots.other].filter((r) => r.path) as r (r.id)}
          <ListRow title={r.name} icon={r.kind === 'wsl' ? 'terminal' : 'disk'} iconTint={r.kind === 'wsl' ? 'good' : 'neutral'} onclick={() => go(r.path)} chevron />
        {/each}
      </ListGroup>
    {/if}
  {:else}
    {#if trail.length > 1}
      <nav class="fpk-crumbs" aria-label="Folder path">
        {#each trail as c, i (c.path)}
          {#if i > 0}<span class="fpk-sep" aria-hidden="true"><Icon name="chevron-right" size={11} stroke={2.4} /></span>{/if}
          {#if i === trail.length - 1}
            <span class="fpk-c cur">{c.name}</span>
          {:else}
            <Pressable class="fpk-c" onclick={() => go(c.path)} label="Go to {c.name}">{c.name}</Pressable>
          {/if}
        {/each}
      </nav>
    {/if}
    <ListGroup>
      {#if err}
        <div class="fpk-msg">{err}</div>
      {:else if !dirs}
        {#each [0, 1, 2, 3] as i (i)}
          <div class="fpk-sk"><Skeleton w={30} h={30} r="8px" delay={0} /><Skeleton w="{38 + ((i * 19) % 34)}%" h={14} r="7px" delay={0} /></div>
        {/each}
      {:else if !dirs.length}
        <div class="fpk-msg">No folders inside {here}</div>
      {:else}
        {#each dirs as d (d.path)}
          <ListRow title={d.name} onclick={() => go(d.path)} chevron disabled={blocked(d.path)} subtitle={blocked(d.path) ? 'Selected' : undefined}>
            {#snippet leading()}<FileIcon kind="folder" size={30} />{/snippet}
          </ListRow>
        {/each}
      {/if}
    </ListGroup>
  {/if}

  {#snippet footer()}
    <div class="fpk-foot">
      {#if reason && cur}<p class="fpk-why">{reason}</p>{/if}
      <Button full size="lg" icon={op === 'move' ? 'folder' : 'copy'} loading={busy} disabled={!!reason} onclick={pick}>
        {cur ? `${verb} to ${here}` : `${verb} Here`}
      </Button>
    </div>
  {/snippet}
</Sheet>

<style>
  .fpk-items {
    display: flex;
    align-items: center;
    gap: 0;
    padding: 2px 4px var(--sp-4);
  }
  .fpk-it {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 10px;
    background: var(--surface);
    box-shadow: 0 0 0 2px var(--bg-grouped, var(--bg)), var(--shadow-card);
    transform: rotate(calc((var(--i) - 1) * 4deg));
  }
  .fpk-it + .fpk-it {
    margin-left: -16px;
  }
  .fpk-n {
    margin-left: 12px;
    min-width: 0;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .fpk-crumbs {
    display: flex;
    align-items: center;
    gap: 2px;
    overflow-x: auto;
    padding: 0 0 var(--sp-3);
    scrollbar-width: none;
    white-space: nowrap;
  }
  .fpk-crumbs::-webkit-scrollbar {
    display: none;
  }
  .fpk-crumbs :global(.fpk-c),
  .fpk-c {
    flex: none;
    display: inline-flex;
    align-items: center;
    min-height: 30px;
    padding: 0 8px;
    border-radius: var(--r-pill);
    font-size: var(--fs-footnote);
    color: var(--accent);
  }
  .fpk-c.cur {
    color: var(--label);
    font-weight: var(--w-semibold);
    background: var(--fill-3);
  }
  .fpk-sep {
    color: var(--label-4);
    display: grid;
  }
  .fpk-sk {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: var(--row-h, 52px);
    padding: 6px var(--sp-4);
  }
  .fpk-msg {
    padding: 18px var(--sp-4);
    font-size: var(--fs-subhead);
    color: var(--label-3);
    text-align: center;
  }
  .fpk-foot {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .fpk-why {
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
</style>
