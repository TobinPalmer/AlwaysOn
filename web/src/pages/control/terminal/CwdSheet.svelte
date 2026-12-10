<script lang="ts">
  // Working-directory picker for the composer: default (home), recent folders for this shell, and a
  // folder browser backed by the Files API (GET /files/roots, GET /files/list?path= — folders only).
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { haptic } from '$lib/core/haptics';
  import type { ShellKind } from '$lib/types/extras';
  import type { FileList } from '$lib/types/system';
  import { dirLabel, isLinuxShell, loadDirs, shellMeta, toShellPath } from '../term';

  interface Props {
    open: boolean;
    shell: ShellKind;
    value: string | null;
    canBrowse: boolean;
    onpick: (dir: string | null) => void;
  }
  let { open = $bindable(), shell, value, canBrowse, onpick }: Props = $props();

  type Place = { name: string; path: string; icon: 'home' | 'folder' | 'disk' | 'server' };
  interface Roots {
    home?: string;
    quick?: { name?: string; label?: string; path: string }[];
    drives?: { name?: string; label?: string; path: string }[];
    other?: { name?: string; label?: string; path: string }[];
  }

  let view = $state<'list' | 'browse'>('list');
  let places = $state<Place[] | null>(null);
  let listing = $state<FileList | null>(null);
  let loading = $state(false);
  let err = $state<string | null>(null);
  const recents = $derived(open ? loadDirs(shell) : []);

  $effect(() => {
    if (!open) {
      view = 'list';
      listing = null;
      err = null;
    }
  });

  function pick(dir: string | null) {
    haptic('select');
    onpick(dir);
    open = false;
  }

  async function browse() {
    view = 'browse';
    listing = null;
    err = null;
    if (places) return;
    loading = true;
    try {
      const r = await api.get<Roots>('/files/roots', { timeoutMs: 8000 });
      const nm = (x: { name?: string; label?: string; path: string }) => x.label || x.name || x.path;
      const list: Place[] = [];
      if (r.home) list.push({ name: 'Home', path: r.home, icon: 'home' });
      for (const q of r.quick ?? []) if (q.path !== r.home) list.push({ name: nm(q), path: q.path, icon: 'folder' });
      for (const o of r.other ?? []) list.push({ name: nm(o), path: o.path, icon: 'server' });
      for (const d of r.drives ?? []) list.push({ name: nm(d), path: d.path, icon: 'disk' });
      // Linux shells: WSL locations first
      places = isLinuxShell(shell) ? [...list.filter((p) => p.icon === 'server'), ...list.filter((p) => p.icon !== 'server')] : list;
    } catch (e) {
      err = e instanceof ApiError ? e.message : 'Couldn’t load folders';
    } finally {
      loading = false;
    }
  }

  async function go(path: string) {
    loading = true;
    err = null;
    try {
      listing = await api.get<FileList>('/files/list', { query: { path }, timeoutMs: 10000 });
      haptic('tick');
    } catch (e) {
      err = e instanceof ApiError ? e.message : 'Couldn’t open that folder';
    } finally {
      loading = false;
    }
  }
  function back() {
    if (listing?.parent) go(listing.parent);
    else if (listing) listing = null;
    else view = 'list';
  }
  const dirs = $derived((listing?.entries ?? []).filter((e) => e.kind === 'dir' || e.kind === 'symlink').sort((a, b) => a.name.localeCompare(b.name)));
</script>

<Sheet bind:open title={view === 'list' ? 'Run In' : listing ? dirLabel(listing.path) : 'Browse'} subtitle={view === 'list' ? shellMeta(shell).name : listing ? toShellPath(listing.path, shell) : 'Choose a location'}>
  {#snippet leading()}
    {#if view === 'browse'}
      <Button variant="plain" size="sm" icon="chevron-left" round label="Back" onclick={back} />
    {/if}
  {/snippet}
  {#if view === 'list'}
    <ListGroup>
      <ListRow title="Default" subtitle={isLinuxShell(shell) ? 'Your Linux home (~)' : 'Your user folder'} icon="home" iconTint="good" checked={!value} onclick={() => pick(null)} />
    </ListGroup>
    {#if recents.length}
      <ListGroup header="Recent">
        {#each recents as d (d)}
          <ListRow title={dirLabel(d)} subtitle={d} icon="folder" iconTint="accent" checked={value === d} onclick={() => pick(d)} />
        {/each}
      </ListGroup>
    {/if}
    {#if canBrowse}
      <ListGroup footer="Folders on this PC, from Files.">
        <ListRow title="Browse Folders…" icon="search" iconTint="neutral" chevron onclick={browse} />
      </ListGroup>
    {/if}
  {:else if err}
    <EmptyState compact tone="bad" icon="warning" title="Couldn’t open folder" body={err}>
      {#snippet action()}
        <Button variant="tinted" size="sm" onclick={() => (listing ? go(listing.path) : ((places = null), browse()))}>Try Again</Button>
      {/snippet}
    </EmptyState>
  {:else if loading && !listing && !places}
    <div class="sk"><Skeleton lines={5} /></div>
  {:else if !listing}
    <ListGroup header="Locations">
      {#each places ?? [] as p (p.path)}
        <ListRow title={p.name} subtitle={toShellPath(p.path, shell)} icon={p.icon} iconTint={p.icon === 'home' ? 'good' : p.icon === 'server' ? 'cool' : p.icon === 'disk' ? 'neutral' : 'accent'} chevron onclick={() => go(p.path)} />
      {/each}
    </ListGroup>
  {:else}
    <div class="use">
      <Button variant="filled" full icon="check" onclick={() => listing && pick(toShellPath(listing.path, shell))}>Run in “{dirLabel(listing.path)}”</Button>
    </div>
    {#if dirs.length}
      <ListGroup header="Folders">
        {#each dirs as e (e.path)}
          <ListRow title={e.name} icon="folder" iconTint="accent" chevron onclick={() => go(e.path)} />
        {/each}
      </ListGroup>
    {:else if !loading}
      <EmptyState compact icon="folder" title="No folders inside" body="You can still run commands here." />
    {/if}
  {/if}
</Sheet>

<style>
  .use {
    margin-bottom: var(--sp-4);
  }
  .sk {
    padding: var(--sp-4);
  }
</style>
