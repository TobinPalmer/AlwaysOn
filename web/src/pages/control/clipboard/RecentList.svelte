<!--
  Recent clips: the PC's own history merged with what this phone sent and AI results. Swipe right to
  pin, left to delete (long swipe commits), touch and hold for everything else. A search field
  appears once there are more than 10 entries.
-->
<script lang="ts">
  import { slide } from 'svelte/transition';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { settings } from '$lib/core/settings.svelte';
  import type { IconName } from '$lib/ui/icons';
  import SwipeRow from './SwipeRow.svelte';
  import { detect, spaced } from './detect';
  import { firstLine, type Row, type Source } from '../clip';

  interface Props {
    rows: Row[];
    /** text currently on the PC clipboard (gets the "On PC" tag) */
    pcText: string;
    /** PC-history id of the current clip */
    latestId?: string | null;
    now: number;
    canPaste: boolean;
    synced: boolean;
    max?: number;
    oncopy: (r: Row) => void;
    onrestore: (r: Row) => void;
    onpaste: (r: Row) => void;
    onedit: (r: Row) => void;
    onpin: (r: Row) => void;
    ondelete: (r: Row) => void;
    onclear: () => void;
  }
  let { rows, pcText, latestId = null, now, canPaste, synced, max = 25, oncopy, onrestore, onpaste, onedit, onpin, ondelete, onclear }: Props = $props();

  let query = $state('');
  let open = $state<{ key: string; side: 'lead' | 'trail' } | null>(null);

  const q = $derived(query.trim().toLowerCase());
  const shown = $derived(q ? rows.filter((r) => (r.kind === 'image' ? 'image picture photo screenshot' : r.text.toLowerCase()).includes(q)) : rows);

  const SRC: Record<Source, { label: string; icon: IconName }> = {
    pc: { label: 'PC', icon: 'laptop' },
    phone: { label: 'iPhone', icon: 'phone' },
    ai: { label: 'AI', icon: 'sparkle' },
  };

  function look(r: Row): { icon: IconName; title: string; mono: boolean; tint: string } {
    if (r.kind === 'image') return { icon: 'image', title: `Image · ${r.width ?? '?'} × ${r.height ?? '?'}`, mono: false, tint: 'warn' };
    const d = detect(r.text);
    if (d.kind === 'otp' && d.otp) return { icon: 'key', title: `Code ${spaced(d.otp)}`, mono: false, tint: 'good' };
    if (d.kind === 'url' && d.url) return { icon: 'link', title: d.url.hostname.replace(/^www\./, '') + (d.url.pathname.length > 1 ? d.url.pathname : ''), mono: false, tint: 'accent' };
    const tint = d.kind === 'code' || d.kind === 'json' ? 'neutral' : d.kind === 'address' ? 'bad' : r.source === 'ai' ? 'cool' : 'accent';
    return { icon: d.icon, title: firstLine(r.text) || '(blank)', mono: d.kind === 'code' || d.kind === 'json', tint };
  }

  function rel(at: number): string {
    const s = Math.max(0, Math.round((now - at) / 1000));
    if (s < 45) return 'Just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    const d = new Date(at);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  const isOnPc = (r: Row) => (r.kind === 'text' ? !!pcText && r.text === pcText : !!latestId && r.pcId === latestId);

  function menu(r: Row): MenuItem[] {
    if (r.kind === 'image') {
      return [
        ...(isOnPc(r) ? [{ label: 'Copy to This Phone', icon: 'copy' as const, run: () => oncopy(r) }] : []),
        { label: 'Delete', icon: 'trash', destructive: true, run: () => ondelete(r) },
      ];
    }
    return [
      { label: 'Copy to This Phone', icon: 'copy', run: () => oncopy(r) },
      ...(isOnPc(r) ? [] : [{ label: 'Put Back on PC', icon: 'laptop' as const, run: () => onrestore(r) }]),
      ...(canPaste ? [{ label: 'Send & Paste', icon: 'keyboard' as const, run: () => onpaste(r) }] : []),
      { label: 'Edit Before Sending', icon: 'edit', run: () => onedit(r) },
      { label: r.pinned ? 'Unpin' : 'Pin', icon: r.pinned ? 'pin-off' : 'pin', run: () => onpin(r) },
      { label: 'Delete', icon: 'trash', destructive: true, run: () => ondelete(r) },
    ];
  }

  const footer = $derived(
    synced
      ? `Your PC keeps its last ${max} copies; pins and things sent from this phone stay here. Swipe right to pin, left to delete.`
      : 'Kept on this phone. Swipe right to pin, left to delete; touch and hold for more.',
  );
</script>

<div class="recent">
  {#if rows.length > 10}
    <div class="search">
      <SearchField bind:value={query} placeholder="Search {rows.length} clips" cancel={false} />
    </div>
  {/if}

  <ListGroup header={q ? `${shown.length} match${shown.length === 1 ? '' : 'es'}` : 'Recent'} {footer}>
    {#snippet action()}
      {#if !q && rows.some((r) => !r.pinned)}
        <button type="button" class="clear" onclick={onclear}>Clear</button>
      {/if}
    {/snippet}
    {#each shown as r (r.key)}
      {@const l = look(r)}
      {@const src = SRC[r.source]}
      <div class="item" out:slide={{ duration: settings.reducedMotion ? 0 : 200 }}>
        <ContextMenu items={menu(r)} title={r.kind === 'image' ? l.title : firstLine(r.text, 40)}>
          <SwipeRow
            label="{l.title}, from {src.label}, {rel(r.at)}{r.pinned ? ', pinned' : ''}"
            open={open?.key === r.key ? open.side : null}
            onopenchange={(side) => (open = side ? { key: r.key, side } : null)}
            lead={r.kind === 'text' ? { label: r.pinned ? 'Unpin' : 'Pin', icon: r.pinned ? 'pin-off' : 'pin', tone: 'warn', run: () => onpin(r) } : undefined}
            trail={{ label: 'Delete', icon: 'trash', tone: 'bad', run: () => ondelete(r) }}
            onselect={() => oncopy(r)}
          >
            <div class="row">
              <span class="ic tint-{l.tint}"><Icon name={l.icon} size={16} stroke={2} /></span>
              <span class="body">
                <span class="t" class:mono={l.mono}>{l.title}</span>
                <span class="sub">
                  <span class="src src-{r.source}"><Icon name={src.icon} size={11} stroke={2.2} />{src.label}</span>
                  <span>{rel(r.at)}</span>
                  {#if r.kind === 'text' && (r.chars ?? r.text.length) > 80}<span>· {(r.chars ?? r.text.length).toLocaleString()} chars</span>{/if}
                </span>
              </span>
              <span class="acc">
                {#if r.pinned}<span class="pin" aria-hidden="true"><Icon name="pin" size={13} stroke={2.2} /></span>{/if}
                {#if isOnPc(r)}<span class="now">On PC</span>{/if}
              </span>
            </div>
          </SwipeRow>
        </ContextMenu>
      </div>
    {:else}
      <p class="none">No clips match “{query.trim()}”.</p>
    {/each}
  </ListGroup>
</div>

<style>
  .recent :global(.group) {
    margin: 0;
  }
  .search {
    margin-bottom: var(--sp-3);
  }
  .clear {
    appearance: none;
    border: 0;
    background: none;
    min-height: 44px;
    padding: 0 8px;
    font: inherit;
    font-size: var(--fs-subhead);
    color: var(--accent);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 60px;
    padding: 8px var(--sp-4);
  }
  /* inset hairline between rows (starts after the icon, like iOS) */
  .item + .item .row {
    background-image: linear-gradient(var(--separator), var(--separator));
    background-size: calc(100% - 60px) 0.5px;
    background-position: right top;
    background-repeat: no-repeat;
  }
  .ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    color: #fff;
  }
  /* same chip palette as ListRow */
  .tint-accent {
    background: var(--accent);
    color: var(--on-accent);
  }
  .tint-good {
    background: oklch(0.68 0.16 150);
  }
  .tint-warn {
    background: oklch(0.74 0.15 70);
  }
  .tint-bad {
    background: oklch(0.63 0.2 25);
  }
  .tint-cool {
    background: oklch(0.64 0.13 235);
  }
  .tint-neutral {
    background: oklch(0.56 0.012 var(--hue));
  }
  .body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .t {
    font-size: var(--fs-body);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .t.mono {
    font-family: var(--font-mono);
    font-size: var(--fs-subhead);
  }
  .sub {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    white-space: nowrap;
    overflow: hidden;
  }
  .src {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 1px 6px 1px 5px;
    border-radius: var(--r-pill);
    font-size: var(--fs-caption2, 11px);
    font-weight: var(--w-semibold);
    letter-spacing: 0.01em;
  }
  .src-pc {
    color: var(--accent);
    background: var(--accent-soft);
  }
  .src-phone {
    color: var(--good);
    background: color-mix(in oklch, var(--good) 14%, transparent);
  }
  .src-ai {
    color: var(--cool);
    background: color-mix(in oklch, var(--cool) 14%, transparent);
  }
  .acc {
    flex: none;
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .pin {
    display: inline-grid;
    color: var(--warn);
  }
  .now {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--accent);
    background: var(--accent-soft);
    padding: 2px 8px;
    border-radius: var(--r-pill);
    white-space: nowrap;
  }
  .none {
    margin: 0;
    padding: var(--sp-4);
    font-size: var(--fs-subhead);
    color: var(--label-3);
    text-align: center;
  }
</style>
