<!--
  The PC's recent clipboard (GET /clipboard/history, refreshed when the `clipboard` topic says it
  changed). Each row knows what it holds (clipkind.ts) and a tap does the obvious thing: links open,
  one-time codes and passwords reveal for 10 s and copy, everything else copies to this phone. The
  trailing glyph is always the same icon-only Copy. Codes, passwords and keys are masked and drop out
  of the list two minutes after they were copied, like iOS "From Messages" codes. Swipe left to
  remove an entry (DELETE /clipboard/history/{id}, with Undo). Each row says which app copied it
  (`source_app`, mock-only for now). Long-press → paste on the PC / put back on it.
    <ClipHistory onkey={key} phone="iPhone" />
-->
<script module lang="ts">
  /** entries removed on this phone this session (kept hidden even if the agent can't delete them) */
  const goneIds = new Set<string>();
</script>

<script lang="ts">
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import SwipeRow from './SwipeRow.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { nav } from '$lib/router/router.svelte.js';
  import type { ClipboardHistory, ClipboardHistoryEntry, ClipboardTopic } from '$lib/types/desktop';
  import { SECRET_TTL, appName, classify, host, spaced, type ClipInfo } from './clipkind';

  interface Props {
    /** send a key chord to the PC (used for Ctrl+V after putting a clip back) */
    onkey: (key: string, mods: string[]) => void;
    phone: string;
    /** rows to show */
    limit?: number;
  }
  let { onkey, phone, limit = 4 }: Props = $props();

  /** `source_app` (owner exe when it was copied) isn't in the agent's history yet — see backend gaps */
  type Entry = ClipboardHistoryEntry & { source_app?: string | null };
  type Row = { e: Entry; c: ClipInfo | null };

  const clip = topic<ClipboardTopic>('clipboard');
  let hist = $state<Entry[] | null>(null);
  let failed = $state(false);
  let busy = $state<string | null>(null);
  let copied = $state<string | null>(null);
  let now = $state(Date.now());
  /** secrets revealed right now (id → hide-at) */
  let shown = $state<Record<string, number>>({});
  let gone = $state<string[]>([...goneIds]);
  /** the row whose Delete is showing */
  let openId = $state<string | null>(null);

  async function load() {
    try {
      const r = await api.get<ClipboardHistory>('/clipboard/history', { retries: 0 });
      hist = (r.entries ?? []) as Entry[];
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

  const all = $derived<Row[]>((hist ?? []).filter((e) => !gone.includes(e.id)).map((e) => ({ e, c: e.kind === 'text' && e.text ? classify(e.text) : null })));
  const live = $derived(all.filter((r) => !r.c?.secret || now - r.e.ts < SECRET_TTL));
  const rows = $derived(live.slice(0, limit));
  const hasSecret = $derived(rows.some((r) => r.c?.secret));
  // secrets count down by the second; everything else only needs "x min ago" fresh
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), hasSecret ? 1000 : 30_000);
    return () => clearInterval(t);
  });
  // drop reveals that timed out
  $effect(() => {
    const due = Object.entries(shown).filter(([, at]) => at <= now);
    if (due.length) shown = Object.fromEntries(Object.entries(shown).filter(([, at]) => at > now));
  });

  const one = (s: string) => s.replace(/\s+/g, ' ').trim();
  const isApple = typeof navigator !== 'undefined' && /iPhone|iPad|Macintosh/.test(navigator.userAgent);
  const openLabel = $derived(isApple ? 'Open in Safari' : `Open on ${phone}`);

  function when(ts: number) {
    const s = Math.max(0, Math.round((now - ts) / 1000));
    if (s < 45) return 'Just now';
    const m = Math.round(s / 60);
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    return h < 24 ? `${h} hr ago` : `${Math.round(h / 24)} d ago`;
  }
  const left = (ts: number) => {
    const s = Math.max(0, Math.ceil((ts + SECRET_TTL - now) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  function sub(r: Row) {
    const src = appName(r.e.source_app);
    const from = src ? (r.e.source_app === 'ao-agent.exe' ? `from ${phone}` : `from ${src}`) : null;
    // secrets: the countdown already says how fresh it is
    const parts = [from, r.c?.secret ? null : when(r.e.ts)];
    if (r.c?.secret) parts.push(`hides in ${left(r.e.ts)}`);
    else if (r.c?.kind === 'code' && r.e.chars) parts.push(`${r.e.text?.split('\n').length ?? 1} lines`);
    return parts.filter(Boolean).join(' · ');
  }
  /** "Your Microsoft account verification code is …" → "Microsoft code"; Wi-Fi → "Hearth-5G password" */
  function secretTitle(r: Row) {
    const t = r.e.text ?? '';
    if (r.c?.kind === 'otp') {
      const brand = t.match(/\b([A-Z][a-zA-Z]+)(?:\s+account)?\s+(?:verification|security|sign[- ]in|login)?\s*code/);
      return brand && !/^(Your|The|This|Use|Enter)$/.test(brand[1]) ? `${brand[1]} code` : 'Verification code';
    }
    if (r.c?.kind === 'key') return /PRIVATE KEY/.test(t) ? 'Private key' : 'API key';
    const wifi = t.match(/wi-?fi[^:]*:\s*([^\s—-][^—\n]*?)\s*[—-]/i);
    return wifi ? `${wifi[1].trim()} password` : 'Password';
  }
  const secretValue = (r: Row) => (r.c?.kind === 'otp' ? spaced(r.c.otp ?? '') : (r.c?.value ?? ''));
  const dots = (r: Row) => '•'.repeat(r.c?.kind === 'otp' ? Math.min(8, Math.max(4, r.c.otp?.length ?? 6)) : 8);

  function reveal(r: Row) {
    const id = r.e.id;
    haptic('select');
    if (shown[id]) {
      const { [id]: _, ...rest } = shown;
      shown = rest;
    } else shown = { ...shown, [id]: Date.now() + 10_000 };
  }

  async function copyText(id: string, text: string, msg: string) {
    try {
      await navigator.clipboard.writeText(text);
      haptic('success');
      copied = id;
      setTimeout(() => copied === id && (copied = null), 1600);
      toast.success(msg, { icon: 'copy', duration: 1800 });
    } catch {
      haptic('error');
      toast.error("This browser can't write to the clipboard");
    }
  }
  function toPhone(r: Row) {
    const e = r.e;
    if (e.kind !== 'text' || !e.text) {
      haptic('tick');
      nav.push('clipboard');
      return;
    }
    if (r.c?.kind === 'otp') return void copyText(e.id, r.c.otp ?? '', `Code copied to ${phone}`);
    if (r.c?.secret) return void copyText(e.id, r.c.value ?? e.text, `Copied to ${phone} · hidden from the list in ${left(e.ts)}`);
    void copyText(e.id, e.text, `Copied to ${phone}`);
  }
  function openUrl(r: Row) {
    if (!r.c?.url) return;
    haptic('light');
    window.open(r.c.url, '_blank', 'noopener');
  }
  /** the row tap: open a link, reveal + copy a secret, copy anything else, open images in Clipboard */
  function primary(r: Row) {
    if (r.c?.kind === 'url') return openUrl(r);
    if (r.c?.secret) {
      shown = { ...shown, [r.e.id]: Date.now() + 10_000 };
      return toPhone(r);
    }
    toPhone(r);
  }
  function remove(r: Row) {
    const id = r.e.id;
    goneIds.add(id);
    gone = [...goneIds];
    let undone = false;
    const what = r.c?.secret ? secretTitle(r) : r.e.kind === 'image' ? 'Image' : r.c?.kind === 'url' ? 'Link' : 'Clip';
    toast.undo(`${what} removed from the PC’s clipboard history`, () => {
      undone = true;
      goneIds.delete(id);
      gone = [...goneIds];
      haptic('light');
    });
    // after the Undo window; an agent without per-entry delete keeps it hidden on this phone
    setTimeout(() => {
      if (!undone) void api.del(`/clipboard/history/${encodeURIComponent(id)}`, { retries: 0 }).catch(() => {});
    }, 5200);
  }
  const rowLabel = (r: Row) => {
    const c = r.c;
    if (!c) return `Image ${r.e.width ?? ''}×${r.e.height ?? ''}. Open in Clipboard`;
    if (c.secret) return `${secretTitle(r)}, hidden. Show and copy`;
    if (c.kind === 'url') return `${c.url}. ${openLabel}`;
    return `${one(r.e.text ?? '').slice(0, 80)}. Copy to ${phone}`;
  };
  async function backOnPc(e: Entry, paste: boolean) {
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

  function menu(r: Row): MenuItem[] {
    const e = r.e;
    if (e.kind !== 'text') return [{ label: 'Open in Clipboard', icon: 'image', run: () => nav.push('clipboard') }, { label: 'Remove', icon: 'trash', destructive: true, run: () => remove(r) }];
    const pc: MenuItem[] = [
      { label: 'Paste on PC', icon: 'clipboard', run: () => void backOnPc(e, true) },
      { label: 'Put back on PC clipboard', icon: 'refresh', run: () => void backOnPc(e, false) },
      { label: 'Remove', icon: 'trash', destructive: true, run: () => remove(r) },
    ];
    if (r.c?.kind === 'url') return [{ label: openLabel, icon: 'external', run: () => openUrl(r) }, { label: 'Copy link', icon: 'copy', run: () => toPhone(r) }, ...pc];
    if (r.c?.kind === 'otp') return [{ label: 'Copy Code', icon: 'copy', run: () => toPhone(r) }, { label: shown[e.id] ? 'Hide' : 'Show code', icon: shown[e.id] ? 'eye-off' : 'eye', run: () => reveal(r) }, ...pc];
    if (r.c?.secret) return [{ label: `Copy ${r.c.label.toLowerCase()}`, icon: 'copy', run: () => toPhone(r) }, { label: shown[e.id] ? 'Hide' : 'Show', icon: shown[e.id] ? 'eye-off' : 'eye', run: () => reveal(r) }, ...pc];
    return [{ label: `Copy to ${phone}`, icon: 'copy', run: () => toPhone(r) }, ...pc];
  }
  const menuTitle = (r: Row) => (r.e.kind !== 'text' ? 'Image' : r.c?.secret ? secretTitle(r) : one(r.e.text ?? '').slice(0, 60));
  const tint = (c: ClipInfo | null) => (!c ? 'img' : c.secret ? 'secret' : c.kind === 'url' ? 'link' : c.kind === 'code' ? 'code' : 'text');
</script>

<ListGroup
  header="PC clipboard"
  class="cliphist"
  footer={hasSecret
    ? 'Codes and passwords stay hidden until you tap them, and leave this list two minutes after they were copied. Swipe left on a row to remove it.'
    : rows.length
      ? 'Swipe left on a row to remove it from your PC’s history.'
      : undefined}
>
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
    {#each rows as r (r.e.id)}
      {@const c = r.c}
      {@const e = r.e}
      {@const open = !!shown[e.id]}
      <ContextMenu title={menuTitle(r)} items={menu(r)}>
        <SwipeRow
          class="crow"
          open={openId === e.id}
          onopenchange={(o) => (openId = o ? e.id : null)}
          ondelete={() => remove(r)}
          onselect={() => {
            if (c) return primary(r);
            haptic('tick');
            nav.push('clipboard');
          }}
          label={rowLabel(r)}
        >
          <span class="crow-main">
            <span class="ic {tint(c)}"><Icon name={c?.icon ?? 'image'} size={17} stroke={2} /></span>
            <span class="txt">
              {#if c?.secret}
                <span class="ttl"><span class="ttl-l">{secretTitle(r)}</span></span>
                <span class="mask" class:open aria-live="polite">
                  {#key open}<span class="mask-v" class:mono={c.kind !== 'otp'} class:num={c.kind === 'otp'}>{open ? secretValue(r) : dots(r)}</span>{/key}
                  <Icon name={open ? 'eye-off' : 'eye'} size={12} stroke={2.2} />
                </span>
              {:else if c?.kind === 'url'}
                <span class="ttl"><span class="ttl-l"><strong>{host(c.url ?? '')}</strong><span class="path">{(c.url ?? '').replace(/^https?:\/\/(www\.)?[^/]+/, '')}</span></span></span>
              {:else if c?.kind === 'code'}
                <span class="ttl"><span class="ttl-l mono">{one((e.text ?? '').split('\n')[0])}</span></span>
              {:else if c}
                <span class="ttl"><span class="ttl-l">{one(e.text ?? '') || ' '}</span></span>
              {:else}
                <span class="ttl"><span class="ttl-l">Image · {e.width ?? '?'}×{e.height ?? '?'}</span></span>
              {/if}
              <span class="sb" class:warn={c?.secret && now - e.ts > SECRET_TTL - 30_000}>{sub(r)}</span>
            </span>
          </span>
          {#snippet trailing()}
            <span class="crow-acc">
              {#if busy === e.id}
                <span class="acc-i"><Spinner size={16} /></span>
              {:else if copied === e.id}
                <span class="acc-i ok"><Icon name="check" size={17} stroke={2.4} /></span>
              {:else if c}
                <Pressable
                  class="icon-btn"
                  haptic={false}
                  label={c.kind === 'otp' ? 'Copy code' : c.kind === 'url' ? 'Copy link' : c.secret ? `Copy ${c.label.toLowerCase()}` : `Copy to ${phone}`}
                  onclick={() => toPhone(r)}><Icon name="copy" size={17} stroke={2} /></Pressable
                >
              {:else}
                <span class="acc-i" aria-hidden="true"><Icon name="chevron-right" size={16} stroke={2.2} /></span>
              {/if}
            </span>
          {/snippet}
        </SwipeRow>
      </ContextMenu>
    {/each}
  {/if}
</ListGroup>

<style>
  :global(.cliphist) {
    margin: 0 !important;
  }
  :global(.sw.crow) {
    position: relative;
  }
  /* separators between rows (each row lives in its own ContextMenu host), inset to the text */
  :global(:is(.lrow, .cm-host) + .cm-host .sw.crow)::before {
    content: '';
    position: absolute;
    left: 58px;
    right: 0;
    top: 0;
    height: 0.5px;
    background: var(--separator);
    z-index: 1;
  }
  .crow-main {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 60px;
    padding: 9px 4px 9px var(--sp-4);
    text-align: left;
  }
  .ic {
    flex: none;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: #fff;
    background: oklch(0.56 0.012 var(--hue));
  }
  .ic.link {
    background: oklch(0.64 0.13 235);
  }
  .ic.code {
    background: oklch(0.42 0.02 var(--hue));
  }
  .ic.secret {
    background: oklch(0.74 0.15 70);
  }
  .txt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .ttl {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .ttl-l {
    min-width: 0;
    font-size: var(--fs-body);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ttl-l strong {
    font-weight: var(--w-semibold);
  }
  .path {
    color: var(--label-3);
  }
  .mono {
    font-family: var(--font-mono);
    font-size: var(--fs-subhead);
  }
  .mask {
    flex: none;
    align-self: flex-start;
    max-width: 100%;
    margin: 1px 0;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 24px;
    padding: 0 8px;
    border-radius: 7px;
    background: var(--fill-3);
    color: var(--label-3);
    box-shadow: inset 0 0 0 0.5px var(--hairline);
  }
  .mask.open {
    background: color-mix(in srgb, var(--warn) 14%, transparent);
    color: var(--label);
  }
  .mask-v {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    letter-spacing: 0.06em;
    animation: unblur 260ms var(--ease-out) both;
  }
  .mask:not(.open) .mask-v {
    letter-spacing: 0.12em;
    filter: blur(0.6px);
  }
  @keyframes unblur {
    from {
      filter: blur(6px);
      opacity: 0.4;
    }
  }
  .sb {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .sb.warn {
    color: var(--warn);
  }
  .crow-acc {
    flex: none;
    display: flex;
    align-items: center;
    padding-right: 8px;
  }
  .crow-acc :global(.icon-btn) {
    display: grid !important;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    color: var(--label-3);
  }
  .acc-i {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    color: var(--label-3);
  }
  .acc-i.ok {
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
  @media (prefers-reduced-motion: reduce) {
    .mask-v {
      animation: none;
    }
  }
</style>
