<!--
  Share sheet for an automation: a QR code of its import link (scan with another phone to open it in
  AlwaysOn), Share Link / Copy Link / Copy JSON, and Import (paste a link or JSON) to replace the draft.
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { copyAutomationJson, importLink, parseAutomationJson, shareAutomation, type ImportedAutomation, type ShareableAutomation } from './editor-share';
  import { qrSvg } from './editor-qr';

  interface Props {
    open?: boolean;
    automation: ShareableAutomation;
    /** start on the Import section (new automations) */
    importOnly?: boolean;
    onimport?: (a: ImportedAutomation) => void;
  }
  let { open = $bindable(false), automation, importOnly = false, onimport }: Props = $props();

  const link = $derived(open && !importOnly ? importLink(automation) : '');
  const qr = $derived.by(() => {
    if (!link) return '';
    try {
      return qrSvg(link, { label: `QR code for “${automation.name}”` });
    } catch {
      return '';
    }
  });

  let text = $state('');
  let err = $state<string | null>(null);

  async function share() {
    const r = await shareAutomation(automation).catch((e) => (toast.error(e), 'cancelled' as const));
    if (r === 'copied') toast.success('Link copied', { icon: 'link' });
    if (r !== 'cancelled') haptic('success');
  }
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(importLink(automation));
      haptic('success');
      toast.success('Link copied', { icon: 'link' });
    } catch (e) {
      toast.error(e);
    }
  }
  async function copyJson() {
    try {
      await copyAutomationJson(automation);
      haptic('success');
      toast.success('JSON copied', { icon: 'copy', detail: 'Paste it into Import on another device.' });
    } catch (e) {
      toast.error(e);
    }
  }
  async function paste() {
    try {
      text = await navigator.clipboard.readText();
      doImport();
    } catch {
      err = 'Couldn’t read the clipboard. Paste into the box instead.';
    }
  }
  function doImport() {
    err = null;
    try {
      const a = parseAutomationJson(text);
      haptic('success');
      onimport?.(a);
      text = '';
      open = false;
      toast.success(`Imported “${a.name}”`, { icon: 'download', detail: 'Check it over, then tap Add.' });
    } catch (e) {
      haptic('warning');
      err = (e as Error).message;
    }
  }
</script>

<Sheet bind:open title={importOnly ? 'Import Automation' : 'Share Automation'}>
  {#if !importOnly}
    <div class="qr-wrap">
      {#if qr}
        <div class="qr">{@html qr}</div>
        <p class="cap">Scan with another phone to open “{automation.name}” in AlwaysOn.</p>
      {:else}
        <p class="cap">This automation is too big for a QR code. Share the link instead.</p>
      {/if}
    </div>
    <ListGroup footer="Protected-action permission isn’t shared. The person importing it has to allow it again.">
      <ListRow icon="share" iconTint="accent" title="Share Link…" onclick={share} chevron={false} />
      <ListRow icon="link" iconTint="accent" title="Copy Link" onclick={copyLink} chevron={false} />
      <ListRow icon="copy" iconTint="accent" title="Copy JSON" onclick={copyJson} chevron={false} />
    </ListGroup>
  {/if}
  {#if onimport}
    <ListGroup header="Import" footer="Paste a share link or exported JSON. It replaces what’s in the editor, turned off until you save.">
      <div class="imp">
        <textarea bind:value={text} rows="3" placeholder="Paste a link or JSON" spellcheck="false" autocomplete="off" aria-label="Automation link or JSON"></textarea>
        {#if err}<p class="err" role="alert"><Icon name="warning" size={14} stroke={2.2} /> {err}</p>{/if}
        <div class="row">
          <Button variant="gray" size="sm" icon="clipboard" onclick={paste}>Paste</Button>
          <Button size="sm" icon="download" disabled={!text.trim()} onclick={doImport}>Import</Button>
        </div>
      </div>
    </ListGroup>
  {/if}
</Sheet>

<style>
  .qr-wrap {
    display: grid;
    justify-items: center;
    gap: var(--sp-3);
    margin: 0 0 var(--sp-6);
  }
  .qr {
    width: min(240px, 70vw);
    aspect-ratio: 1;
    padding: 0;
    border-radius: var(--r-card);
    overflow: hidden;
    background: #fff;
  }
  .qr :global(svg) {
    display: block;
    width: 100%;
    height: 100%;
  }
  .cap {
    margin: 0;
    max-width: 34ch;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .imp {
    display: grid;
    gap: var(--sp-2);
    padding: var(--sp-3) var(--sp-4);
  }
  textarea {
    width: 100%;
    resize: vertical;
    min-height: 72px;
    padding: var(--sp-2) var(--sp-3);
    border: 0;
    border-radius: var(--r-control);
    background: var(--fill-3);
    font: inherit;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: var(--fs-footnote);
    color: var(--label);
    outline: none;
  }
  .err {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--bad);
  }
  .row {
    display: flex;
    justify-content: flex-end;
    gap: var(--sp-2);
  }
</style>
