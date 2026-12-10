<!--
  Up Next: the song that's playing, shuffle / repeat, the queue (tap to jump) and Autoplay suggestions.
  Backed by GET /media/queue + POST /media/queue/play (agent extensions; mocked).
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { api } from '$lib/core/api';
  import { artUrl } from '$lib/core/media';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import Glyph from './Glyph.svelte';
  import { mmss } from './look';
  import type { NowPlaying, Queue, QueueItem } from './types';

  interface Props {
    open: boolean;
    m: NowPlaying;
    art: string | null;
    onshuffle: () => void;
    onrepeat: () => void;
  }
  let { open = $bindable(), m, art, onshuffle, onrepeat }: Props = $props();

  let q = $state<Queue | null>(null);
  let err = $state<string | null>(null);
  let busy = $state<number | null>(null);

  async function load() {
    err = null;
    try {
      q = await api.get<Queue>('/media/queue');
    } catch (e) {
      err = (e as Error).message || "Couldn't load the queue";
    }
  }
  // (re)load when opened, and when the song or the order changes while open
  $effect(() => {
    if (!open) return;
    void [m.title, m.shuffle];
    void load();
  });

  async function play(i: number, it: QueueItem) {
    busy = i;
    haptic('select');
    try {
      const r = await api.post<{ queue?: Queue }>('/media/queue/play', { index: i });
      if (r?.queue) q = r.queue;
    } catch (e) {
      toast.error(e);
    } finally {
      busy = null;
    }
    void it;
  }
  const repeatLabel = $derived(m.repeat === 'one' ? 'Repeat one' : m.repeat === 'all' ? 'Repeat all' : 'Repeat off');
</script>

<Sheet bind:open title="Up Next" subtitle={q?.context ? `Playing from ${q.context}` : undefined} detents={['medium', 'large']}>
  <div class="now">
    <div class="thumb lg">{#if art}<img src={art} alt="" />{/if}</div>
    <div class="tx">
      <div class="t">{m.title}</div>
      <div class="s">{m.artist}</div>
    </div>
    <div class="modes">
      <Pressable class="mode {m.shuffle ? 'on' : ''}" label="Shuffle" pressed={!!m.shuffle} haptic={false} onclick={onshuffle}>
        <Glyph name="shuffle" size={20} />
      </Pressable>
      <Pressable class="mode {m.repeat && m.repeat !== 'off' ? 'on' : ''}" label={repeatLabel} pressed={!!m.repeat && m.repeat !== 'off'} haptic={false} onclick={onrepeat}>
        <Glyph name={m.repeat === 'one' ? 'repeat-1' : 'repeat'} size={20} />
      </Pressable>
    </div>
  </div>

  {#if err && !q}
    <EmptyState compact icon="warning" title="Couldn't load Up Next" body={err} action={{ label: 'Try again', onclick: load, icon: 'refresh' }} />
  {:else if !q}
    <ListGroup header="Up Next">
      {#each [0, 1, 2, 3] as i (i)}
        <div class="sk"><Skeleton w={44} h={44} r="8px" /><div class="skt"><Skeleton w="55%" h={15} /><Skeleton w="35%" h={13} /></div></div>
      {/each}
    </ListGroup>
  {:else}
    {#if q.items.length}
      <ListGroup header="Up Next">
        {#each q.items as it, i (i + it.title)}
          <ListRow title={it.title} subtitle={it.artist} value={busy === i ? '' : it.duration_s ? mmss(it.duration_s) : undefined} haptic={false} onclick={() => play(i, it)}>
            {#snippet leading()}
              <div class="thumb">{#if it.artwork_url}<img src={artUrl(it.artwork_url)} alt="" loading="lazy" />{:else}<Icon name="music" size={18} />{/if}</div>
            {/snippet}
          </ListRow>
        {/each}
      </ListGroup>
    {:else}
      <EmptyState compact icon="music" title="Nothing queued" body="Songs you add, or the assistant queues, appear here." />
    {/if}
    {#if q.autoplay?.length}
      <ListGroup header="Autoplay" footer="Similar music keeps playing when your queue ends.">
        {#each q.autoplay as it (it.title + it.artist)}
          <ListRow title={it.title} subtitle={it.artist} value={it.duration_s ? mmss(it.duration_s) : undefined} haptic={false}>
            {#snippet leading()}
              <div class="thumb dim">{#if it.artwork_url}<img src={artUrl(it.artwork_url)} alt="" loading="lazy" />{/if}</div>
            {/snippet}
          </ListRow>
        {/each}
      </ListGroup>
    {/if}
  {/if}
</Sheet>

<style>
  .now {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin: 0 0 var(--sp-5);
    padding: var(--sp-3);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .tx {
    flex: 1;
    min-width: 0;
  }
  .t {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .s {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .modes {
    display: flex;
    gap: 6px;
  }
  .modes :global(.mode) {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 12px;
    color: var(--label-2);
    background: var(--fill-3);
    transition:
      background-color var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .modes :global(.mode.on) {
    background: var(--accent);
    color: var(--on-accent);
  }
  .thumb {
    width: 44px;
    height: 44px;
    border-radius: 8px;
    overflow: hidden;
    background: var(--fill-2);
    display: grid;
    place-items: center;
    color: var(--label-3);
    flex: none;
  }
  .thumb.lg {
    width: 52px;
    height: 52px;
  }
  .thumb.dim {
    opacity: 0.75;
  }
  .thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .sk {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 8px var(--sp-4);
  }
  .skt {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
</style>
