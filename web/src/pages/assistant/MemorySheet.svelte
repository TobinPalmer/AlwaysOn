<!--
  Assistant memory: short facts the assistant keeps in mind in every chat ("I mine at night",
  "Prefer Silent fans after 11 pm"). Add, edit (tap or long-press › Edit), forget (swipe or long-press, with
  undo). Things the assistant learned name their chat ("Learned from “Loud fans” ›"): tap it, or
  long-press › Open Chat, to close the sheet and open that chat.
  Stored on the PC: GET/PUT /ai/memory → {items:[{id,text,created_ms,source:'user'|'ai',thread_id?}]}.
  Saves are optimistic and roll back with a toast when the PC refuses.
  `only` (ids) opens it filtered to the memories one answer drew on ("Used 2 memories" under a reply),
  with the same tap-to-edit / swipe-to-forget, and a "Show All Memories" way out.
-->
<script lang="ts" module>
  export interface MemoryItem {
    id: string;
    text: string;
    created_ms: number;
    source: 'user' | 'ai';
    /** the chat an AI-learned memory came from (tap "Learned from …" to open it) */
    thread_id?: string;
  }
</script>

<script lang="ts">
  import { tick } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { api, ApiError } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { ago } from '$lib/core/format';
  import SwipeRow from './SwipeRow.svelte';
  import { chat } from './store.svelte.js';

  let { open = $bindable(false), only = $bindable(null) }: { open?: boolean; only?: string[] | null } = $props();

  const MAX = 50;
  const MAX_LEN = 240;

  let items = $state<MemoryItem[] | null>(null);
  let loading = $state(false);
  let error = $state<string | null>(null);
  let draft = $state('');
  let adding = $state(false);
  let editing = $state<string | null>(null);
  let editDraft = $state('');
  let addInput = $state<HTMLTextAreaElement>();
  let editInput = $state<HTMLTextAreaElement>();

  const errText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : 'Something went wrong');
  const uid = () => `m-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

  async function load() {
    loading = true;
    error = null;
    try {
      const r = await api.get<{ items: MemoryItem[] }>('/ai/memory');
      items = (r.items ?? []).sort((a, b) => b.created_ms - a.created_ms);
    } catch (e) {
      error = e instanceof ApiError && e.code === 'not_found' ? 'This PC’s agent doesn’t support memory yet. Update AlwaysOn on the PC.' : errText(e);
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    if (open) void load();
    else {
      editing = null;
      draft = '';
      only = null;
    }
  });

  /** Optimistic save of the whole list; rolls back on failure. */
  async function save(next: MemoryItem[], prev: MemoryItem[], failMsg: string): Promise<boolean> {
    items = next;
    try {
      await api.put('/ai/memory', { items: next });
      return true;
    } catch (e) {
      items = prev;
      haptic('error');
      toast.error(`${failMsg}: ${errText(e)}`);
      return false;
    }
  }

  async function add() {
    const text = draft.trim().slice(0, MAX_LEN);
    if (!text || !items || adding) return;
    if (items.length >= MAX) {
      toast.warning(`Memory holds up to ${MAX} things. Forget something first.`);
      return;
    }
    if (items.some((i) => i.text.toLowerCase() === text.toLowerCase())) {
      toast.show('Already remembered');
      draft = '';
      return;
    }
    adding = true;
    const prev = items;
    const ok = await save([{ id: uid(), text, created_ms: Date.now(), source: 'user' }, ...prev], prev, 'Couldn’t remember that');
    adding = false;
    if (ok) {
      haptic('success');
      draft = '';
      resize(addInput);
    }
  }

  async function startEdit(m: MemoryItem) {
    editing = m.id;
    editDraft = m.text;
    haptic('tick');
    await tick();
    resize(editInput);
    editInput?.focus();
    editInput?.setSelectionRange(editDraft.length, editDraft.length);
  }

  async function commitEdit() {
    const id = editing;
    editing = null;
    if (!id || !items) return;
    const text = editDraft.trim().slice(0, MAX_LEN);
    const cur = items.find((i) => i.id === id);
    if (!cur || text === cur.text) return;
    if (!text) return forget(cur);
    const prev = items;
    if (await save(prev.map((i) => (i.id === id ? { ...i, text, source: 'user' as const } : i)), prev, 'Couldn’t save')) haptic('success');
  }

  async function forget(m: MemoryItem) {
    if (!items) return;
    const prev = items;
    const at = prev.findIndex((i) => i.id === m.id);
    if (!(await save(prev.filter((i) => i.id !== m.id), prev, 'Couldn’t forget that'))) return;
    toast.undo(`Forgot “${m.text.length > 34 ? `${m.text.slice(0, 33)}…` : m.text}”`, () => {
      if (!items || items.some((i) => i.id === m.id)) return;
      const back = [...items];
      back.splice(Math.min(at, back.length), 0, m);
      void save(back, items, 'Couldn’t restore it');
    });
  }

  function resize(el: HTMLTextAreaElement | undefined) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(140, el.scrollHeight)}px`;
  }

  function addKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void add();
    }
  }
  function editKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      (e.currentTarget as HTMLTextAreaElement).blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      editing = null;
    }
  }

  /** the source chat of an AI-learned memory, when this device knows it */
  const sourceOf = (m: MemoryItem) => (m.source === 'ai' && m.thread_id ? (chat.threads.find((t) => t.id === m.thread_id) ?? null) : null);

  function openSource(id: string) {
    haptic('light');
    open = false;
    if (id !== chat.currentId) void chat.open(id);
  }

  const menu = (m: MemoryItem) => {
    const src = sourceOf(m);
    return [
      { label: 'Edit', icon: 'edit' as const, run: () => startEdit(m) },
      ...(src ? [{ label: 'Open Chat', icon: 'assistant' as const, run: () => openSource(src.id) }] : []),
      { label: 'Copy', icon: 'copy' as const, run: () => void navigator.clipboard?.writeText(m.text).then(() => toast.success('Copied')) },
      { label: 'Forget', icon: 'trash' as const, destructive: true, run: () => forget(m) },
    ];
  };

  /** the list on screen: everything, or just the memories one answer used */
  const shown = $derived(items && only ? items.filter((i) => only!.includes(i.id)) : items);
  const subtitle = $derived(
    only
      ? `${only.length} used in this answer`
      : items
        ? items.length
          ? `${items.length} thing${items.length === 1 ? '' : 's'} remembered`
          : 'Nothing remembered yet'
        : 'Used in every chat',
  );
  function showAll() {
    haptic('tick');
    only = null;
  }
</script>

<Sheet bind:open title={only ? 'Memories Used' : 'Memory'} {subtitle} detents={only ? ['medium', 'large'] : ['large']}>
  {#if !only}
  <form class="add surface" onsubmit={(e) => (e.preventDefault(), add())}>
    <textarea
      bind:this={addInput}
      bind:value={draft}
      rows="1"
      maxlength={MAX_LEN}
      placeholder="Remember that…"
      aria-label="Something to remember"
      enterkeyhint="done"
      disabled={!items}
      oninput={(e) => resize(e.currentTarget)}
      onkeydown={addKey}
    ></textarea>
    <Pressable class="send" label="Remember" disabled={!draft.trim() || !items || adding} onclick={add} haptic="light">
      <Icon name={adding ? 'clock' : 'arrow-up'} size={18} stroke={2.4} />
    </Pressable>
  </form>
  <p class="hint">For example “I mine overnight, so don’t suggest stopping the miner after 11 pm.”</p>
  {/if}

  {#if loading && !items}
    <div class="sk" aria-busy="true">
      {#each [0, 1, 2] as i (i)}<Skeleton h={58} r="12px" delay={0} />{/each}
    </div>
  {:else if error && !items}
    <EmptyState icon="warning" tone="warn" title="Couldn’t load memory" body={error} compact>
      {#snippet action()}<Button variant="tinted" icon="refresh" onclick={load}>Try again</Button>{/snippet}
    </EmptyState>
  {:else if only && shown && !shown.length}
    <EmptyState icon="sparkle" title="Already forgotten" body="The memories this answer used aren’t in Memory any more." compact>
      {#snippet action()}<Button variant="tinted" onclick={showAll}>Show All Memories</Button>{/snippet}
    </EmptyState>
  {:else if items && !items.length}
    <EmptyState icon="sparkle" title="Nothing remembered yet" body="Tell it about your habits and preferences: when you mine, how quiet you like the fans, what you use the PC for. It keeps them in mind in every chat." compact />
  {:else if shown}
    <h3 class="gh t-eyebrow">{only ? 'In this answer' : 'Remembered'}</h3>
    <div class="list surface">
      {#each shown as m (m.id)}
        {#if editing === m.id}
          <div class="edit">
            <textarea
              bind:this={editInput}
              bind:value={editDraft}
              rows="1"
              maxlength={MAX_LEN}
              aria-label="Edit memory"
              enterkeyhint="done"
              oninput={(e) => resize(e.currentTarget)}
              onkeydown={editKey}
              onblur={commitEdit}
            ></textarea>
          </div>
        {:else}
          {@const src = sourceOf(m)}
          <SwipeRow
            label="{m.text}. Tap to edit."
            menu={menu(m)}
            menuTitle={m.text}
            onclick={() => startEdit(m)}
            trailing={{ label: 'Forget', icon: 'trash', tone: 'bad', full: true, removes: true, run: () => forget(m) }}
          >
            <div class="row">
              <span class="ic" class:ai={m.source === 'ai'}><Icon name={m.source === 'ai' ? 'sparkle' : 'user'} size={15} stroke={2.1} /></span>
              <span class="body">
                <span class="text">{m.text}</span>
                {#if src}
                  <span class="meta">
                    <button
                      class="src"
                      onclick={(e) => (e.stopPropagation(), openSource(src.id))}
                      aria-label="Learned from the chat {src.title}, {ago(m.created_ms)}. Open chat."
                    ><span class="src-t">Learned from “{src.title}”</span><Icon name="chevron-right" size={11} stroke={2.6} /></button>
                    <span aria-hidden="true">· {ago(m.created_ms)}</span>
                  </span>
                {:else}
                  <span class="meta">{m.source === 'ai' ? 'Learned from a chat' : 'Added by you'} · {ago(m.created_ms)}</span>
                {/if}
              </span>
            </div>
          </SwipeRow>
        {/if}
      {/each}
    </div>
    {#if only}
      <p class="foot">Wrong or out of date? Tap to correct it, or swipe left to forget it. Changes apply to every chat.</p>
      <div class="all"><Button variant="gray" size="sm" onclick={showAll}>Show All Memories</Button></div>
    {:else}
      <p class="foot">Stored on your PC and added to every chat. Swipe left to forget, tap to edit.</p>
    {/if}
  {/if}
</Sheet>

<style>
  .all {
    display: flex;
    justify-content: center;
    margin-top: var(--sp-3);
  }
  .add {
    display: flex;
    align-items: flex-end;
    gap: var(--sp-2);
    padding: 7px 7px 7px var(--sp-4);
    border-radius: var(--r-card);
  }
  textarea {
    flex: 1;
    min-width: 0;
    min-height: 30px;
    resize: none;
    border: 0;
    outline: 0;
    padding: 5px 0;
    background: none;
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
    line-height: 1.3;
  }
  textarea::placeholder {
    color: var(--label-3);
  }
  .add :global(.send) {
    position: relative;
    width: 32px;
    height: 32px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    border-radius: 50%;
    background: var(--accent);
    color: var(--on-accent);
    transition: opacity 200ms;
  }
  /* 44pt hit area around the 32pt disc */
  .add :global(.send)::after {
    content: '';
    position: absolute;
    inset: -6px;
  }
  .add :global(.send[aria-disabled='true']),
  .add :global(.send:disabled) {
    background: var(--fill);
    color: var(--label-3);
  }
  .hint {
    margin: 7px var(--sp-4) var(--sp-6);
    color: var(--label-3);
    font-size: var(--fs-footnote);
    text-wrap: pretty;
  }
  .sk {
    display: grid;
    gap: 8px;
  }
  .gh {
    padding: 0 var(--sp-4) 7px;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .list {
    border-radius: var(--r-card);
    overflow: hidden;
  }
  .row {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
    padding-left: var(--sp-4);
    min-height: 56px;
  }
  .ic {
    width: 26px;
    height: 26px;
    margin-top: 12px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    border-radius: 50%;
    background: var(--fill-2);
    color: var(--label-2);
  }
  .ic.ai {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .body {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 11px var(--sp-4) 11px 0;
  }
  :global(.cm-host + .cm-host) .body::before,
  .edit + :global(.cm-host .body::before) {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .text {
    font-size: var(--fs-body);
    line-height: 1.3;
    color: var(--label);
    text-wrap: pretty;
    overflow-wrap: anywhere;
  }
  .meta {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .meta > span {
    flex: none;
  }
  .src {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
    padding: 0;
    color: var(--accent);
    font: inherit;
    border-radius: 4px;
    transition: opacity var(--dur-fast) var(--ease-out);
  }
  /* a taller hit area than the footnote line (rows have ~11pt of padding below it) */
  .src::after {
    content: '';
    position: absolute;
    inset: -11px -6px;
  }
  .src:active {
    opacity: 0.5;
  }
  .src:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  .src-t {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .edit {
    padding: 8px 10px;
  }
  .edit textarea {
    width: 100%;
    padding: 8px 10px;
    border-radius: var(--r-control);
    background: var(--fill-3);
    outline: 2px solid var(--accent);
  }
  .foot {
    margin: 7px var(--sp-4) var(--sp-6);
    color: var(--label-3);
    font-size: var(--fs-footnote);
    text-wrap: pretty;
  }
</style>
