<!--
  Chats list (Messages / Mail style). Pinned chats sit on top with a pin glyph; the rest are grouped
  Today / Yesterday / Previous 7 Days / Older, newest first, with the open chat tinted.
  Swipe right to pin, swipe left to delete (a full swipe deletes straight away, with undo); long-press
  for Rename, Generate title, Pin, Share and Delete. Search matches titles and message text: chats this
  device has opened are searched locally at once, the agent's full-text search (`GET /ai/threads?q=`)
  fills in the rest; the matched words are highlighted. No match offers to ask the question instead.
-->
<script lang="ts">
  import { tick } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { ApiError } from '$lib/core/api';
  import { chat, type Thread, type ThreadMatch } from './store.svelte';
  import SwipeRow from './SwipeRow.svelte';

  interface Props {
    open?: boolean;
    onpick: (id: string | null) => void;
    /** "Ask about “query”" from an empty search: start a new chat with that question */
    onask?: (q: string) => void;
  }
  let { open = $bindable(false), onpick, onask }: Props = $props();

  let q = $state('');
  let renaming = $state<string | null>(null);
  let draft = $state('');
  let input = $state<HTMLInputElement>();
  let titling = $state<string | null>(null);

  const DAY = 86400e3;
  const needle = $derived(q.trim());

  // ------------------------------------------------------------------ list
  const groups = $derived.by(() => {
    const list = [...chat.threads].sort((a, b) => b.updated_ms - a.updated_ms);
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const today = start.getTime();
    const g: { label: string; items: Thread[] }[] = [
      { label: 'Pinned', items: [] },
      { label: 'Today', items: [] },
      { label: 'Yesterday', items: [] },
      { label: 'Previous 7 Days', items: [] },
      { label: 'Older', items: [] },
    ];
    for (const t of list) {
      const i = t.pinned ? 0 : t.updated_ms >= today ? 1 : t.updated_ms >= today - DAY ? 2 : t.updated_ms >= today - 7 * DAY ? 3 : 4;
      g[i].items.push(t);
    }
    return g.filter((x) => x.items.length);
  });

  // ------------------------------------------------------------------ search
  let remote = $state<ThreadMatch[]>([]);
  let searching = $state(false);
  let searchError = $state(false);

  $effect(() => {
    const s = needle;
    remote = [];
    searchError = false;
    if (s.length < 2 || !open) {
      searching = false;
      return;
    }
    searching = true;
    const ac = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const r = await chat.searchServer(s, ac.signal);
        if (!ac.signal.aborted) remote = r;
      } catch (e) {
        if (!(e instanceof ApiError && e.code === 'aborted')) searchError = true;
      } finally {
        if (!ac.signal.aborted) searching = false;
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  });

  const results = $derived.by(() => {
    if (!needle) return [];
    const lower = needle.toLowerCase();
    const byId = new Map<string, ThreadMatch>();
    for (const m of remote) byId.set(m.id, m);
    // a local body hit is fresher than the server's (it includes unsynced messages)
    for (const m of chat.searchLocal(needle)) if (!byId.has(m.id) || m.text.toLowerCase().includes(lower)) byId.set(m.id, m);
    return [...byId.values()]
      .map((m) => ({ m, t: chat.threads.find((t) => t.id === m.id) }))
      .filter((x): x is { m: ThreadMatch; t: Thread } => !!x.t)
      .sort((a, b) => Number(!!b.t.pinned) - Number(!!a.t.pinned) || b.t.updated_ms - a.t.updated_ms);
  });

  /** split `text` around case-insensitive hits of the query's words */
  function parts(text: string, query: string): { s: string; hit: boolean }[] {
    const words = query.split(/\s+/).filter((w) => w.length > 0).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!words.length || !text) return [{ s: text, hit: false }];
    const re = new RegExp(`(${words.join('|')})`, 'gi');
    return text.split(re).filter(Boolean).map((s) => ({ s, hit: re.test(s) && ((re.lastIndex = 0), true) }));
  }

  // ------------------------------------------------------------------ time stamps (Messages)
  const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
  const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
  const dateFmt = new Intl.DateTimeFormat(undefined, { month: 'numeric', day: 'numeric', year: '2-digit' });
  function stamp(ms: number): string {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const today = start.getTime();
    if (ms >= today) return timeFmt.format(ms);
    if (ms >= today - DAY) return 'Yesterday';
    if (ms >= today - 6 * DAY) return dayFmt.format(ms);
    return dateFmt.format(ms);
  }

  // ------------------------------------------------------------------ actions
  async function startRename(t: Thread) {
    renaming = t.id;
    draft = t.title;
    await tick();
    input?.focus();
    input?.select();
  }
  async function commitRename() {
    const id = renaming;
    renaming = null;
    if (!id || !draft.trim()) return;
    try {
      await chat.rename(id, draft);
      haptic('success');
    } catch (e) {
      haptic('error');
      toast.error(`Couldn’t rename: ${e instanceof Error ? e.message : 'try again'}`);
    }
  }
  function renameKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      renaming = null;
    }
  }

  async function genTitle(t: Thread) {
    if (!t.synced) return toast.show('This chat isn’t saved on your PC yet');
    titling = t.id;
    try {
      const title = await chat.generateTitle(t.id);
      if (title) haptic('success');
    } catch (e) {
      haptic('error');
      toast.error(e instanceof ApiError && e.code === 'not_found' ? 'Your PC’s agent can’t name chats yet' : `Couldn’t name the chat: ${e instanceof Error ? e.message : 'try again'}`);
    } finally {
      titling = null;
    }
  }

  function pin(t: Thread) {
    chat.togglePin(t.id);
    haptic('success');
  }

  function del(t: Thread) {
    const r = chat.remove(t.id);
    const timer = setTimeout(r.commit, 5200);
    haptic('warning');
    toast.undo(`Deleted “${t.title.length > 32 ? `${t.title.slice(0, 31)}…` : t.title}”`, () => {
      clearTimeout(timer);
      r.undo();
    });
  }

  async function share(t: Thread) {
    if (!t.messages.length && t.synced) await chat.open(t.id).catch(() => {});
    const live = chat.threads.find((x) => x.id === t.id) ?? t;
    const text = chat.transcript(live);
    try {
      if (navigator.share) await navigator.share({ title: live.title, text });
      else {
        await navigator.clipboard.writeText(text);
        toast.success('Chat copied');
      }
    } catch {
      /* cancelled */
    }
  }

  const menu = (t: Thread) => [
    { label: 'Rename', icon: 'edit' as const, run: () => startRename(t) },
    { label: 'Generate title', icon: 'wand' as const, disabled: !t.synced, run: () => genTitle(t) },
    { label: t.pinned ? 'Unpin' : 'Pin', icon: t.pinned ? ('pin-off' as const) : ('pin' as const), run: () => pin(t) },
    { label: 'Share', icon: 'share' as const, run: () => share(t) },
    { label: 'Delete', icon: 'trash' as const, destructive: true, run: () => del(t) },
  ];

  function pick(id: string | null) {
    open = false;
    onpick(id);
  }

  function ask() {
    const s = needle;
    open = false;
    haptic('light');
    onask?.(s);
  }

  function reset() {
    q = '';
    renaming = null;
  }
</script>

{#snippet row(t: Thread, snippet: string | null)}
  {#if renaming === t.id}
    <form class="rename" onsubmit={(e) => (e.preventDefault(), commitRename())}>
      <input bind:this={input} bind:value={draft} onblur={commitRename} onkeydown={renameKey} aria-label="Chat name" maxlength="80" enterkeyhint="done" />
    </form>
  {:else}
    <SwipeRow
      label="{t.pinned ? 'Pinned. ' : ''}{t.title}, {stamp(t.updated_ms)}"
      selected={t.id === chat.currentId}
      onclick={() => pick(t.id)}
      menu={menu(t)}
      menuTitle={t.title}
      leading={{ label: t.pinned ? 'Unpin' : 'Pin', icon: t.pinned ? 'pin-off' : 'pin', tone: 'warn', full: true, run: () => pin(t) }}
      trailing={{ label: 'Delete', icon: 'trash', tone: 'bad', full: true, removes: true, run: () => del(t) }}
    >
      <div class="row">
        <div class="top">
          <span class="title">
            {#if t.pinned}<span class="pinned"><Icon name="pin" size={13} stroke={2.2} /></span>{/if}
            {#if titling === t.id}
              <span class="naming"><Spinner size={13} />Naming…</span>
            {:else if needle}
              {#each parts(t.title, needle) as p, i (i)}{#if p.hit}<mark>{p.s}</mark>{:else}{p.s}{/if}{/each}
            {:else}
              {t.title}
            {/if}
          </span>
          <span class="time num">{stamp(t.updated_ms)}</span>
        </div>
        <p class="prev">
          {#if snippet !== null}
            {#each parts(snippet, needle) as p, i (i)}{#if p.hit}<mark>{p.s}</mark>{:else}{p.s}{/if}{/each}
          {:else}
            {t.preview || (t.count ? `${t.count} messages` : 'No messages yet')}
          {/if}
        </p>
      </div>
    </SwipeRow>
  {/if}
{/snippet}

<Sheet bind:open title="Chats" detents={['large']} onclose={reset}>
  {#snippet trailing()}
    <Pressable class="compose" label="New chat" onclick={() => pick(null)} haptic="light">
      <Icon name="edit" size={21} stroke={2} />
    </Pressable>
  {/snippet}

  {#if chat.threads.length}
    <div class="search"><SearchField bind:value={q} placeholder="Search chats" cancel={false} /></div>
  {/if}

  {#if !chat.threads.length && chat.syncing}
    <div class="sk" aria-busy="true">
      {#each [0, 1, 2, 3, 4] as i (i)}<Skeleton h={66} r="12px" delay={0} />{/each}
    </div>
  {:else if !chat.threads.length}
    <EmptyState icon="assistant" title="No chats yet" body="Your conversations are saved on your PC and show up here on every device you pair." compact>
      {#snippet action()}<Button variant="tinted" icon="edit" onclick={() => pick(null)}>Start a chat</Button>{/snippet}
    </EmptyState>
  {:else if needle}
    {#if results.length}
      <h3 class="gh t-eyebrow">{results.length} {results.length === 1 ? 'chat' : 'chats'}</h3>
      <div class="list surface">
        {#each results as r (r.t.id)}{@render row(r.t, r.m.text)}{/each}
      </div>
      {#if searching}
        <p class="foot"><Spinner size={13} /> Searching older chats on your PC…</p>
      {:else if searchError}
        <p class="foot">Showing chats on this device. Couldn’t search your PC.</p>
      {/if}
    {:else if searching}
      <div class="searching"><Spinner size={18} /><span>Searching your chats…</span></div>
    {:else}
      <EmptyState icon="search" title="No chats match" body={searchError ? `Nothing on this device mentions “${needle}”, and your PC couldn’t be searched.` : `Nothing in your chats mentions “${needle}”.`} compact>
        {#snippet action()}
          {#if onask}<Button variant="tinted" icon="sparkle" onclick={ask}>Ask about “{needle.length > 28 ? `${needle.slice(0, 27)}…` : needle}”</Button>{/if}
        {/snippet}
      </EmptyState>
    {/if}
  {:else}
    {#each groups as g (g.label)}
      <section class="group">
        <h3 class="gh t-eyebrow">{#if g.label === 'Pinned'}<span class="pinned"><Icon name="pin" size={11} stroke={2.4} /></span>{/if}{g.label}</h3>
        <div class="list surface">
          {#each g.items as t (t.id)}{@render row(t, null)}{/each}
        </div>
      </section>
    {/each}
    {#if chat.syncError}
      <div class="sync">
        <Icon name="cloud" size={15} />
        <span>Couldn’t sync with your PC. Showing chats saved on this device.</span>
        <Button variant="plain" size="sm" onclick={() => chat.refresh()} loading={chat.syncing}>Retry</Button>
      </div>
    {/if}
  {/if}
</Sheet>

<style>
  :global(.compose) {
    width: 44px;
    height: 44px;
    margin: -6px -6px -6px 0;
    display: grid;
    place-items: center;
    border-radius: 50%;
    color: var(--accent);
  }
  .search {
    margin: 2px 0 var(--sp-5, 20px);
  }
  .sk {
    display: grid;
    gap: 8px;
  }
  .group {
    margin: 0 0 var(--sp-6);
  }
  .gh {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 0 var(--sp-4) 7px;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .list {
    border-radius: var(--r-card);
    overflow: hidden;
  }
  .row {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-height: 66px;
    margin-left: var(--sp-4);
    padding: 11px var(--sp-4) 11px 0;
  }
  /* inset hairline between rows (each row sits in its own context-menu host) */
  :global(.cm-host + .cm-host) .row::before,
  .rename + :global(.cm-host .row::before) {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
  }
  .top {
    display: flex;
    align-items: baseline;
    gap: var(--sp-2);
  }
  .title {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--label);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .time {
    flex-shrink: 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .prev {
    margin: 0;
    font-size: var(--fs-subhead);
    line-height: 1.33;
    color: var(--label-2);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
  }
  mark {
    background: color-mix(in oklch, var(--warn) 30%, transparent);
    color: var(--label);
    border-radius: 3px;
    padding: 0 1px;
  }
  .pinned {
    display: inline-grid;
    flex-shrink: 0;
    color: oklch(0.74 0.15 70);
  }
  .naming {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--label-3);
    font-weight: var(--w-regular);
  }
  .rename {
    padding: 10px 12px;
  }
  .rename input {
    width: 100%;
    height: 44px;
    padding: 0 12px;
    border-radius: var(--r-control);
    border: 0;
    outline: 2px solid var(--accent);
    background: var(--fill-3);
    color: var(--label);
    font: inherit;
    font-size: var(--fs-body);
  }
  .foot {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    margin: 10px 4px 24px;
    color: var(--label-3);
    font-size: var(--fs-footnote);
    text-align: center;
  }
  .searching {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    padding: 48px 0;
    color: var(--label-3);
    font-size: var(--fs-subhead);
  }
  .sync {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: -8px var(--sp-4) 24px;
    color: var(--label-3);
    font-size: var(--fs-footnote);
  }
  .sync span {
    flex: 1;
  }
</style>
