<!--
  Chats list (Messages / Notes style). A compact header (compose on the leading side like Mail, Done on
  the trailing side), a large "Chats" title that hands off to the small centred one as you scroll, and
  one inset-grouped list (ListGroup) per section of two-line rows with hairlines inset to the text:
  Pinned, then Today / Yesterday / Previous 7 Days / Older once there are enough chats to fill them
  (fewer than 8 read as a single "Recent" list). A chat on a non-default model starts its preview with
  the model name in tertiary text. Chats auto-archived (Off / 30 / 90 days, set from the footer's
  Auto-archive button) collect in a collapsed "Archived" section at the bottom. The footer says how
  many chats there are and whether they're synced with the PC (Retry when it isn't).
  Swipe right to pin, swipe left to delete (a full swipe deletes straight away, with undo; the first
  time the sheet opens one row peeks its actions to teach the gesture); long-press for Rename, Generate
  title, Pin, Share as Markdown, Export PDF and Delete. Search matches titles and message text: chats
  this device has opened are searched locally at once, the agent's full-text search
  (`GET /ai/threads?q=`) fills in the rest; the matched words are highlighted. No match offers to ask
  the question instead.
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
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { ApiError } from '$lib/core/api';
  import { session } from '$lib/core/session.svelte.js';
  import { settings } from '$lib/core/settings.svelte.js';
  import { chat, type Thread, type ThreadMatch } from './store.svelte.js';
  import { previewText } from './md';
  import { loadModels, shortName } from './models';
  import { exportMarkdown, exportPdf } from './export';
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
  /** below this many unpinned chats there are no date sections, just one list */
  const SECTION_MIN = 8;
  const needle = $derived(q.trim());
  const pc = $derived(session.info?.name || session.info?.hostname || 'your PC');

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
      if (chat.isArchived(t)) continue;
      const i = t.pinned ? 0 : t.updated_ms >= today ? 1 : t.updated_ms >= today - DAY ? 2 : t.updated_ms >= today - 7 * DAY ? 3 : 4;
      g[i].items.push(t);
    }
    // A handful of chats reads best as one list (Messages): date sections only pay off once there are
    // enough rows to fill them, otherwise each header holds a lone row and the list breaks into tiles.
    const rest = g.slice(1).flatMap((x) => x.items);
    if (rest.length < SECTION_MIN) return [g[0], { label: g[0].items.length ? 'Recent' : '', items: rest }].filter((x) => x.items.length);
    return g.filter((x) => x.items.length);
  });
  const archived = $derived([...chat.threads].filter((t) => chat.isArchived(t)).sort((a, b) => b.updated_ms - a.updated_ms));
  let archivedOpen = $state(false);

  // ------------------------------------------------------------------ per-chat model override (preview prefix)
  let defaultModel = $state<string | null>(null);
  let names = $state<Record<string, string>>({});
  $effect(() => {
    if (!open || defaultModel) return;
    loadModels()
      .then((r) => {
        defaultModel = r.defaults?.chat ?? null;
        names = Object.fromEntries((r.models ?? []).map((m) => [m.id, shortName(m)]));
      })
      .catch(() => {});
  });
  function modelBadge(t: Thread): string | null {
    if (!t.model) return null;
    const def = chat.model || defaultModel;
    if (!def || t.model === def) return null;
    const a = names[t.model] ?? shortName(null, t.model);
    const b = names[def] ?? shortName(null, def);
    return a === b ? null : a.replace(/^(Gemini|Claude)\s+/, '');
  }

  // ------------------------------------------------------------------ one-time swipe hint
  const HINT_KEY = 'ao.assistant.swipeHint';
  let hintId = $state<string | null>(null);
  let coach = $state(false);
  $effect(() => {
    if (!open || needle || hintId || coach) return;
    const first = groups.find((g) => g.label !== 'Pinned')?.items[0] ?? groups[0]?.items[0];
    if (!first) return;
    let seen = true;
    try {
      seen = localStorage.getItem(HINT_KEY) === '1';
    } catch {
      /* private mode */
    }
    if (seen) return;
    // reduced motion: a static coach mark instead of a moving row
    if (settings.reducedMotion) coach = true;
    else hintId = first.id;
    try {
      localStorage.setItem(HINT_KEY, '1');
    } catch {
      /* private mode */
    }
  });

  // ------------------------------------------------------------------ large title → small title
  let compact = $state(false);
  function largeTitle(el: HTMLElement) {
    const io = new IntersectionObserver(([e]) => (compact = !e.isIntersecting), { threshold: 0, rootMargin: '-8px 0px 0px 0px' });
    io.observe(el);
    return { destroy: () => io.disconnect() };
  }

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

  const menu = (t: Thread) => [
    { label: 'Rename', icon: 'edit' as const, run: () => startRename(t) },
    { label: 'Generate title', icon: 'wand' as const, disabled: !t.synced, run: () => genTitle(t) },
    { label: t.pinned ? 'Unpin' : 'Pin', icon: t.pinned ? ('pin-off' as const) : ('pin' as const), run: () => pin(t) },
    { label: 'Share as Markdown', icon: 'share' as const, run: () => void exportMarkdown(t) },
    { label: 'Export PDF', icon: 'file' as const, run: () => void exportPdf(t) },
    { label: 'Delete', icon: 'trash' as const, destructive: true, run: () => del(t) },
  ];

  // ------------------------------------------------------------------ footer: auto-archive
  let archiveMenu = $state<ReturnType<typeof ContextMenu>>();
  const archiveItems = $derived(
    ([0, 30, 90] as const).map((d) => ({
      label: d ? `After ${d} days` : 'Never',
      checked: chat.archiveDays === d,
      run: () => {
        chat.setArchiveDays(d);
        haptic('success');
        if (d) toast.success(`Chats untouched for ${d} days move to Archived`, { duration: 2200 });
      },
    })),
  );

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

  function done() {
    haptic('tick');
    open = false;
  }

  function reset() {
    q = '';
    renaming = null;
    compact = false;
  }
</script>

{#snippet row(t: Thread, snippet: string | null, archivedRow = false)}
  {#if renaming === t.id}
    <form class="rename" onsubmit={(e) => (e.preventDefault(), commitRename())}>
      <input bind:this={input} bind:value={draft} onblur={commitRename} onkeydown={renameKey} aria-label="Chat name" maxlength="80" enterkeyhint="done" />
    </form>
  {:else}
    {@const badge = modelBadge(t)}
    <SwipeRow
      label="{t.pinned ? 'Pinned. ' : ''}{t.title}, {stamp(t.updated_ms)}{badge ? `, uses ${badge}` : ''}"
      selected={t.id === chat.currentId}
      onclick={() => pick(t.id)}
      menu={menu(t)}
      menuTitle={t.title}
      hint={hintId === t.id}
      leading={archivedRow ? undefined : { label: t.pinned ? 'Unpin' : 'Pin', icon: t.pinned ? 'pin-off' : 'pin', tone: 'warn', full: true, run: () => pin(t) }}
      trailing={{ label: 'Delete', icon: 'trash', tone: 'bad', full: true, removes: true, run: () => del(t) }}
    >
      <div class="row" class:two={snippet !== null}>
        <div class="top">
          <span class="title">
            {#if t.pinned && snippet !== null}<span class="pinned"><Icon name="pin" size={12} stroke={2.2} /></span>{/if}
            {#if titling === t.id}
              <span class="naming"><Spinner size={13} />Naming…</span>
            {:else if needle}
              <span class="tt">{#each parts(t.title, needle) as p, i (i)}{#if p.hit}<mark>{p.s}</mark>{:else}{p.s}{/if}{/each}</span>
            {:else}
              <span class="tt">{t.title}</span>
            {/if}
          </span>
          <span class="time num">{stamp(t.updated_ms)}</span>
        </div>
        <p class="prev">
          {#if badge}<span class="via" title="This chat uses {badge}">{badge} · </span>{/if}
          {#if snippet !== null}
            {#each parts(previewText(snippet, 220), needle) as p, i (i)}{#if p.hit}<mark>{p.s}</mark>{:else}{p.s}{/if}{/each}
          {:else}
            {previewText(t.preview) || (t.count ? `${t.count} messages` : 'No messages yet')}
          {/if}
        </p>
      </div>
    </SwipeRow>
  {/if}
{/snippet}

<Sheet bind:open detents={['large']} onclose={reset} closeButton={false}>
  {#snippet header()}
    <div class="hdr">
      <Pressable class="ts-compose" label="New chat" onclick={() => pick(null)} haptic="light">
        <Icon name="edit" size={22} stroke={2} />
      </Pressable>
      <!-- decorative: the large title below is the heading; this one fades in once it scrolls away -->
      <div class="htitle" class:show={compact || !chat.threads.length} aria-hidden="true">Chats</div>
      <button class="done" onclick={done}>Done</button>
    </div>
  {/snippet}

  {#if chat.threads.length}
    <h2 class="large t-large" use:largeTitle>Chats</h2>
    <div class="search"><SearchField bind:value={q} placeholder="Search chats" cancel={false} /></div>
  {/if}

  {#if !chat.threads.length && chat.syncing}
    <div class="sk list surface" aria-busy="true" aria-label="Loading chats">
      {#each [0, 1, 2, 3, 4, 5] as i (i)}
        <div class="skrow"><Skeleton w="46%" h={15} delay={0} /><Skeleton w="82%" h={13} delay={0} /></div>
      {/each}
    </div>
  {:else if !chat.threads.length}
    <EmptyState icon="assistant" title="No chats yet" body="Your conversations are saved on your PC and show up here on every device you pair." compact>
      {#snippet action()}<Button variant="tinted" icon="edit" onclick={() => pick(null)}>Start a chat</Button>{/snippet}
    </EmptyState>
  {:else if needle}
    {#if results.length}
      <ListGroup header="{results.length} {results.length === 1 ? 'Chat' : 'Chats'}" class="ts-group">
        {#each results as r (r.t.id)}{@render row(r.t, r.m.text)}{/each}
      </ListGroup>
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
    {#if coach}
      <div class="coach" role="note">
        <Icon name="hand" size={16} stroke={2} />
        <span>Swipe a chat right to pin it, left to delete. Touch and hold for more.</span>
        <button class="coach-x" onclick={() => { haptic('tick'); coach = false; }} aria-label="Dismiss tip"><Icon name="close" size={13} stroke={2.6} /></button>
      </div>
    {/if}
    {#each groups as g (g.label)}
      <!-- one inset-grouped list per section; rows are divided by inset hairlines, not split into cards -->
      <ListGroup header={g.label || undefined} class="ts-group">
        {#each g.items as t (t.id)}{@render row(t, null)}{/each}
      </ListGroup>
    {/each}
    {#if archived.length}
      <section class="archived" aria-label="Archived">
        <button class="ah t-eyebrow" onclick={() => { haptic('tick'); archivedOpen = !archivedOpen; }} aria-expanded={archivedOpen}>
          <span>Archived</span><span class="acount num">{archived.length}</span>
          <span class="chev" class:open={archivedOpen}><Icon name="chevron-right" size={14} stroke={2.6} /></span>
        </button>
        {#if archivedOpen}
          <div class="list surface">
            {#each archived as t (t.id)}{@render row(t, null, true)}{/each}
          </div>
        {/if}
      </section>
    {/if}
  {/if}

  {#snippet footer()}
    {#if chat.threads.length || chat.syncError}
      <div class="tb">
        <ContextMenu bind:this={archiveMenu} items={archiveItems} title="Archive chats untouched for…">
          <button
            class="arch"
            class:on={!!chat.archiveDays}
            onclick={() => { haptic('tick'); void archiveMenu?.show(); }}
            aria-label="Auto-archive chats: {chat.archiveDays ? `after ${chat.archiveDays} days untouched` : 'off'}"
            aria-haspopup="menu"
          >
            <!-- archive box (no `archive` glyph in icons.ts; drawn to match Icon's stroke style) -->
            <svg class="arch-ic" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="5" rx="1.5" />
              <path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9" />
              <path d="M10 13h4" />
            </svg>
            <span class="arch-txt" aria-hidden="true">
              <span class="arch-k">Auto-archive</span>
              <span class="arch-v">{chat.archiveDays ? `${chat.archiveDays} days` : 'Off'}</span>
            </span>
          </button>
        </ContextMenu>
        <div class="status" role="status">
          {#if chat.syncError}
            <span class="s1 bad"><Icon name="cloud" size={12} stroke={2.4} />Couldn’t sync with {pc}</span>
            <span class="s2">Showing chats saved on this device</span>
          {:else}
            <span class="s1">{chat.threads.length} {chat.threads.length === 1 ? 'chat' : 'chats'}{chat.archiveDays && archived.length ? ` · ${archived.length} archived` : ''}</span>
            <span class="s2">{#if chat.syncing}<Spinner size={10} />Syncing with {pc}…{:else}Synced with {pc}{/if}</span>
          {/if}
        </div>
        {#if chat.syncError}
          <button class="tb-btn retry" onclick={() => { haptic('light'); void chat.refresh(); }} disabled={chat.syncing}>
            {#if chat.syncing}<Spinner size={14} />{:else}Retry{/if}
          </button>
        {/if}
      </div>
    {/if}
  {/snippet}
</Sheet>

<style>
  /* ---------------- header: compose · title · Done on one line ---------------- */
  .hdr {
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    min-height: 48px;
    padding: 0 var(--sp-2) 4px;
  }
  :global(.ts-compose) {
    justify-self: start;
    width: 44px;
    height: 44px;
    display: grid !important;
    place-items: center;
    border-radius: 50%;
    color: var(--accent);
  }
  .htitle {
    margin: 0;
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    letter-spacing: -0.014em;
    opacity: 0;
    transition: opacity var(--dur-fast) var(--ease-out);
  }
  .htitle.show {
    opacity: 1;
  }
  .done {
    justify-self: end;
    min-width: 44px;
    height: 44px;
    padding: 0 var(--sp-2);
    color: var(--accent);
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    border-radius: 10px;
    transition: opacity var(--dur-fast) var(--ease-out);
  }
  .done:active {
    opacity: 0.5;
  }
  .done:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  .large {
    margin: 0 0 var(--sp-2) 2px;
  }
  .search {
    margin: 0 0 var(--sp-5, 20px);
  }

  /* ---------------- inset-grouped sections (ListGroup) ---------------- */
  .archived {
    margin: 0 0 var(--sp-6);
  }
  .ah {
    display: flex;
    align-items: flex-end;
    gap: 5px;
    width: 100%;
    min-height: 44px;
    margin: -17px 0 0; /* a 44pt target whose text sits where a ListGroup header would */
    padding: 0 var(--sp-4) 7px;
    text-align: left;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .acount {
    color: var(--label-3);
    font-weight: var(--w-regular);
  }
  .chev {
    display: inline-grid;
    margin-left: auto;
    color: var(--label-3);
    transition: transform var(--dur-fast) var(--ease-out);
  }
  .chev.open {
    transform: rotate(90deg);
  }
  .ah:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
    border-radius: 8px;
  }
  .list {
    border-radius: var(--r-card);
    overflow: hidden;
  }

  /* ---------------- rows: two lines, ~64pt ---------------- */
  .row {
    position: relative;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 1px;
    min-height: 64px;
    margin-left: var(--sp-4);
    padding: 9px var(--sp-4) 9px 0;
  }
  /* hairline between rows, inset to the text (each row sits in its own context-menu host) */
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
    align-items: center;
    gap: var(--sp-2);
    min-width: 0;
  }
  .title {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    letter-spacing: -0.014em;
    color: var(--label);
  }
  .tt {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .via {
    color: var(--label-3);
  }
  .time {
    flex-shrink: 0;
    font-size: var(--fs-subhead);
    color: var(--label-3);
  }
  .prev {
    margin: 0;
    font-size: var(--fs-subhead);
    line-height: 1.33;
    color: var(--label-2);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .two .prev {
    white-space: normal;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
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

  /* ---------------- loading / search / coach ---------------- */
  .sk {
    margin-top: 52px;
  }
  .skrow {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 8px;
    height: 64px;
    margin-left: var(--sp-4);
    padding-right: var(--sp-4);
  }
  .skrow + .skrow {
    border-top: 0.5px solid var(--separator);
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
  .coach {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 0 0 var(--sp-4);
    padding: 6px 4px 6px 14px;
    border-radius: var(--r-card);
    background: var(--accent-soft);
    color: var(--label);
    font-size: var(--fs-footnote);
    line-height: 1.35;
  }
  .coach :global(svg) {
    flex: none;
    color: var(--accent);
  }
  .coach span {
    flex: 1;
  }
  .coach-x {
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    color: var(--label-2);
  }

  /* ---------------- footer toolbar (Mail) ---------------- */
  .tb {
    display: grid;
    /* equal side columns keep the status centred under the sheet whatever the button says */
    grid-template-columns: 1fr minmax(0, max-content) 1fr;
    align-items: center;
    gap: var(--sp-2);
    margin: calc(-1 * var(--sp-3)) calc(-1 * var(--sp-5)) calc(-1 * var(--sp-2));
    padding: 0 var(--sp-3);
    border-top: 0.5px solid var(--separator);
    min-height: 52px;
  }
  .tb > :global(.cm-host) {
    justify-self: start;
    min-width: 0;
  }
  .arch {
    display: flex;
    align-items: center;
    gap: 7px;
    min-height: 44px;
    max-width: 100%;
    padding: 0 8px 0 6px;
    border-radius: 12px;
    color: var(--accent);
    text-align: left;
    transition: transform var(--dur-press) var(--ease-out);
  }
  .arch:active {
    transform: scale(0.96);
  }
  .arch:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  .arch-ic {
    flex: none;
  }
  .arch-txt {
    display: flex;
    flex-direction: column;
    min-width: 0;
    line-height: 1.2;
    white-space: nowrap;
  }
  .arch-k {
    color: var(--label-3);
    font-size: var(--fs-caption2);
  }
  .arch-v {
    color: var(--label-2);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
  }
  .arch.on .arch-v {
    color: var(--accent);
  }
  .tb-btn {
    justify-self: end;
    display: grid;
    place-items: center;
    height: 44px;
    border-radius: 12px;
    color: var(--accent);
    transition: transform var(--dur-press) var(--ease-out);
  }
  button.tb-btn:active {
    transform: scale(0.9);
  }
  .tb-btn:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  .retry {
    grid-column: 3;
    min-width: 44px;
    padding: 0 6px;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .status {
    display: flex;
    flex-direction: column;
    align-items: center;
    min-width: 0;
    text-align: center;
    line-height: 1.25;
  }
  .s1,
  .s2 {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 100%;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .s1 {
    color: var(--label);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
  }
  .s1.bad {
    color: var(--bad);
  }
  .s2 {
    color: var(--label-3);
    font-size: var(--fs-caption2);
  }

  :global([data-motion='reduce']) .htitle,
  :global([data-motion='reduce']) .chev {
    transition: none;
  }
</style>
