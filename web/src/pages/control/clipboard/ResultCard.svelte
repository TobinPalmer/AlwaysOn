<!--
  The result of a clipboard action (AI text, OCR, a local transform), streamed in, with the
  translate language chips, follow-up actions (e.g. Translate the extracted text) and the send
  row: Paste Result on PC is the primary, one tap away; Copy to PC / Copy to iPhone are secondary.
-->
<script lang="ts">
  import { tick } from 'svelte';
  import Card from '$lib/ui/Card.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import { md } from '$lib/core/md';
  import type { Typewriter } from '$lib/core/typewriter.svelte.js';
  import { quickLangs } from '../clip';
  import type { GlyphName, SmartAction } from './detect';
  import type { IconName } from '$lib/ui/icons';
  import Glyph from './Glyph.svelte';

  interface Props {
    act: SmartAction;
    tw: Typewriter;
    err: string | null;
    /** how to render: markdown (explanations), plain (translations, OCR) or monospaced (code) */
    format: 'md' | 'plain' | 'mono';
    /** "From the image", "From Extract Text" … */
    origin?: string;
    lang: string;
    sending: 'send' | 'paste' | null;
    canPaste: boolean;
    chain: SmartAction[];
    onlang: (l: string) => void;
    /** open the full language sheet */
    onmorelangs: () => void;
    onretry: () => void;
    onclose: () => void;
    oncopy: (text: string) => void;
    onsend: (text: string, paste: boolean) => void;
    onchain: (a: SmartAction) => void;
  }
  let { act, tw, err, format, origin, lang, sending, canPaste, chain, onlang, onmorelangs, onretry, onclose, oncopy, onsend, onchain }: Props = $props();

  // the current target, recent picks, this phone's languages, then common ones (re-read on change)
  const langs = $derived(quickLangs(lang, 6));

  const busy = $derived(!err && !tw.done);
  /** what gets copied / sent: markdown markers stripped */
  const out = $derived(format === 'md' ? tw.target.trim().replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1') : tw.target.replace(/^\n+|\s+$/g, ''));
  const empty = $derived(tw.done && !err && !out);

  let chips = $state<HTMLDivElement>();
  $effect(() => {
    if (act.id !== 'translate' || !chips) return;
    void lang;
    tick().then(() => chips?.querySelector<HTMLElement>('.on')?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'instant' as ScrollBehavior }));
  });

  const verb: Partial<Record<string, string>> = { translate: 'Translating', ocr: 'Reading the image', describe: 'Looking', summarize: 'Summarizing', cleanup: 'Cleaning up', 'explain-code': 'Reading the code', 'find-bugs': 'Reviewing', 'format-code': 'Formatting', 'explain-json': 'Reading' };
  const TITLE: Partial<Record<string, string>> = { 'pretty-json': 'Formatted JSON', 'minify-json': 'Minified JSON', 'clean-link': 'Clean Link' };
  /** the card header takes shared icons only: stand-ins for the clipboard's own glyphs */
  const cardIcon = (g: GlyphName): IconName => (g === 'braces' ? 'text' : g === 'mail' ? 'send' : g);
</script>

<Card title={act.id === 'translate' ? `Translate · ${lang}` : (TITLE[act.id] ?? act.label)} icon={act.mode === 'ai' || act.mode === 'vision' ? 'sparkle' : cardIcon(act.icon)} tint={act.mode === 'local' ? 'accent' : 'cool'} meta={busy ? `${verb[act.id] ?? 'Working'}…` : origin}>
  {#snippet accessory()}
    <Button variant="plain" size="sm" icon="close" round label="Discard result" onclick={onclose} />
  {/snippet}

  {#if act.id === 'translate'}
    <div class="langs" role="listbox" aria-label="Translate into" bind:this={chips}>
      {#each langs as l (l)}
        <Pressable class="lang {l === lang ? 'on' : ''}" role="option" selected={l === lang} haptic="select" onclick={() => l !== lang && onlang(l)}>{l}</Pressable>
      {/each}
      <Pressable class="lang other" label="More languages" haptic="light" onclick={onmorelangs}>More…</Pressable>
    </div>
  {/if}

  {#if err}
    <EmptyState compact tone="bad" icon="warning" title="Couldn’t finish" body={err} action={{ label: 'Try Again', onclick: onretry }} />
  {:else if !tw.shown}
    <div class="sk"><Skeleton lines={3} /></div>
  {:else if format === 'mono'}
    <pre class="out mono selectable" class:typing={busy}>{tw.shown}</pre>
  {:else if format === 'plain'}
    <div class="out plain selectable" class:typing={busy}>{tw.shown.replace(/^\n+/, '')}</div>
  {:else}
    <div class="out md selectable" class:typing={busy}>{@html md(tw.shown)}</div>
  {/if}

  {#if empty}
    <p class="fine">The assistant returned nothing — try again.</p>
  {:else if tw.done && !err}
    {#if chain.length}
      <div class="chain" role="group" aria-label="Use this text">
        {#each chain as c (c.id)}
          <Pressable class="next" haptic="light" label="{c.label} this text" onclick={() => onchain(c)}>
            <Glyph name={c.icon} size={14} />{c.id === 'translate' ? `Translate to ${lang}` : c.label}
          </Pressable>
        {/each}
      </div>
    {/if}
    <!-- the round trip ends on the PC: Paste Result on PC puts the text on the PC clipboard and
         presses Ctrl+V there (the same send + paste path as the Send card's Send & Paste) -->
    <div class="send" role="group" aria-label="Use the result">
      {#if canPaste}
        <Button variant="filled" icon="keyboard" full size="lg" class={sending === 'send' ? 'dim' : ''} loading={sending === 'paste'} disabled={!!sending} onclick={() => onsend(out, true)}>Paste Result on PC</Button>
      {:else}
        <Button variant="filled" icon="laptop" full size="lg" class={sending === 'paste' ? 'dim' : ''} loading={sending === 'send'} disabled={!!sending} onclick={() => onsend(out, false)}>Copy Result to PC</Button>
      {/if}
      <div class="two">
        {#if canPaste}
          <Button variant="gray" icon="laptop" full class={sending === 'paste' ? 'dim' : ''} loading={sending === 'send'} disabled={!!sending} onclick={() => onsend(out, false)}>Copy to PC</Button>
        {/if}
        <Button variant="gray" icon="copy" full onclick={() => oncopy(out)}>Copy to iPhone</Button>
      </div>
    </div>
    {#if act.mode !== 'local'}<p class="fine">AI can make mistakes — check it before you paste.</p>{/if}
  {/if}
</Card>

<style>
  .sk {
    padding: var(--sp-2) 0 var(--sp-1);
  }
  .langs {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    scrollbar-width: none;
    margin: 0 calc(-1 * var(--card-pad)) var(--sp-3);
    padding: 2px var(--card-pad);
    scroll-padding: 0 var(--card-pad);
  }
  .langs::-webkit-scrollbar {
    display: none;
  }
  .langs :global(.lang) {
    flex: none;
    display: inline-flex !important;
    align-items: center;
    min-height: 44px;
    padding: 0 16px;
    border-radius: var(--r-pill);
    background: var(--fill-3);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    transition:
      background var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out);
  }
  .langs :global(.lang.on) {
    background: var(--cool);
    color: var(--on-accent);
  }
  .langs :global(.lang.other) {
    background: none;
    box-shadow: inset 0 0 0 1px var(--separator);
    color: var(--accent);
  }

  .out {
    margin: 0;
    font-size: var(--fs-callout);
    line-height: 1.45;
    color: var(--label);
    overflow-wrap: anywhere;
  }
  .plain {
    white-space: pre-wrap;
  }
  .mono {
    font-family: var(--font-mono);
    font-size: var(--fs-footnote);
    line-height: 1.5;
    padding: 10px 12px;
    border-radius: var(--r-inner);
    background: var(--fill-3);
    white-space: pre;
    overflow-x: auto;
    max-height: 360px;
    scrollbar-width: none;
  }
  .md :global(p) {
    margin: 0 0 0.6em;
  }
  .md :global(p:last-child) {
    margin-bottom: 0;
  }
  .md :global(ul),
  .md :global(ol) {
    margin: 0 0 0.6em;
    padding-left: 1.2em;
  }
  .md :global(li + li) {
    margin-top: 0.3em;
  }
  .md :global(code) {
    font-family: var(--font-mono);
    font-size: 0.88em;
    padding: 1px 4px;
    border-radius: 5px;
    background: var(--fill-3);
  }
  .out.typing::after {
    content: '';
    display: inline-block;
    width: 0.5em;
    height: 0.5em;
    margin-left: 4px;
    border-radius: 50%;
    background: var(--cool);
    vertical-align: middle;
    animation: ao-pulse 1s infinite;
  }
  .md.typing::after {
    display: none;
  }

  .chain {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .chain :global(.next) {
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: color-mix(in oklch, var(--cool) 13%, transparent);
    color: var(--cool);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .send {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .two {
    display: flex;
    gap: var(--sp-2);
  }
  /* same disabled look for every variant while one send is in flight: the busy button keeps its
     colour + spinner, the others fade (the shared Button would grey a disabled filled one) */
  .send :global(.btn.disabled) {
    opacity: 1;
  }
  .send :global(.btn.filled.off.disabled) {
    background: var(--accent);
    color: var(--on-accent);
  }
  .send :global(.btn.dim) {
    opacity: 0.4;
  }
  .two > :global(*) {
    flex: 1;
    min-width: 0;
  }
  .fine {
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-caption1);
    color: var(--label-3);
    text-align: center;
  }
  :global([data-motion='reduce']) .out.typing::after {
    animation: none;
  }
</style>
