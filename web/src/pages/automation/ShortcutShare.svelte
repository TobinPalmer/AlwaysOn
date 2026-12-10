<!--
  "Add to Home Screen" and "Add to iOS Shortcuts" instructions for a shortcut's ?run= deep link.
  Home Screen: open the link in Safari → Share → Add to Home Screen (the icon runs it on launch).
  iOS Shortcuts: an "Open URLs" action with the copied link, then Siri ("Hey Siri, Movie night")
  or Back Tap can run it.
-->
<script lang="ts">
  import type { Shortcut } from '$lib/types/extras';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import ShortcutTile from './ShortcutTile.svelte';
  import { tileIcon } from './catalog';
  import { copyText, runLink } from './shortcutRun';
  import { qrSvg } from './editor-qr';

  interface Props {
    open?: boolean;
    shortcut: Shortcut | null;
    mode: 'home' | 'ios';
  }
  let { open = $bindable(false), shortcut, mode }: Props = $props();

  const link = $derived(shortcut ? runLink(shortcut.id) : '');
  const qr = $derived.by(() => {
    if (!link) return '';
    try {
      return qrSvg(link, { margin: 2, label: `QR code for ${shortcut?.name ?? 'this shortcut'}` });
    } catch {
      return '';
    }
  });

  async function copy() {
    if (await copyText(link)) {
      haptic('success');
      toast.success('Link copied', { icon: 'link' });
    } else {
      haptic('error');
      toast.warning('Couldn’t copy. Press and hold the link to copy it.');
    }
  }
  function openInSafari() {
    haptic('light');
    // from the installed app this hands the link to Safari, where Share → Add to Home Screen lives
    window.open(link, '_blank', 'noopener');
  }
  async function openShortcuts() {
    await copy();
    location.href = 'shortcuts://create-shortcut';
  }
</script>

<Sheet bind:open title={mode === 'home' ? 'Add to Home Screen' : 'Add to iOS Shortcuts'} detents={['medium', 'large']} closeButton class="ao-form-sheet">
  {#if shortcut}
    <div class="wrap">
      <div class="hero">
        <ShortcutTile name={shortcut.name} icon={tileIcon(shortcut.icon)} color={shortcut.color} count={shortcut.actions.length} dangerous={shortcut.dangerous} size="preview" />
      </div>

      <ol class="steps surface">
        {#if mode === 'home'}
          <li><span class="n">1</span><span>Tap <b>Open in Safari</b> below. It opens this shortcut’s link.</span></li>
          <li><span class="n">2</span><span>Tap Share <span class="glyph" aria-label="the Share button"><Icon name="upload" size={15} stroke={2.2} /></span> in Safari’s toolbar.</span></li>
          <li><span class="n">3</span><span>Choose <b>Add to Home Screen</b>, then <b>Add</b>.</span></li>
        {:else}
          <li><span class="n">1</span><span>Tap <b>Copy Link &amp; Open Shortcuts</b> below.</span></li>
          <li><span class="n">2</span><span>In Shortcuts, add the <b>Open URLs</b> action and paste the link.</span></li>
          <li><span class="n">3</span><span>Name it <b>{shortcut.name}</b> and tap <b>Done</b>.</span></li>
        {/if}
      </ol>

      <p class="hint">
        {#if mode === 'home'}
          The icon opens AlwaysOn and runs “{shortcut.name}” straight away{shortcut.dangerous ? ', after you hold to confirm' : ''}.
        {:else}
          Then say <b>“Hey Siri, {shortcut.name}”</b>, or set it as a Back Tap: Settings → Accessibility → Touch → Back Tap.
        {/if}
      </p>

      <button class="link" type="button" onclick={copy} aria-label="Copy link {link}">
        <Icon name="link" size={15} stroke={2.2} />
        <span class="url">{link}</span>
        <Icon name="copy" size={15} stroke={2.2} />
      </button>

      {#if qr}
        <div class="qr-row surface">
          <!-- eslint-disable-next-line svelte/no-at-html-tags -- generated locally by qrSvg, text escaped -->
          <span class="qr">{@html qr}</span>
          <span class="qr-tx">
            <b>Scan to open on another device</b>
            <span>Point a phone’s camera here to open “{shortcut.name}” there{mode === 'home' ? ', then add it to that Home Screen' : ''}.</span>
          </span>
        </div>
      {/if}
      <div class="btns">
        {#if mode === 'home'}
          <Button full icon="external" onclick={openInSafari}>Open in Safari</Button>
          <Button full variant="tinted" icon="copy" onclick={copy}>Copy Link</Button>
        {:else}
          <Button full icon="shortcut" onclick={openShortcuts}>Copy Link &amp; Open Shortcuts</Button>
          <Button full variant="tinted" icon="copy" onclick={copy}>Copy Link</Button>
        {/if}
      </div>
    </div>
  {/if}
</Sheet>

<style>
  .wrap {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 2px 0 10px;
  }
  .hero {
    display: grid;
    place-items: center;
    padding: 4px 0 6px;
  }
  .steps {
    list-style: none;
    margin: 0;
    padding: 4px 0;
  }
  .steps li {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding: 11px 16px;
    font-size: 16px;
    line-height: 1.35;
    color: var(--label);
  }
  .steps li + li {
    border-top: 0.5px solid var(--separator);
  }
  .n {
    flex: none;
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: var(--fill-2);
    color: var(--label-2);
    font-size: 13px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .glyph {
    display: inline-grid;
    vertical-align: -2px;
    color: var(--accent);
  }
  b {
    font-weight: 600;
  }
  .hint {
    margin: 0 16px;
    font-size: 13px;
    line-height: 1.4;
    color: var(--label-2);
  }
  .link {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    margin: 0;
    padding: 0 14px;
    border: 0;
    border-radius: 12px;
    background: var(--fill-3);
    color: var(--label-2);
    font: inherit;
    font-size: 13px;
    text-align: left;
  }
  .url {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-mono, ui-monospace, monospace);
  }
  .btns {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .qr-row {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 12px 16px 12px 12px;
  }
  .qr {
    flex: none;
    width: 104px;
    height: 104px;
    padding: 4px;
    border-radius: 12px;
    background: #fff;
    box-shadow: 0 0 0 0.5px var(--separator);
  }
  .qr :global(svg) {
    display: block;
    width: 100%;
    height: 100%;
  }
  .qr-tx {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
    font-size: 13px;
    line-height: 1.4;
    color: var(--label-2);
  }
  .qr-tx b {
    font-size: 15px;
    color: var(--label);
  }
</style>
