<!--
  Up Next: the song that's playing, shuffle / repeat, the queue and Autoplay suggestions, then
  Recently Played. Swipe a song right to play it next, left to remove it; touch and hold for
  Play Next / Play Later / Remove. Edit reveals remove buttons and drag handles for reordering.
  Backed by GET /media/queue, POST /media/queue{,/play,/remove,/move}, GET /media/recent
  (agent extensions; mocked).
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { api } from '$lib/core/api';
  import { artUrl } from '$lib/core/media';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { ago } from '$lib/core/format';
  import Glyph from './Glyph.svelte';
  import SwipeRow from './SwipeRow.svelte';
  import { mmss } from './look';
  import type { NowPlaying, Queue, QueueItem, Recent } from './types';

  interface Props {
    open: boolean;
    m: NowPlaying | null;
    art: string | null;
    onshuffle: () => void;
    onrepeat: () => void;
  }
  let { open = $bindable(), m, art, onshuffle, onrepeat }: Props = $props();

  let q = $state<Queue | null>(null);
  let recent = $state<Recent['items']>([]);
  let err = $state<string | null>(null);
  let busy = $state<string | null>(null);
  let editing = $state(false);
  let swiped = $state<{ key: string; side: 'lead' | 'trail' } | null>(null);

  const keyOf = (it: QueueItem, i: number) => it.id ?? `${i}:${it.title}`;

  async function load() {
    err = null;
    try {
      q = await api.get<Queue>('/media/queue');
    } catch (e) {
      err = (e as Error).message || "Couldn't load the queue";
    }
    api.get<Recent>('/media/recent').then(
      (r) => (recent = r.items ?? []),
      () => (recent = []),
    );
  }
  // (re)load when opened, and when the song or the order changes while open
  $effect(() => {
    if (!open) {
      editing = false;
      swiped = null;
      return;
    }
    void [m?.title, m?.shuffle];
    void load();
  });

  /** run a queue mutation; the server answers with the new queue */
  async function mutate(path: string, body: Record<string, unknown>, optimistic?: (items: QueueItem[]) => QueueItem[], done?: string) {
    const before = q;
    if (q && optimistic) q = { ...q, items: optimistic([...q.items]) };
    try {
      const r = await api.post<{ queue?: Queue }>(path, body);
      if (r?.queue) q = r.queue;
      if (done) toast.show(done, { icon: 'music' });
    } catch (e) {
      q = before;
      haptic('error');
      toast.error(e);
    }
  }

  async function play(it: QueueItem, i: number) {
    const k = keyOf(it, i);
    busy = k;
    haptic('select');
    await mutate('/media/queue/play', { id: it.id, index: i });
    busy = null;
  }
  function remove(it: QueueItem, i: number) {
    void mutate('/media/queue/remove', { id: it.id, index: i }, (items) => items.filter((_, j) => j !== i));
  }
  /** Play Next / Play Later for a queued song (moves it) or a suggestion / recent song (adds it) */
  function place(it: QueueItem, position: 'next' | 'last', inQueue: number | null) {
    haptic('select');
    const label = position === 'next' ? `“${it.title}” plays next` : `“${it.title}” added to the end of Up Next`;
    void mutate(
      '/media/queue',
      it.id ? { id: it.id, position } : { items: [it], position },
      inQueue == null
        ? undefined
        : (items) => {
            const [x] = items.splice(inQueue, 1);
            return position === 'next' ? [x, ...items] : [...items, x];
          },
      label,
    );
  }
  const queueMenu = (it: QueueItem, i: number): MenuItem[] => [
    { label: 'Play Now', icon: 'play', run: () => void play(it, i) },
    { label: 'Play Next', icon: 'arrow-up', disabled: i === 0, run: () => place(it, 'next', i) },
    { label: 'Play Later', icon: 'arrow-down', disabled: !!q && i === q.items.length - 1, run: () => place(it, 'last', i) },
    { label: 'Remove from Up Next', icon: 'trash', destructive: true, run: () => (haptic('warning'), remove(it, i)) },
  ];
  const addMenu = (it: QueueItem): MenuItem[] => [
    { label: 'Play Next', icon: 'arrow-up', run: () => place(it, 'next', null) },
    { label: 'Play Later', icon: 'arrow-down', run: () => place(it, 'last', null) },
  ];

  // ---------------------------------------------------------------- Edit: drag to reorder
  let drag = $state<{ key: string; from: number; to: number; dy: number; h: number } | null>(null);
  let startY = 0;
  function grab(e: PointerEvent, i: number, it: QueueItem) {
    if (e.button !== 0) return;
    const row = (e.currentTarget as HTMLElement).closest<HTMLElement>('.qrow');
    if (!row) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    startY = e.clientY;
    drag = { key: keyOf(it, i), from: i, to: i, dy: 0, h: row.offsetHeight };
    haptic('light');
  }
  function dragMove(e: PointerEvent) {
    if (!drag || !q) return;
    const dy = e.clientY - startY;
    const to = Math.max(0, Math.min(q.items.length - 1, Math.round(drag.from + dy / drag.h)));
    if (to !== drag.to) haptic('select');
    drag = { ...drag, dy, to };
  }
  function drop() {
    if (!drag || !q) return;
    const { from, to } = drag;
    const it = q.items[from];
    drag = null;
    if (from === to) return;
    haptic('light');
    void mutate('/media/queue/move', { id: it.id, from, to }, (items) => {
      const [x] = items.splice(from, 1);
      items.splice(to, 0, x);
      return items;
    });
  }
  function shift(i: number): number {
    if (!drag) return 0;
    if (i === drag.from) return drag.dy;
    if (drag.from < drag.to && i > drag.from && i <= drag.to) return -drag.h;
    if (drag.to < drag.from && i >= drag.to && i < drag.from) return drag.h;
    return 0;
  }
  function keyMove(e: KeyboardEvent, i: number, it: QueueItem) {
    if (!q || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    const to = Math.max(0, Math.min(q.items.length - 1, i + (e.key === 'ArrowUp' ? -1 : 1)));
    if (to === i) return;
    haptic('select');
    void mutate('/media/queue/move', { id: it.id, from: i, to }, (items) => {
      const [x] = items.splice(i, 1);
      items.splice(to, 0, x);
      return items;
    });
  }

  function toggleEdit() {
    haptic('tick');
    editing = !editing;
    swiped = null;
  }

  const repeatLabel = $derived(m?.repeat === 'one' ? 'Repeat one' : m?.repeat === 'all' ? 'Repeat all' : 'Repeat off');
  const recentShown = $derived(recent.filter((r) => r.title !== m?.title).slice(0, 6));
</script>

{#snippet thumb(src: string | null | undefined, dim = false)}
  <div class="thumb" class:dim>{#if src}<img src={artUrl(src)} alt="" loading="lazy" draggable="false" />{:else}<Icon name="music" size={18} />{/if}</div>
{/snippet}

{#snippet rowBody(it: QueueItem, value: string | undefined)}
  <span class="tx">
    <span class="t">{it.title}</span>
    <span class="s">{it.artist}{it.added ? ' · Added by you' : ''}</span>
  </span>
  {#if value}<span class="v num">{value}</span>{/if}
{/snippet}

<Sheet bind:open title="Queue" subtitle={q?.context ? `Playing from ${q.context}` : undefined} detents={['medium', 'large']}>
  {#snippet trailing()}
    {#if q?.items.length}
      <Pressable class="np-q-edit {editing ? 'on' : ''}" label={editing ? 'Done editing' : 'Edit Up Next'} haptic={false} onclick={toggleEdit}>{editing ? 'Done' : 'Edit'}</Pressable>
    {/if}
  {/snippet}

  {#if m?.active}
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
  {:else if !m}
    <div class="now"><Skeleton w={52} h={52} r="8px" /><div class="skt"><Skeleton w="60%" h={16} /><Skeleton w="40%" h={13} /></div></div>
  {/if}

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
      <ListGroup header="Up Next" footer={editing ? 'Drag ≡ to reorder. Tap − to remove.' : 'Swipe right to play next, left to remove. Touch and hold for more.'}>
        <div class="qlist" class:dragging={!!drag}>
          {#each q.items as it, i (keyOf(it, i))}
            {@const k = keyOf(it, i)}
            {#if editing}
              <div class="qrow edit" class:sep={i > 0} class:lifted={drag?.key === k} style="transform:translate3d(0,{shift(i)}px,0)">
                <Pressable class="rm" label="Remove {it.title}" haptic="warning" onclick={() => remove(it, i)}>
                  <span class="rm-dot"><Icon name="minus" size={14} stroke={3} /></span>
                </Pressable>
                {@render thumb(it.artwork_url)}
                {@render rowBody(it, undefined)}
                <span
                  class="handle"
                  role="button"
                  tabindex="0"
                  aria-label="Reorder {it.title}. Use arrow keys to move."
                  onpointerdown={(e) => grab(e, i, it)}
                  onpointermove={dragMove}
                  onpointerup={drop}
                  onpointercancel={drop}
                  onkeydown={(e) => keyMove(e, i, it)}
                >
                  <Icon name="drag-handle" size={20} stroke={2} />
                </span>
              </div>
            {:else}
              <ContextMenu items={queueMenu(it, i)} title={it.title}>
                <SwipeRow
                  label="{it.title} by {it.artist}. Plays {i === 0 ? 'next' : `in ${i + 1}`}"
                  open={swiped?.key === k ? swiped.side : null}
                  onopenchange={(side) => (swiped = side ? { key: k, side } : null)}
                  lead={i > 0 ? { label: 'Play Next', icon: 'arrow-up', tone: 'accent', run: () => place(it, 'next', i) } : undefined}
                  trail={{ label: 'Remove', icon: 'trash', tone: 'bad', run: () => remove(it, i) }}
                  onselect={() => play(it, i)}
                >
                  <div class="qrow" class:sep={i > 0}>
                    {@render thumb(it.artwork_url)}
                    {@render rowBody(it, busy === k ? undefined : it.duration_s ? mmss(it.duration_s) : undefined)}
                    {#if busy === k}<Spinner size={16} />{/if}
                  </div>
                </SwipeRow>
              </ContextMenu>
            {/if}
          {/each}
        </div>
      </ListGroup>
    {:else}
      <EmptyState compact icon="music" title="Nothing queued" body="Songs you add, or the assistant queues, appear here." />
    {/if}

    {#if q.autoplay?.length && !editing}
      <ListGroup header="Autoplay" footer="Similar music keeps playing when your queue ends. Tap + to add one to Up Next.">
        {#each q.autoplay as it, i (it.id ?? it.title + it.artist)}
          <ContextMenu items={addMenu(it)} title={it.title}>
            <div class="qrow" class:sep={i > 0}>
              {@render thumb(it.artwork_url, true)}
              {@render rowBody(it, it.duration_s ? mmss(it.duration_s) : undefined)}
              <Pressable class="add" label="Add {it.title} to Up Next" haptic={false} onclick={() => place(it, 'last', null)}>
                <Icon name="plus" size={18} stroke={2.4} />
              </Pressable>
            </div>
          </ContextMenu>
        {/each}
      </ListGroup>
    {/if}

    {#if recentShown.length && !editing}
      <ListGroup header="Recently Played">
        {#each recentShown as it, i (it.id ?? it.title + it.artist)}
          <ContextMenu items={addMenu(it)} title={it.title}>
            <div class="qrow" class:sep={i > 0}>
              {@render thumb(it.artwork_url, true)}
              {@render rowBody(it, it.played_ms ? ago(it.played_ms) : undefined)}
              <Pressable class="add" label="Play {it.title} next" haptic={false} onclick={() => place(it, 'next', null)}>
                <Icon name="arrow-up" size={18} stroke={2.4} />
              </Pressable>
            </div>
          </ContextMenu>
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
    display: flex;
    flex-direction: column;
  }
  .t {
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .now .t {
    font-size: var(--fs-headline);
  }
  .s {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .v {
    flex: none;
    font-size: var(--fs-subhead);
    color: var(--label-3);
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
  :global(.np-q-edit) {
    display: grid !important;
    place-items: center;
    min-width: 44px;
    min-height: 44px;
    padding: 0 6px;
    color: var(--accent);
    font-size: var(--fs-body);
    font-weight: var(--w-regular);
  }
  :global(.np-q-edit.on) {
    font-weight: var(--w-semibold);
  }

  .qrow {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 60px;
    padding: 8px var(--sp-4);
    background: var(--surface);
    -webkit-user-select: none;
    user-select: none;
  }
  /* inset separators between rows, like ListRow */
  .qrow.sep::before {
    content: '';
    position: absolute;
    top: 0;
    right: 0;
    left: calc(var(--sp-4) + 44px + var(--sp-3));
    height: 0.5px;
    background: var(--separator);
  }
  .qrow.edit {
    padding-left: 6px;
    transition: transform 220ms var(--ease-out);
    will-change: transform;
  }
  .qrow.edit.lifted {
    z-index: 2;
    transition: none;
    box-shadow: var(--shadow-2, 0 10px 30px rgb(0 0 0 / 0.25));
    border-radius: 10px;
  }
  .qrow.edit.lifted::before {
    display: none;
  }
  .qrow :global(.rm) {
    flex: none;
    display: grid !important;
    place-items: center;
    width: 44px;
    height: 44px;
    margin-right: -8px;
  }
  .rm-dot {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--bad);
    color: #fff;
  }
  .handle {
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin-right: -10px;
    color: var(--label-3);
    cursor: grab;
    touch-action: none;
    border-radius: 10px;
  }
  .handle:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .dragging .handle {
    cursor: grabbing;
  }
  .qrow :global(.add) {
    flex: none;
    display: grid !important;
    place-items: center;
    width: 44px;
    height: 44px;
    margin-right: -10px;
    border-radius: 50%;
    color: var(--accent);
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
    opacity: 0.8;
  }
  .thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    pointer-events: none;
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
  :global([data-motion='reduce']) .qrow.edit {
    transition: none;
  }
</style>
