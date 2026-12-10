<!-- "Prep my day": for each meeting still ahead today (the page passes tomorrow's once today's are over), files on the PC whose names match the event title
     (GET /files/search with the title's keyword). Open one now, or have them all opened on the PC
     5 minutes before the meeting (a one-shot schedule automation). -->
<script lang="ts">
  import type { CalendarEvent } from '$lib/types/extras';
  import type { FileEntry } from '$lib/types/system';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import FileIcon from '../FileIcon.svelte';
  import { age, kindOf } from '../files';
  import { t12 } from '../cal';
  import { keywordOf, linkedDocs, openFileOnPc, scheduleOpen } from './model';

  interface Props {
    meetings: CalendarEvent[];
    /** every file found so far, keyed by event id (so the AI answer can cite them as chips) */
    ondocs?: (docs: Record<string, FileEntry[]>) => void;
  }
  let { meetings, ondocs }: Props = $props();

  let docs = $state<Record<string, FileEntry[] | 'error' | undefined>>({});
  let scheduled = $state<Record<string, boolean>>({});
  let opening = $state<string | null>(null);
  let busy = $state<string | null>(null);

  // one search per meeting for the component's lifetime (`meetings` is re-derived on every clock tick, and
  // writing `docs` must not re-run this effect, or each result would abort the searches still in flight)
  const ctrl = new AbortController();
  const started = new Set<string>();
  $effect(() => () => ctrl.abort());
  $effect(() => {
    for (const e of meetings) {
      if (started.has(e.id)) continue;
      started.add(e.id);
      linkedDocs(e, ctrl.signal)
        .then((r) => {
          docs[e.id] = r;
          ondocs?.(Object.fromEntries(Object.entries($state.snapshot(docs)).filter((x): x is [string, FileEntry[]] => Array.isArray(x[1]))));
        })
        .catch(() => {
          if (!ctrl.signal.aborted) docs[e.id] = 'error';
        });
    }
  });

  const folder = (p: string) => p.split(/[\\/]/).slice(-2, -1)[0] ?? '';
  async function open(f: FileEntry) {
    opening = f.path;
    try {
      await openFileOnPc(f.path);
      haptic('success');
      toast.success(`Opened “${f.name}” on your PC`, { icon: 'screen' });
    } catch (e) {
      toast.error(e);
    } finally {
      opening = null;
    }
  }
  async function later(e: CalendarEvent, files: FileEntry[]) {
    busy = e.id;
    try {
      await scheduleOpen(e, files.map((f) => f.path), 5);
      scheduled[e.id] = true;
      haptic('success');
      toast.success(`${files.length} file${files.length === 1 ? '' : 's'} will open on your PC at ${t12(e.start_ms - 5 * 60e3)}`, { icon: 'automation' });
    } catch (err) {
      toast.error(err);
    } finally {
      busy = null;
    }
  }
</script>

{#each meetings as e (e.id)}
  {@const list = docs[e.id]}
  <ListGroup header="{new Date(e.start_ms).toDateString() === new Date().toDateString() ? '' : 'Tomorrow · '}{t12(e.start_ms)} · {e.title}">
    {#snippet action()}
      {#if Array.isArray(list) && list.length && e.start_ms - 5 * 60e3 > Date.now()}
        <Button variant="plain" size="sm" icon={scheduled[e.id] ? 'check' : 'clock'} loading={busy === e.id} disabled={scheduled[e.id]} onclick={() => later(e, list)}>
          {scheduled[e.id] ? 'Scheduled' : 'Open 5 min before'}
        </Button>
      {/if}
    {/snippet}
    {#if list === undefined}
      <div class="sk"><Skeleton w={36} h={36} r="8px" /><Skeleton lines={2} h={12} /></div>
    {:else if list === 'error'}
      <ListRow title="Couldn’t search your files" subtitle="Check that the Files module is on" icon="warning" iconTint="warn" />
    {:else if !list.length}
      <ListRow title="No matching files" subtitle="Nothing on your PC is named like “{keywordOf(e.title) ?? e.title}”" icon="search" iconTint="neutral" />
    {:else}
      {#each list as f (f.path)}
        <ListRow title={f.name} subtitle="{folder(f.path)} · {age(f.modified_ms)}">
          {#snippet leading()}<span class="fi"><FileIcon kind={kindOf(f)} ext={f.ext} size={34} /></span>{/snippet}
          {#snippet accessory()}<Button size="sm" variant="tinted" icon="screen" loading={opening === f.path} onclick={() => open(f)}>Open</Button>{/snippet}
        </ListRow>
      {/each}
    {/if}
  </ListGroup>
{:else}
  <ListGroup header="Meeting docs">
    <ListRow title="No calls coming up" subtitle="Files for your next video calls show up here" icon="check-circle" iconTint="good" />
  </ListGroup>
{/each}

<style>
  .sk {
    display: flex;
    gap: 12px;
    align-items: center;
    padding: 12px var(--card-pad);
  }
  .sk :global(.sk-wrap:last-child) {
    flex: 1;
  }
  .fi {
    display: grid;
    margin-right: 2px;
  }
</style>
