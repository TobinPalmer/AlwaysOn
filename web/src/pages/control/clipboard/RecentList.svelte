<!--
  Recent clips: the PC's own history merged with what this phone sent (text, photos, files) and AI
  results. Two-line previews, the source device as a glyph (laptop / iPhone / sparkle), image
  thumbnails. One-time codes and passwords are masked until you tap the eye and vanish after two
  minutes (the countdown shows). Swipe right to pin, left to delete; touch and hold for the rest.
-->
<script lang="ts">
  import { slide } from 'svelte/transition';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte.js';
  import type { IconName } from '$lib/ui/icons';
  import SwipeRow from './SwipeRow.svelte';
  import HistThumb from './HistThumb.svelte';
  import Tip from './Tip.svelte';
  import Glyph from './Glyph.svelte';
  import { SENSITIVE_TTL, detect, jsonSummary, sensitive, spaced, type GlyphName } from './detect';
  import { bytes, firstLine, type Row, type Source } from '../clip';

  interface Props {
    rows: Row[];
    /** text currently on the PC clipboard */
    pcText: string;
    /** PC-history id of the current clip */
    latestId?: string | null;
    /** the image on the PC right now (thumbnail for its history row) */
    currentImage?: string;
    now: number;
    canPaste: boolean;
    /** the PC's history hasn't answered yet (skeleton rows) */
    loading?: boolean;
    oncopy: (r: Row) => void;
    onrestore: (r: Row) => void;
    onpaste: (r: Row) => void;
    onedit: (r: Row) => void;
    onpin: (r: Row) => void;
    ondelete: (r: Row) => void;
    onopen: (r: Row) => void;
    onclear: () => void;
  }
  let { rows, pcText, latestId = null, currentImage, now, canPaste, loading = false, oncopy, onrestore, onpaste, onedit, onpin, ondelete, onopen, onclear }: Props = $props();

  let query = $state('');
  let open = $state<{ key: string; side: 'lead' | 'trail' } | null>(null);
  let shownKeys = $state<string[]>([]);

  const SRC: Record<Source, { label: string; icon: IconName }> = {
    pc: { label: 'Copied on your PC', icon: 'laptop' },
    phone: { label: 'From this iPhone', icon: 'phone' },
    ai: { label: 'AI result', icon: 'sparkle' },
  };

  interface Look {
    icon: GlyphName;
    preview: string;
    /** what the screen reader / context menu calls it */
    name: string;
    mono: boolean;
    tint: string;
    secret: 'otp' | 'password' | null;
    masked: boolean;
    kind: string;
    /** shape note for structured clips ("JSON · 8 keys") instead of a character count */
    note?: string;
  }

  const looks = $derived.by(() => {
    const m = new Map<string, Look>();
    for (const r of rows) m.set(r.key, look(r, shownKeys.includes(r.key)));
    return m;
  });

  function look(r: Row, revealed: boolean): Look {
    if (r.kind === 'image') return { icon: 'image', preview: `Image · ${r.width ?? '?'} × ${r.height ?? '?'}`, name: 'Image', mono: false, tint: 'warn', secret: null, masked: false, kind: 'image picture photo screenshot' };
    if (r.kind === 'file') return { icon: 'file', preview: r.name ?? 'File', name: r.name ?? 'File', mono: false, tint: 'cool', secret: null, masked: false, kind: 'file document' };
    const d = detect(r.text);
    const secret = sensitive(r.text);
    const masked = !!secret && !revealed;
    const flat = r.text.trim().replace(/\s+/g, ' ');
    if (secret === 'otp' && d.otp) {
      return { icon: 'key', preview: masked ? 'One-time code ••• •••' : `${spaced(d.otp)} · ${flat}`, name: 'One-time code', mono: false, tint: 'good', secret, masked, kind: 'code otp' };
    }
    if (secret === 'password') return { icon: 'lock', preview: masked ? 'Password ••••••••••' : flat, name: 'Password', mono: false, tint: 'neutral', secret, masked, kind: 'password' };
    if (d.kind === 'url' && d.url) {
      return { icon: 'link', preview: d.url.hostname.replace(/^www\./, '') + decodeURIComponent(d.url.pathname.length > 1 ? d.url.pathname : ''), name: d.url.hostname.replace(/^www\./, ''), mono: false, tint: 'accent', secret, masked, kind: 'link url' };
    }
    const mono = d.kind === 'code' || d.kind === 'json';
    const tint = mono ? 'neutral' : d.kind === 'address' ? 'bad' : r.source === 'ai' ? 'cool' : 'accent';
    const note = d.kind === 'json' ? `JSON · ${jsonSummary(d.json, true)}` : undefined;
    return { icon: d.icon, preview: (mono ? r.text.trim().replace(/[ \t]+/g, ' ').replace(/\n\s*/g, d.kind === 'json' ? '' : ' ⏎ ') : flat) || '(blank)', name: firstLine(r.text, 40) || 'Text', mono, tint, secret, masked, kind: d.label.toLowerCase(), note };
  }

  const q = $derived(query.trim().toLowerCase());
  const shown = $derived(
    q
      ? rows.filter((r) => {
          const l = looks.get(r.key);
          const hay = [l?.masked ? '' : r.text, r.name ?? '', l?.kind ?? '', SRC[r.source].label, r.app ?? '', r.source === 'phone' ? 'iphone phone' : r.source === 'pc' ? 'pc computer' : 'ai'].join(' ').toLowerCase();
          return q.split(/\s+/).every((w) => hay.includes(w));
        })
      : rows,
  );

  function rel(at: number): string {
    const s = Math.max(0, Math.round((now - at) / 1000));
    if (s < 45) return 'Just now';
    if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    const d = new Date(at);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function left(at: number): string {
    const s = Math.max(0, Math.ceil((SENSITIVE_TTL - (now - at)) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  function toggleShow(key: string) {
    haptic('light');
    shownKeys = shownKeys.includes(key) ? shownKeys.filter((k) => k !== key) : [...shownKeys, key];
  }

  const isOnPc = (r: Row) => (r.kind === 'text' ? !!pcText && r.text === pcText : r.kind === 'image' && !!latestId && r.pcId === latestId);
  const thumbSrc = (r: Row) => r.thumb ?? (r.kind === 'image' && r.pcId && r.pcId === latestId ? currentImage : undefined);

  function menu(r: Row, l: Look): MenuItem[] {
    if (r.kind === 'file') {
      return [...(r.path ? [{ label: 'Open on PC', icon: 'laptop' as const, run: () => onopen(r) }] : []), { label: 'Delete', icon: 'trash', destructive: true, run: () => ondelete(r) }];
    }
    if (r.kind === 'image') {
      return [
        ...(thumbSrc(r) && (isOnPc(r) || r.thumb) ? [{ label: 'Copy to This Phone', icon: 'copy' as const, run: () => oncopy(r) }] : []),
        ...(r.pcId && !isOnPc(r) ? [{ label: 'Put Back on PC', icon: 'laptop' as const, run: () => onrestore(r) }] : []),
        { label: 'Delete', icon: 'trash', destructive: true, run: () => ondelete(r) },
      ];
    }
    return [
      ...(l.secret ? [{ label: l.masked ? 'Show' : 'Hide', icon: (l.masked ? 'eye' : 'eye-off') as IconName, run: () => toggleShow(r.key) }] : []),
      { label: 'Copy to This Phone', icon: 'copy', run: () => oncopy(r) },
      ...(isOnPc(r) ? [] : [{ label: 'Put Back on PC', icon: 'laptop' as const, run: () => onrestore(r) }]),
      ...(canPaste ? [{ label: 'Send & Paste', icon: 'keyboard' as const, run: () => onpaste(r) }] : []),
      ...(l.secret ? [] : [{ label: 'Edit Before Sending', icon: 'edit' as const, run: () => onedit(r) }]),
      { label: r.pinned ? 'Unpin' : 'Pin', icon: r.pinned ? 'pin-off' : 'pin', run: () => onpin(r) },
      { label: 'Delete', icon: 'trash', destructive: true, run: () => ondelete(r) },
    ];
  }

  const stop = (e: Event) => e.stopPropagation();
</script>

<section class="recent" aria-label="Recent clips">
  <div class="rh">
    <h3 class="t-eyebrow">{q ? `${shown.length} match${shown.length === 1 ? '' : 'es'}` : 'Recent'}</h3>
    {#if !q && rows.some((r) => !r.pinned)}
      <button type="button" class="clear" onclick={onclear}>Clear</button>
    {/if}
  </div>

  {#if rows.length > 6}
    <div class="search">
      <SearchField bind:value={query} placeholder="Search clips, links, codes, files" cancel={false} />
    </div>
  {/if}

  <Tip id="clipboard-recent" icon="hand" title="Swipe to pin or delete" body="Touch and hold a clip for more. One-time codes and passwords stay hidden and disappear after 2 minutes." />

  <ListGroup>
    {#if loading && !rows.length}
      {#each [0, 1, 2] as i (i)}
        <div class="row sk-row" aria-hidden="true">
          <Skeleton w={32} h={32} r="8px" delay={0} />
          <span class="body"><Skeleton lines={2} h={12} delay={0} /></span>
        </div>
      {/each}
    {/if}
    {#each shown as r (r.key)}
      {@const l = looks.get(r.key) ?? look(r, false)}
      {@const src = SRC[r.source]}
      <div class="item" out:slide={{ duration: settings.reducedMotion ? 0 : 200 }}>
        <ContextMenu items={menu(r, l)} title={l.masked ? l.name : r.kind === 'text' ? firstLine(r.text, 40) : l.preview}>
          <SwipeRow
            label="{l.masked ? l.name + ', hidden' : l.preview}, {r.app ? `copied in ${r.app}` : src.label}, {rel(r.at)}{r.pinned ? ', pinned' : ''}"
            open={open?.key === r.key ? open.side : null}
            onopenchange={(side) => (open = side ? { key: r.key, side } : null)}
            lead={r.kind === 'text' ? { label: r.pinned ? 'Unpin' : 'Pin', icon: r.pinned ? 'pin-off' : 'pin', tone: 'warn', run: () => onpin(r) } : undefined}
            trail={{ label: 'Delete', icon: 'trash', tone: 'bad', run: () => ondelete(r) }}
            onselect={() => (r.kind === 'file' ? onopen(r) : oncopy(r))}
          >
            <div class="row" class:media={r.kind === 'image'}>
              <span class="lead">
                {#if r.kind === 'image'}
                  <HistThumb id={r.local ? undefined : r.pcId} src={thumbSrc(r)} />
                {:else}
                  <span class="ic tint-{l.tint}"><Glyph name={l.icon} size={16} stroke={2} /></span>
                {/if}
              </span>
              <span class="body">
                <span class="t" class:mono={l.mono} class:masked={l.masked}>{l.preview}</span>
                <span class="sub">
                  <span class="src src-{r.source}" title={src.label}><Icon name={src.icon} size={13} stroke={2.1} /></span>
                  {#if r.app}<span class="app">{r.app} ·</span>{/if}
                  <span>{rel(r.at)}</span>
                  {#if l.secret && !r.pinned}
                    <span class="exp metric" aria-label="Disappears in {left(r.at)}"><Icon name="clock" size={11} stroke={2.2} />{left(r.at)}</span>
                  {:else if l.note}
                    <span>· {l.note}</span>
                  {:else if r.kind === 'file' && r.size != null}
                    <span>· {bytes(r.size)}</span>
                  {:else if r.kind === 'text' && (r.chars ?? r.text.length) > 140}
                    <span>· {(r.chars ?? r.text.length).toLocaleString()} chars</span>
                  {/if}
                </span>
              </span>
              <span class="acc">
                {#if r.pinned}<span class="pin" aria-hidden="true"><Icon name="pin" size={13} stroke={2.2} /></span>{/if}
                {#if l.secret}
                  <button type="button" class="eye" aria-label={l.masked ? 'Show' : 'Hide'} aria-pressed={!l.masked} onpointerdown={stop} onclick={(e) => (stop(e), toggleShow(r.key))}>
                    <Icon name={l.masked ? 'eye' : 'eye-off'} size={18} />
                  </button>
                {/if}
              </span>
            </div>
          </SwipeRow>
        </ContextMenu>
      </div>
    {:else}
      {#if !loading || rows.length}
        <p class="none">No clips match “{query.trim()}”.</p>
      {/if}
    {/each}
  </ListGroup>
</section>

<style>
  .recent {
    display: flex;
    flex-direction: column;
    gap: 0;
  }
  .recent :global(.group) {
    margin: 0;
  }
  /* own header so Clear lines up with the list's inset (the eyebrow's padding) */
  .rh {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 32px;
    padding: 0 var(--sp-4);
    margin-bottom: 2px;
  }
  .rh h3 {
    margin: 0;
    font-weight: var(--w-regular);
    letter-spacing: 0.02em;
  }
  .clear {
    appearance: none;
    border: 0;
    background: none;
    min-height: 44px;
    margin: -6px 0;
    padding: 0 0 0 16px;
    font: inherit;
    font-size: var(--fs-subhead);
    color: var(--accent);
  }
  .search {
    margin-bottom: var(--sp-3);
  }
  .recent > :global(.tip) {
    margin-bottom: var(--sp-3);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 64px;
    padding: 10px var(--sp-4);
  }
  /* inset hairline between rows (starts after the leading icon, like iOS) */
  .item + .item .row {
    background-image: linear-gradient(var(--separator), var(--separator));
    background-size: calc(100% - var(--sp-4) - 52px) 0.5px;
    background-position: right top;
    background-repeat: no-repeat;
  }
  .lead {
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
  }
  .ic {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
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
    gap: 3px;
  }
  .t {
    font-size: var(--fs-subhead);
    line-height: 1.32;
    color: var(--label);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
  }
  .t.mono {
    font-family: var(--font-mono);
    font-size: var(--fs-footnote);
  }
  .t.masked {
    color: var(--label-2);
    letter-spacing: 0.02em;
  }
  .sub {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    white-space: nowrap;
    overflow: hidden;
  }
  .src {
    display: inline-grid;
    place-items: center;
  }
  .app {
    color: var(--label-2);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .src-pc {
    color: var(--accent);
  }
  .src-phone {
    color: var(--good);
  }
  .src-ai {
    color: var(--cool);
  }
  .exp {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    margin-left: 2px;
    padding: 1px 6px;
    border-radius: var(--r-pill);
    background: color-mix(in oklch, var(--warn) 15%, transparent);
    color: var(--warn);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
  }
  .acc {
    flex: none;
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .pin {
    display: inline-grid;
    color: var(--warn);
  }
  .eye {
    appearance: none;
    border: 0;
    background: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin: -8px -12px -8px 0;
    border-radius: 50%;
    color: var(--accent);
  }
  .sk-row .body {
    padding-right: 30%;
  }
  .sk-row :global(.sk-wrap:first-child) {
    margin: 0 6px;
  }
  .none {
    margin: 0;
    padding: var(--sp-4);
    font-size: var(--fs-subhead);
    color: var(--label-3);
    text-align: center;
  }
</style>
