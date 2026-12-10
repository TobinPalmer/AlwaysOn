<!--
  How to wire AlwaysOn's clipboard URL scheme into an iOS Shortcut that appears in the Share Sheet
  (and Siri), plus the deep links the page understands.
    <ShortcutSheet bind:open />
-->
<script lang="ts">
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';

  let { open = $bindable(false) }: { open?: boolean } = $props();

  const base = `${location.origin}${location.pathname.replace(/index\.html$/, '')}`;
  const tpl = (q: string) => `${base}#/clipboard?${q}`;
  const TEXT = tpl('send=1&text=');
  const PASTE = tpl('paste=1&text=');

  const STEPS = [
    ['Open Shortcuts and tap ＋', 'Name the shortcut “Send to PC”.'],
    ['Turn on “Show in Share Sheet”', 'In the shortcut’s ⓘ details. Receive Text, URLs, Images and Files.'],
    ['Add “URL Encode”', 'Encode the Shortcut Input.'],
    ['Add “Open URLs”', 'Paste the link below, then insert the URL Encoded Text at the end.'],
  ];

  const PARAMS: [string, string][] = [
    ['text=…', 'Fills the Send to PC box (nothing is sent yet)'],
    ['send=1', 'Copies it to the PC clipboard right away'],
    ['paste=1', 'Copies it and presses Ctrl+V on the PC'],
    ['image=data:…', 'Puts a picture on the PC clipboard (Base64 Encode the image; keep it under ~2 MB)'],
    ['file=data:…&name=…', 'Saves any file to the PC’s Downloads folder, with progress (Base64 Encode the file)'],
  ];

  /** ready-made deep links: open one in Safari, a Shortcut, or a Home Screen bookmark */
  const LINKS: { label: string; q: string }[] = [
    { label: 'Fill the box, review, then send', q: 'text=hello%20world' },
    { label: 'Copy straight to the PC', q: 'send=1&text=hello%20world' },
    { label: 'Copy and paste on the PC', q: 'paste=1&text=hello%20world' },
    { label: 'Send a picture', q: 'send=1&image=data:image/png;base64,…' },
    { label: 'Save a file to Downloads', q: 'file=data:application/pdf;base64,…&name=Report.pdf' },
  ];

  async function copy(s: string) {
    try {
      await navigator.clipboard.writeText(s);
      haptic('success');
      toast.success('Link copied', { icon: 'copy' });
    } catch {
      toast.error('This browser blocked clipboard access');
    }
  }
</script>

<Sheet bind:open title="Share Sheet Shortcut" detents={['large']}>
  {#snippet leading()}
    <span class="hic"><Icon name="shortcut" size={18} /></span>
  {/snippet}
  <div class="body">
    <p class="lede">Share text, links or photos from any app straight to your PC’s clipboard — one tap from the iOS Share Sheet.</p>

    <ol class="steps surface">
      {#each STEPS as [t, s], i (t)}
        <li>
          <span class="n metric">{i + 1}</span>
          <span class="st"><strong>{t}</strong><span>{s}</span></span>
        </li>
      {/each}
    </ol>

    <h3 class="t-eyebrow eh">Link for “Open URLs”</h3>
    <div class="url surface">
      <code>{TEXT}<em>TEXT</em></code>
      <div class="ub">
        <Button variant="tinted" size="sm" icon="copy" onclick={() => copy(TEXT)}>Copy Send Link</Button>
        <Button variant="gray" size="sm" icon="keyboard" onclick={() => copy(PASTE)}>Copy Paste Link</Button>
      </div>
    </div>

    <h3 class="t-eyebrow eh">Parameters</h3>
    <dl class="params surface">
      {#each PARAMS as [k, v] (k)}
        <div><dt><code>{k}</code></dt><dd>{v}</dd></div>
      {/each}
    </dl>

    <h3 class="t-eyebrow eh">Deep links</h3>
    <ul class="links surface">
      {#each LINKS as l (l.q)}
        <li>
          <span class="lt">
            <span>{l.label}</span>
            <code>#/clipboard?{l.q}</code>
          </span>
          {#if !l.q.includes('…')}
            <Button variant="plain" size="sm" icon="copy" round label="Copy link: {l.label}" onclick={() => copy(tpl(l.q))} />
          {/if}
        </li>
      {/each}
    </ul>

    <div class="siri surface">
      <span class="sic"><Icon name="mic" size={16} /></span>
      <span class="st">
        <strong>Works with Siri</strong>
        <span>Say “Send to PC” — a shortcut’s name is its Siri phrase. Add “Get Clipboard” before “URL Encode” to send whatever this iPhone has copied, hands-free.</span>
      </span>
    </div>
    <p class="fine">AlwaysOn opens to confirm what it sent and offers Undo (or Open, for files). Links only work on a phone that’s paired with this PC.</p>
  </div>
</Sheet>

<style>
  .hic {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--accent);
    color: var(--on-accent);
  }
  .body {
    display: flex;
    flex-direction: column;
    padding-bottom: var(--sp-6);
  }
  .lede {
    margin: 0 var(--sp-1) var(--sp-4);
    font-size: var(--fs-subhead);
    line-height: 1.4;
    color: var(--label-2);
  }
  .surface {
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .steps {
    list-style: none;
    margin: 0;
    padding: var(--sp-1) 0;
  }
  .steps li {
    display: flex;
    gap: var(--sp-3);
    align-items: flex-start;
    padding: 10px var(--card-pad);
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
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-footnote);
    font-weight: var(--w-bold);
  }
  .st {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.35;
  }
  .st strong {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .eh {
    margin: var(--sp-5) var(--sp-4) var(--sp-2);
  }
  .url {
    padding: var(--card-pad);
  }
  code {
    font-family: var(--font-mono);
    font-size: var(--fs-footnote);
    color: var(--label);
    overflow-wrap: anywhere;
  }
  code em {
    font-style: normal;
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
  .ub {
    display: flex;
    gap: var(--sp-2);
    flex-wrap: wrap;
    margin-top: var(--sp-3);
  }
  .params {
    margin: 0;
    padding: var(--sp-1) 0;
  }
  .params div {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 10px var(--card-pad);
  }
  .params div + div {
    border-top: 0.5px solid var(--separator);
  }
  dt code {
    color: var(--accent);
    font-weight: var(--w-semibold);
  }
  dd {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .links {
    list-style: none;
    margin: 0;
    padding: var(--sp-1) 0;
  }
  .links li {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 52px;
    padding: 6px 8px 6px var(--card-pad);
  }
  .links li + li {
    border-top: 0.5px solid var(--separator);
  }
  .lt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: var(--fs-subhead);
    color: var(--label);
  }
  .lt code {
    color: var(--label-2);
  }
  .siri {
    display: flex;
    gap: var(--sp-3);
    align-items: flex-start;
    margin-top: var(--sp-4);
    padding: 12px var(--card-pad);
  }
  .sic {
    flex: none;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 8px;
    background: linear-gradient(135deg, oklch(0.62 0.2 300), oklch(0.65 0.18 250));
    color: #fff;
  }
  .fine {
    margin: var(--sp-3) var(--sp-4) 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    line-height: 1.4;
  }
</style>
