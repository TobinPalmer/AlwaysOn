<!--
  Share Link: a time-limited download link served through the agent's tunnel, so a file on the
  PC can be sent to someone without uploading it anywhere. POST /files/share {path, ttl_s}.
-->
<script lang="ts">
  import type { FileEntry } from '$lib/types/system';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { bytes } from '$lib/core/format';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import FileIcon from '../FileIcon.svelte';
  import FileThumb from '../FileThumb.svelte';
  import { KIND_LABEL, kindOf } from '../files';
  import { copyText, shareLink, type ShareLink } from './ops';

  interface Props {
    open: boolean;
    entry: FileEntry | null;
  }
  let { open = $bindable(false), entry }: Props = $props();

  const TTL = [
    { value: '3600', label: '1 Hour' },
    { value: '86400', label: '1 Day' },
    { value: String(7 * 86400), label: '7 Days' },
  ];
  let ttl = $state('86400');
  let link = $state<ShareLink | null>(null);
  let err = $state<string | null>(null);
  let seq = 0;

  async function make() {
    if (!entry) return;
    const my = ++seq;
    link = null;
    err = null;
    try {
      const r = await shareLink(entry.path, Number(ttl));
      if (my === seq) link = r;
    } catch (x) {
      if (my === seq) err = x instanceof Error ? x.message : 'Couldn’t create a link';
    }
  }
  $effect(() => {
    if (open && entry) void make();
  });

  const expires = $derived.by(() => {
    if (!link) return '';
    const d = new Date(link.expires_ms);
    const h = Math.round((link.expires_ms - Date.now()) / 3600e3);
    if (h <= 1) return `Expires at ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    if (h < 24) return `Expires in ${h} hours`;
    return `Expires ${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} at ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  });

  async function send() {
    if (!link || !entry) return;
    try {
      if (navigator.share) {
        await navigator.share({ title: entry.name, text: `${entry.name} (${bytes(entry.size)})`, url: link.url });
        haptic('success');
      } else copyText(link.url, 'Link copied');
    } catch (x) {
      if ((x as DOMException)?.name !== 'AbortError') toast.error(x);
    }
  }
</script>

<Sheet bind:open title="Share Link" subtitle="Anyone with the link can download it">
  {#if entry}
    <div class="sl-file">
      {#if entry.kind === 'dir'}<FileIcon kind="folder" size={44} />{:else}<FileThumb {entry} size={44} />{/if}
      <span class="sl-t">
        <span class="sl-n">{entry.name}</span>
        <span class="sl-s">{entry.kind === 'dir' ? 'Folder · sent as a .zip' : `${KIND_LABEL[kindOf(entry)]} · ${bytes(entry.size)}`}</span>
      </span>
    </div>

    <div class="sl-ttl">
      <span class="sl-l">Link works for</span>
      <Segmented options={TTL} bind:value={ttl} size="sm" label="Link lifetime" onchange={() => haptic('select')} />
    </div>

    <div class="sl-box" aria-live="polite">
      <span class="sl-i" aria-hidden="true"><Icon name="link" size={18} stroke={2.1} /></span>
      {#if link}
        <span class="sl-url">{link.url.replace(/^https:\/\//, '')}</span>
        <Button variant="plain" size="sm" icon="copy" label="Copy link" onclick={() => link && copyText(link.url, 'Link copied')} />
      {:else if err}
        <span class="sl-err">{err}</span>
        <Button variant="plain" size="sm" onclick={make}>Retry</Button>
      {:else}
        <span class="sl-url"><Skeleton w="72%" h={14} r="7px" delay={0} /></span>
      {/if}
    </div>
    <p class="sl-exp">
      <Icon name="clock" size={13} stroke={2.2} />
      {link ? expires : 'Creating a private link through your PC’s tunnel…'}
    </p>

    <div class="sl-btns">
      <Button full size="lg" icon="share" disabled={!link} onclick={send}>Send Link</Button>
    </div>
    <p class="sl-note">The file stays on your PC and downloads straight from it. The link stops working when it expires or your PC is off.</p>
  {/if}
</Sheet>

<style>
  .sl-file {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 2px 0 var(--sp-4);
  }
  .sl-t {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .sl-n {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sl-s {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .sl-ttl {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-bottom: var(--sp-4);
  }
  .sl-l {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    padding-left: 4px;
  }
  .sl-box {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 52px;
    padding: 4px 6px 4px 14px;
    border-radius: 14px;
    background: var(--surface);
    box-shadow: var(--shadow-card);
  }
  .sl-i {
    flex: none;
    color: var(--accent);
    display: grid;
  }
  .sl-url {
    flex: 1;
    min-width: 0;
    font-family: var(--font-mono);
    font-size: var(--fs-footnote);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sl-err {
    flex: 1;
    font-size: var(--fs-footnote);
    color: var(--bad);
  }
  .sl-exp {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 8px 4px 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .sl-btns {
    margin: var(--sp-5) 0 var(--sp-3);
  }
  .sl-note {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    text-align: center;
    padding: 0 var(--sp-4) var(--sp-2);
    line-height: 1.4;
  }
</style>
