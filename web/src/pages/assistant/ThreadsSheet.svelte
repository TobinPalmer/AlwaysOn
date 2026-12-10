<!--
  Chats list: search, Pinned / Today / Yesterday / Previous 7 days / Older. Long-press a chat for
  Rename, Pin, Share and Delete (with undo).
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { ago } from '$lib/core/format';
  import { tick } from 'svelte';
  import { chat, type Thread } from './store.svelte';

  let { open = $bindable(false), onpick }: { open?: boolean; onpick: (id: string | null) => void } = $props();

  let q = $state('');
  let renaming = $state<string | null>(null);
  let draft = $state('');
  let input = $state<HTMLInputElement>();

  const DAY = 86400e3;
  const groups = $derived.by(() => {
    const needle = q.trim().toLowerCase();
    const list = [...chat.threads]
      .filter((t) => !needle || t.title.toLowerCase().includes(needle) || t.preview.toLowerCase().includes(needle) || t.messages.some((m) => m.text.toLowerCase().includes(needle)))
      .sort((a, b) => b.updated_ms - a.updated_ms);
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const today = start.getTime();
    const g: { label: string; items: Thread[] }[] = [
      { label: 'Pinned', items: [] },
      { label: 'Today', items: [] },
      { label: 'Yesterday', items: [] },
      { label: 'Previous 7 days', items: [] },
      { label: 'Older', items: [] },
    ];
    for (const t of list) {
      const i = t.pinned ? 0 : t.updated_ms >= today ? 1 : t.updated_ms >= today - DAY ? 2 : t.updated_ms >= today - 7 * DAY ? 3 : 4;
      g[i].items.push(t);
    }
    return g.filter((x) => x.items.length);
  });

  async function startRename(t: Thread) {
    renaming = t.id;
    draft = t.title;
    await tick();
    input?.focus();
    input?.select();
  }
  function commitRename() {
    if (renaming && draft.trim()) {
      chat.rename(renaming, draft);
      haptic('success');
    }
    renaming = null;
  }

  function del(t: Thread) {
    const r = chat.remove(t.id);
    const timer = setTimeout(r.commit, 5200);
    toast.undo(`Deleted “${t.title.slice(0, 32)}”`, () => {
      clearTimeout(timer);
      r.undo();
    });
  }

  async function share(t: Thread) {
    const text = chat.transcript(t);
    try {
      if (navigator.share) await navigator.share({ title: t.title, text });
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
    { label: t.pinned ? 'Unpin' : 'Pin', icon: 'star' as const, run: () => chat.togglePin(t.id) },
    { label: 'Share', icon: 'share' as const, run: () => share(t) },
    { label: 'Delete', icon: 'trash' as const, destructive: true, run: () => del(t) },
  ];

  function pick(id: string | null) {
    open = false;
    onpick(id);
  }
</script>

<Sheet bind:open title="Chats" detents={['large']} onclose={() => ((q = ''), (renaming = null))}>
  {#if chat.threads.length > 3}
    <div class="search"><SearchField bind:value={q} placeholder="Search chats" cancel={false} /></div>
  {/if}

  <div class="new">
    <Button variant="tinted" full icon="edit" onclick={() => pick(null)}>New chat</Button>
  </div>

  {#if !chat.threads.length && chat.syncing}
    <div class="sk">
      {#each [0, 1, 2, 3] as i (i)}<Skeleton h={52} r="14px" delay={0} />{/each}
    </div>
  {:else if !chat.threads.length}
    <EmptyState icon="assistant" title="No chats yet" body="Your conversations are saved on your PC and appear here on every device you pair." compact />
  {:else if !groups.length}
    <EmptyState icon="search" title="No matches" body="Nothing in your chats mentions “{q}”." compact />
  {:else}
    {#each groups as g (g.label)}
      <ListGroup header={g.label}>
        {#each g.items as t (t.id)}
          {#if renaming === t.id}
            <form class="rename" onsubmit={(e) => { e.preventDefault(); commitRename(); }}>
              <input bind:this={input} bind:value={draft} onblur={commitRename} aria-label="Chat name" maxlength="80" enterkeyhint="done" />
            </form>
          {:else}
            <ContextMenu items={menu(t)} title={t.title}>
              <ListRow
                title={t.title}
                subtitle={t.preview || (t.count ? `${t.count} messages` : 'Empty chat')}
                value={ago(t.updated_ms)}
                checked={t.id === chat.currentId ? true : undefined}
                onclick={() => pick(t.id)}
                haptic="select"
              />
            </ContextMenu>
          {/if}
        {/each}
      </ListGroup>
    {/each}
    <p class="foot">Long-press a chat to rename, pin, share or delete it.{chat.syncError ? ` Couldn’t sync: ${chat.syncError}` : ''}</p>
  {/if}
</Sheet>

<style>
  .search {
    margin: 2px 0 12px;
  }
  .new {
    margin: 4px 0 18px;
  }
  .sk {
    display: grid;
    gap: 8px;
  }
  .rename {
    padding: 8px 12px;
  }
  .rename input {
    width: 100%;
    height: 40px;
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
    margin: 4px 4px 24px;
    color: var(--label-3);
    font-size: var(--fs-footnote);
    text-align: center;
  }
</style>
