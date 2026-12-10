<!--
  Browse the PC for a file to attach (shown inside AttachSheet's "A file…" page).
  Start: search box, Recent files, Places (Desktop, Documents, Downloads…) and drives.
  In a folder: folders first, then files; text files are read (first ~6k characters), images come
  in as photos, anything else is dimmed with the reason. GET /files/roots, /files/recent,
  /files/list, /files/search; the chosen file is read by context.ts (pcFile).
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Button from '$lib/ui/Button.svelte';
  import type { IconName } from '$lib/ui/icons';
  import { api, ApiError } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { ago, bytes } from '$lib/core/format';
  import type { FileEntry, FileList, FileRoot, FileRoots, FileSearchResult } from '$lib/types/system';
  import type { Attachment } from './store.svelte.js';
  import { canAttachFile, isImageFile, pcFile } from './context';

  interface Props {
    /** the chosen file, read and ready to attach */
    onpick: (a: Attachment) => void;
    /** current folder name (or null at the start), for the sheet title */
    folder?: string | null;
  }
  let { onpick, folder = $bindable(null) }: Props = $props();

  let roots = $state<FileRoots | null>(null);
  let recent = $state<FileEntry[]>([]);
  let path = $state<string | null>(null);
  let listing = $state<FileList | null>(null);
  let loading = $state(true);
  let err = $state<string | null>(null);
  let q = $state('');
  let hits = $state<FileEntry[] | null>(null);
  let searching = $state(false);
  let reading = $state<string | null>(null);
  let ctl: AbortController | null = null;

  const msg = (e: unknown) => (e instanceof ApiError && e.offline ? 'Can’t reach the PC right now.' : e instanceof Error ? e.message : 'Something went wrong.');

  async function start() {
    loading = true;
    err = null;
    try {
      const [r, rec] = await Promise.all([api.get<FileRoots>('/files/roots'), api.get<{ entries: FileEntry[] }>('/files/recent', { query: { limit: 30 } }).catch(() => ({ entries: [] }))]);
      roots = r;
      recent = rec.entries.filter(canAttachFile).slice(0, 6);
    } catch (e) {
      err = msg(e);
    } finally {
      loading = false;
    }
  }

  async function open(p: string | null, name?: string) {
    haptic('tick');
    q = '';
    hits = null;
    path = p;
    folder = p ? (name ?? p.split(/[\\/]/).filter(Boolean).pop() ?? p) : null;
    if (!p) {
      listing = null;
      return;
    }
    loading = true;
    err = null;
    try {
      const r = await api.get<FileList>('/files/list', { query: { path: p } });
      if (path === p) listing = r;
    } catch (e) {
      if (path === p) err = msg(e);
    } finally {
      if (path === p) loading = false;
    }
  }

  /** "‹ Back" from the sheet header: up one folder, or back to the start. */
  export function up(): boolean {
    if (!path) return false;
    const parent = listing?.parent ?? null;
    const isRoot = !!roots && [...roots.quick, ...roots.drives, ...roots.other].some((r) => r.path === path);
    void open(isRoot ? null : parent);
    return true;
  }

  // search (debounced) under the current folder, or the home folder at the start
  $effect(() => {
    const term = q.trim();
    const base = path ?? roots?.home ?? null;
    ctl?.abort();
    if (term.length < 2 || !base) {
      hits = null;
      searching = false;
      return;
    }
    searching = true;
    const c = new AbortController();
    ctl = c;
    const t = setTimeout(async () => {
      try {
        const r = await api.get<FileSearchResult>('/files/search', { query: { path: base, q: term, limit: 40 }, signal: c.signal });
        if (!c.signal.aborted) hits = r.results;
      } catch (e) {
        if (!c.signal.aborted) {
          hits = [];
          toast.error(msg(e));
        }
      } finally {
        if (!c.signal.aborted) searching = false;
      }
    }, 280);
    return () => {
      clearTimeout(t);
      c.abort();
    };
  });

  async function choose(e: FileEntry) {
    if (e.kind === 'dir') return open(e.path, e.name);
    if (!canAttachFile(e)) {
      haptic('warning');
      toast.show(`The assistant can read text files and images. ${e.name} is neither.`, { icon: 'info' });
      return;
    }
    if (reading) return;
    haptic('light');
    reading = e.path;
    try {
      const a = await pcFile(e);
      haptic('success');
      onpick(a);
    } catch (x) {
      haptic('error');
      toast.error(msg(x));
    } finally {
      reading = null;
    }
  }

  const ROOT_ICON: Record<string, IconName> = { desktop: 'desktop', documents: 'file', downloads: 'download', pictures: 'image', videos: 'film', music: 'music', home: 'home' };
  const rootIcon = (r: FileRoot): IconName => (r.kind === 'drive' || r.kind === 'removable' ? 'disk' : r.kind === 'wsl' ? 'terminal' : (ROOT_ICON[r.id] ?? 'folder'));
  const fileIcon = (e: FileEntry): IconName =>
    e.kind === 'dir' ? 'folder' : isImageFile(e) ? 'image' : /^(log|txt|md)$/.test(e.ext ?? '') ? 'text' : /^(ps1|bat|cmd|sh|py|js|ts|json|toml|ya?ml|xml|ini|cfg|conf)$/.test(e.ext ?? '') ? 'terminal' : 'file';
  const sub = (e: FileEntry) =>
    e.kind === 'dir' ? (e.modified_ms ? ago(e.modified_ms) : 'Folder') : !canAttachFile(e) ? 'Can’t read this kind of file' : [e.size != null ? bytes(e.size) : '', e.modified_ms ? ago(e.modified_ms) : ''].filter(Boolean).join(' · ');

  const places = $derived(roots ? roots.quick.filter((r) => r.path && r.kind !== 'recent') : []);
  const drives = $derived(roots ? [...roots.drives, ...roots.other].filter((r) => r.path) : []);
  const entries = $derived((listing?.entries ?? []).filter((e) => !e.hidden));

  $effect(() => {
    void start();
  });
</script>

{#snippet row(e: FileEntry)}
  {@const ok = e.kind === 'dir' || canAttachFile(e)}
  <Pressable class="frow" onclick={() => choose(e)} haptic={false} feedback="highlight" label="{e.name}{ok ? '' : ', can’t be attached'}">
    <span class="fi" class:dir={e.kind === 'dir'} class:dim={!ok} aria-hidden="true"><Icon name={fileIcon(e)} size={20} stroke={1.9} /></span>
    <span class="ft" class:dim={!ok}>
      <span class="fn">{e.name}</span>
      <span class="fs">{sub(e)}</span>
    </span>
    {#if reading === e.path}<Spinner size={18} />{:else if e.kind === 'dir'}<Icon name="chevron-right" size={14} stroke={2.6} />{/if}
  </Pressable>
{/snippet}

{#snippet place(r: FileRoot)}
  <Pressable class="frow" onclick={() => open(r.path, r.name)} haptic={false} feedback="highlight" label={r.name}>
    <span class="fi dir" aria-hidden="true"><Icon name={rootIcon(r)} size={20} stroke={1.9} /></span>
    <span class="ft">
      <span class="fn">{r.name}</span>
      {#if r.total && r.free != null}<span class="fs">{bytes(r.free)} free of {bytes(r.total)}</span>{/if}
    </span>
    <Icon name="chevron-right" size={14} stroke={2.6} />
  </Pressable>
{/snippet}

<div class="picker">
  <div class="search"><SearchField bind:value={q} placeholder={path ? `Search in ${folder}` : 'Search files on the PC'} cancel={false} /></div>

  {#if hits || searching}
    <section class="grp">
      <h3 class="gh t-eyebrow">{searching && !hits ? 'Searching…' : `${hits?.length ?? 0} result${hits?.length === 1 ? '' : 's'}`}</h3>
      {#if searching && !hits}
        <div class="list surface sk">{#each [0, 1, 2] as i (i)}<Skeleton h={40} r="8px" delay={0} />{/each}</div>
      {:else if hits?.length}
        <div class="list surface">{#each hits as e (e.path)}{@render row(e)}{/each}</div>
      {:else}
        <p class="none">No files match “{q.trim()}”.</p>
      {/if}
    </section>
  {:else if err}
    <EmptyState icon="warning" tone="warn" title="Couldn’t open that" body={err} compact>
      {#snippet action()}<Button variant="tinted" icon="refresh" onclick={() => (path ? open(path, folder ?? undefined) : start())}>Try again</Button>{/snippet}
    </EmptyState>
  {:else if loading}
    <div class="list surface sk" aria-busy="true">{#each [0, 1, 2, 3, 4] as i (i)}<Skeleton h={40} r="8px" delay={0} />{/each}</div>
  {:else if !path}
    {#if recent.length}
      <section class="grp">
        <h3 class="gh t-eyebrow">Recent</h3>
        <div class="list surface">{#each recent as e (e.path)}{@render row(e)}{/each}</div>
      </section>
    {/if}
    {#if places.length}
      <section class="grp">
        <h3 class="gh t-eyebrow">Places</h3>
        <div class="list surface">{#each places as r (r.id)}{@render place(r)}{/each}</div>
      </section>
    {/if}
    {#if drives.length}
      <section class="grp">
        <h3 class="gh t-eyebrow">Drives</h3>
        <div class="list surface">{#each drives as r (r.id)}{@render place(r)}{/each}</div>
      </section>
    {/if}
  {:else if entries.length}
    <div class="list surface">{#each entries as e (e.path)}{@render row(e)}{/each}</div>
  {:else}
    <p class="none">This folder is empty.</p>
  {/if}
  <p class="note"><Icon name="shield" size={13} stroke={2.2} />Text files send their first 6,000 characters with your message. Nothing is uploaded until you send.</p>
</div>

<style>
  .picker {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding-bottom: var(--sp-4);
  }
  .grp {
    display: flex;
    flex-direction: column;
  }
  .gh {
    padding: 0 var(--sp-4) 7px;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .list {
    overflow: hidden;
    border-radius: var(--r-card);
  }
  .list.sk {
    display: grid;
    gap: 10px;
    padding: 12px var(--sp-4);
  }
  .list :global(.frow) {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 54px;
    padding: 7px var(--sp-4);
    text-align: left;
    color: var(--label-3);
  }
  .list :global(.frow + .frow)::before {
    content: '';
    position: absolute;
    left: calc(var(--sp-4) + 34px);
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .fi {
    width: 22px;
    display: grid;
    place-items: center;
    flex-shrink: 0;
    color: var(--label-2);
  }
  .fi.dir {
    color: var(--cool);
  }
  .ft {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .dim {
    opacity: 0.45;
  }
  .fn {
    color: var(--label);
    font-size: var(--fs-body);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .fs {
    color: var(--label-3);
    font-size: var(--fs-footnote);
  }
  .none {
    margin: 0;
    padding: var(--sp-5) var(--sp-4);
    color: var(--label-3);
    text-align: center;
    font-size: var(--fs-subhead);
  }
  .note {
    display: flex;
    gap: 7px;
    align-items: flex-start;
    margin: 0 var(--sp-2);
    color: var(--label-3);
    font-size: var(--fs-footnote);
    line-height: 1.4;
  }
  .note :global(svg) {
    flex: none;
    margin-top: 2px;
  }
</style>
