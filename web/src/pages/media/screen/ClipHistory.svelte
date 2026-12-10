<!--
  The PC's recent clipboard (GET /clipboard/history, refreshed when the `clipboard` topic says it
  changed). Tap a clip → copied to this phone. Long-press → paste it on the PC / put it back on the
  PC clipboard. The first row sends this phone's clipboard to the PC (POST /clipboard).
    <ClipHistory onkey={key} phone="iPhone" />
-->
<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import ContextMenu from '$lib/ui/ContextMenu.svelte';
  import { topic } from '$lib/core/live.svelte';
  import { api } from '$lib/core/api';
  import { ago } from '$lib/core/format';
  import { toast } from '$lib/core/toast.svelte';
  import { haptic } from '$lib/core/haptics';
  import { nav } from '$lib/router/router.svelte';
  import type { ClipboardHistory, ClipboardHistoryEntry, ClipboardTopic } from '$lib/types/desktop';

  interface Props {
    /** send a key chord to the PC (used for Ctrl+V after putting a clip back) */
    onkey: (key: string, mods: string[]) => void;
    phone: string;
    /** rows to show */
    limit?: number;
  }
  let { onkey, phone, limit = 4 }: Props = $props();

  const clip = topic<ClipboardTopic>('clipboard');
  let hist = $state<ClipboardHistoryEntry[] | null>(null);
  let failed = $state(false);
  let busy = $state<string | null>(null);
  let copied = $state<string | null>(null);
  let now = $state(Date.now());

  async function load() {
    try {
      const r = await api.get<ClipboardHistory>('/clipboard/history', { retries: 0 });
      hist = r.entries ?? [];
      failed = false;
    } catch {
      failed = hist === null;
    }
  }
  // initial load + whenever the PC clipboard changes
  $effect(() => {
    void clip.value?.changed_ms;
    void clip.value?.count;
    void load();
  });
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(t);
  });

  const rows = $derived((hist ?? []).slice(0, limit));
  const one = (s: string) => s.replace(/\s+/g, ' ').trim();

  async function toPhone(e: ClipboardHistoryEntry) {
    if (e.kind !== 'text' || !e.text) {
      haptic('tick');
      nav.push('clipboard');
      return;
    }
    try {
      await navigator.clipboard.writeText(e.text);
      haptic('success');
      copied = e.id;
      setTimeout(() => copied === e.id && (copied = null), 1600);
      toast.success(`Copied to ${phone}`, { icon: 'copy', duration: 1800 });
    } catch {
      haptic('error');
      toast.error("This browser can't write to the clipboard");
    }
  }
  async function backOnPc(e: ClipboardHistoryEntry, paste: boolean) {
    busy = e.id;
    try {
      await api.post(`/clipboard/history/${encodeURIComponent(e.id)}/copy`, {});
      if (paste) {
        await new Promise((r) => setTimeout(r, 80));
        onkey('v', ['ctrl']);
      }
      haptic('success');
      toast.success(paste ? 'Pasted on your PC' : 'On your PC’s clipboard', { icon: 'clipboard', duration: 1800 });
    } catch (err) {
      haptic('error');
      toast.error(err);
    } finally {
      busy = null;
    }
  }
  let sending = $state(false);
  async function sendPhone() {
    if (sending) return;
    let t = '';
    try {
      t = await navigator.clipboard.readText();
    } catch {
      toast.error(`Allow clipboard access to send ${phone}’s clipboard`);
      return;
    }
    if (!t) {
      toast.show(`${phone}’s clipboard is empty`, { icon: 'clipboard' });
      return;
    }
    sending = true;
    try {
      await api.post('/clipboard', { text: t });
      haptic('success');
      toast.success(`Sent ${t.length} character${t.length === 1 ? '' : 's'} to your PC`, { icon: 'clipboard', detail: 'Press Ctrl+V on the PC, or use Paste on the keyboard sheet' });
      void load();
    } catch (err) {
      haptic('error');
      toast.error(err);
    } finally {
      sending = false;
    }
  }
</script>

<ListGroup header="PC clipboard" class="cliphist">
  {#snippet action()}
    <Button variant="plain" size="sm" haptic="tick" onclick={() => nav.push('clipboard')}>See all</Button>
  {/snippet}
  <ListRow title="Send {phone}’s clipboard" subtitle="Puts what you copied here on the PC" icon="upload" iconTint="accent" onclick={sendPhone} haptic="tick">
    {#snippet accessory()}{#if sending}<Spinner size={16} />{/if}{/snippet}
  </ListRow>
  {#if hist === null && !failed}
    {#each [0, 1, 2] as i (i)}
      <div class="sk" aria-hidden="true"><span class="sk-ic"></span><span class="sk-l"><span style="width:{70 - i * 14}%"></span><span style="width:28%"></span></span></div>
    {/each}
  {:else if failed}
    <div class="empty"><Icon name="warning" size={15} stroke={2} />Couldn’t load the PC’s clipboard history</div>
  {:else if !rows.length}
    <div class="empty"><Icon name="clipboard" size={15} stroke={2} />Things you copy on the PC show up here</div>
  {:else}
    {#each rows as e (e.id)}
      {@const text = e.kind === 'text'}
      <ContextMenu
        title={text ? one(e.text ?? '').slice(0, 60) : 'Image'}
        items={text
          ? [
              { label: `Copy to ${phone}`, icon: 'copy', run: () => void toPhone(e) },
              { label: 'Paste on PC', icon: 'clipboard', run: () => void backOnPc(e, true) },
              { label: 'Put back on PC clipboard', icon: 'refresh', run: () => void backOnPc(e, false) },
            ]
          : [{ label: 'Open in Clipboard', icon: 'image', run: () => nav.push('clipboard') }]}
      >
        <ListRow
          title={text ? one(e.text ?? '') || ' ' : `Image · ${e.width ?? '?'}×${e.height ?? '?'}`}
          subtitle={`${ago(e.ts, now)}${text && e.chars ? ` · ${e.chars.toLocaleString()} character${e.chars === 1 ? '' : 's'}` : ''}`}
          icon={text ? 'text' : 'image'}
          iconTint="neutral"
          haptic={false}
          onclick={() => void toPhone(e)}
        >
          {#snippet accessory()}
            <span class="acc" class:ok={copied === e.id}>
              {#if busy === e.id}<Spinner size={16} />{:else if copied === e.id}<Icon name="check" size={17} stroke={2.4} />{:else if text}<Icon name="copy" size={17} stroke={2} />{:else}<Icon name="chevron-right" size={16} stroke={2.2} />{/if}
            </span>
          {/snippet}
        </ListRow>
      </ContextMenu>
    {/each}
  {/if}
</ListGroup>

<style>
  :global(.cliphist) {
    margin: 0 !important;
  }
  .acc {
    display: grid;
    place-items: center;
    width: 28px;
    color: var(--label-3);
    transition: color var(--dur-fast) var(--ease-out);
  }
  .acc.ok {
    color: var(--good);
  }
  .empty {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 52px;
    padding: 0 16px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .sk {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 56px;
    padding: 0 16px;
  }
  .sk-ic {
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--skeleton);
  }
  .sk-l {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .sk-l span {
    height: 10px;
    border-radius: 5px;
    background: var(--skeleton);
  }
</style>
