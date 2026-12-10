<!--
  Dictation clean-up before typing: shows what you said next to a Gemini-tidied version (punctuation,
  capitals, "um"s and stutters removed — POST /ai/ask, topic `input.dictation`), lets you pick which one
  to send, then types it on the PC. Falls back to the raw transcript when Gemini isn't reachable.

  <DictationSheet bind:open raw={transcript} {link} {canAi} />
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import Target from './Target.svelte';
  import { ask } from '$lib/core/ai';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { InputLink } from '../inputLink.svelte.js';

  interface Props {
    open: boolean;
    /** the transcript as recognised */
    raw: string;
    link: InputLink | null;
    canAi?: boolean;
  }
  let { open = $bindable(false), raw, link, canAi = true }: Props = $props();

  type Pick = 'clean' | 'raw';
  let pick = $state<Pick>('clean');
  let cleaned = $state('');
  let busy = $state(false);
  let failed = $state('');
  let ctl: AbortController | null = null;

  const PROMPT = (t: string) =>
    'Clean up this voice dictation so it can be typed as-is. Add punctuation and capital letters, remove filler words ' +
    '(um, uh, like, you know, I mean) and accidental repeats, and keep the wording and meaning otherwise. ' +
    `Reply with only the cleaned text — no quotes, no commentary.\n\n${t}`;

  async function clean(t: string) {
    ctl?.abort();
    const c = (ctl = new AbortController());
    cleaned = '';
    failed = '';
    busy = true;
    pick = 'clean';
    try {
      let out = '';
      for await (const chunk of ask(PROMPT(t), { topic: 'input.dictation', data: { text: t } }, c.signal)) {
        out += chunk;
        cleaned = out.trimStart();
      }
      if (c.signal.aborted) return;
      cleaned = out.trim().replace(/^["“]|["”]$/g, '');
      if (!cleaned) throw new Error('empty');
      haptic('light');
    } catch (e) {
      if (c.signal.aborted) return;
      failed = (e as Error).message === 'empty' ? 'Gemini returned nothing.' : 'Couldn’t reach Gemini.';
      pick = 'raw';
    } finally {
      if (!c.signal.aborted) busy = false;
    }
  }

  $effect(() => {
    if (open && raw) untrack(() => (canAi ? clean(raw) : ((pick = 'raw'), (failed = ''), (busy = false))));
    if (!open) untrack(() => ctl?.abort());
  });

  const chosen = $derived(pick === 'clean' ? cleaned : raw);
  const same = $derived(!busy && !!cleaned && cleaned === raw.trim());

  function send() {
    if (!link || !chosen) return;
    link.send({ type: 'text', text: chosen + ' ' });
    haptic('success');
    toast.show(`Typed “${chosen.length > 40 ? chosen.slice(0, 39) + '…' : chosen}”`, { icon: 'keyboard', duration: 1600 });
    open = false;
  }
  function choose(p: Pick) {
    if (p === 'clean' && (!canAi || failed)) return;
    pick = p;
    haptic('select');
  }
</script>

{#snippet option(p: Pick, title: string, text: string)}
  {@const off = p === 'clean' && (!canAi || !!failed)}
  <button type="button" class="opt" class:on={pick === p} class:off role="radio" aria-checked={pick === p} aria-disabled={off} onclick={() => choose(p)}>
    <span class="oh">
      <span class="radio" aria-hidden="true">{#if pick === p}<Icon name="check" size={12} />{/if}</span>
      <span class="ot">{title}</span>
      {#if p === 'clean'}
        {#if busy}<Spinner size={14} />{:else if !off}<span class="tag"><Icon name="sparkle" size={12} />Gemini</span>{/if}
      {/if}
    </span>
    <span class="txt" class:raw={p === 'raw'} class:pending={p === 'clean' && busy && !text}>
      {#if p === 'clean' && busy && !text}
        Adding punctuation and removing fillers…
      {:else if off}
        {failed || 'Gemini isn’t set up on this PC.'} The transcript will be typed as you said it.
      {:else}
        {text}
      {/if}
    </span>
  </button>
{/snippet}

<Sheet bind:open title="Type what you said" detents={['auto']}>
  {#snippet leading()}
    <span class="badge" aria-hidden="true"><Icon name="mic" size={16} /></span>
  {/snippet}

  <div class="body" role="radiogroup" aria-label="Text to type">
    {@render option('clean', 'Cleaned up', cleaned)}
    {@render option('raw', 'As you said it', raw)}
    <Target lead="Will type it in" class="where" />
    <p class="foot">
      {#if same}Nothing to fix — both read the same.{:else}Turn clean-up off in Trackpad settings to type straight away.{/if}
    </p>
  </div>

  {#snippet footer()}
    <div class="actions">
      <Button variant="gray" full label="Cancel" onclick={() => (open = false)}>Cancel</Button>
      <Button variant="filled" full icon="keyboard" label="Type on PC" loading={pick === 'clean' && busy} disabled={!link || !chosen || (pick === 'clean' && busy)} onclick={send}>
        {pick === 'clean' && busy ? 'Cleaning up…' : 'Type on PC'}
      </Button>
    </div>
  {/snippet}
</Sheet>

<style>
  .badge {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding-bottom: var(--sp-2);
  }
  .opt {
    appearance: none;
    border: 0;
    font: inherit;
    text-align: left;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding: var(--sp-3) var(--sp-4) var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
    color: var(--label);
    box-shadow: inset 0 0 0 1.5px transparent;
    -webkit-tap-highlight-color: transparent;
    transition:
      box-shadow var(--dur-ui) var(--ease-out),
      transform var(--dur-press) var(--ease-out);
  }
  .opt:active:not(.off) {
    transform: scale(0.985);
  }
  .opt.on {
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  .opt:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .oh {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 24px;
  }
  .radio {
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    box-shadow: inset 0 0 0 1.5px var(--label-4);
    color: var(--on-accent);
    flex: none;
  }
  .opt.on .radio {
    background: var(--accent);
    box-shadow: none;
  }
  .ot {
    flex: 1;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }
  .tag {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    color: var(--accent);
  }
  .txt {
    font-size: var(--fs-body);
    line-height: 1.4;
    color: var(--label);
    overflow-wrap: anywhere;
    text-wrap: pretty;
  }
  .txt.raw {
    color: var(--label-2);
  }
  .txt.pending,
  .opt.off .txt {
    font-size: var(--fs-subhead);
    color: var(--label-3);
  }
  .body :global(.where) {
    margin: var(--sp-2) var(--sp-1) 0;
  }
  .foot {
    margin: 0 var(--sp-1);
    font-size: var(--fs-footnote);
    color: var(--label-3);
    line-height: 1.35;
  }
  .actions {
    display: grid;
    grid-template-columns: 1fr 1.4fr;
    gap: var(--sp-2);
  }
  :global([data-motion='reduce']) .opt {
    transition: none;
  }
</style>
