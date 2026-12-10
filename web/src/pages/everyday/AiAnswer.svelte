<!-- Inline streamed AI answer card (used by Weather / Calendar / Files / Updates for one-tap prompts).
     Re-runs whenever `nonce` changes; shimmer until the first token, typewriter while streaming.
     Proposals the model returns (SSE `actions`) render as confirmable <ProposalChips> under the text;
     pass `onactions` to take them over instead (e.g. to render a custom confirm card). -->
<script lang="ts">
  import { ask, type AskContext, type ProposedAction } from '$lib/core/ai';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import { untrack, type Snippet } from 'svelte';
  import { md } from '$lib/core/md';
  import { Typewriter } from '$lib/core/typewriter.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { overlays } from '$lib/core/overlays.svelte.js';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';

  interface Props {
    context: AskContext;
    question: string;
    /** change to re-run (e.g. Date.now() on each tap) */
    nonce: number;
    title?: string;
    onclose?: () => void;
    /** take over proposals (default: render them as ProposalChips) */
    onactions?: (a: ProposedAction[]) => void;
    /** called after a proposal chip ran */
    onran?: (a: ProposedAction, result: unknown) => void;
    /** extra content under the answer once streaming is done (e.g. result rows) */
    footer?: Snippet;
    /** the full answer text, once it finished streaming (e.g. to link the apps it names) */
    ontext?: (text: string) => void;
  }
  let { context, question, nonce, title, onclose, onactions, onran, footer, ontext }: Props = $props();
  let proposed = $state<ProposedAction[]>([]);

  let tw = $state(new Typewriter());
  let error = $state<string | null>(null);
  let ctrl: AbortController | null = null;

  async function run(q: string, c: AskContext) {
    ctrl?.abort();
    const my = new AbortController();
    ctrl = my;
    const t = new Typewriter();
    tw = t;
    error = null;
    proposed = [];
    const take = (a: ProposedAction[]) => {
      if (my.signal.aborted) return;
      if (onactions) onactions(a);
      else proposed = a;
    };
    try {
      let full = '';
      for await (const piece of ask(q, c, my.signal, { onActions: take })) {
        t.push(piece);
        full += piece;
      }
      if (!my.signal.aborted) {
        haptic('light');
        ontext?.(full);
      }
    } catch (e) {
      if (!my.signal.aborted) error = (e as Error).message || 'The assistant is unavailable right now.';
    } finally {
      t.end();
    }
  }

  // Re-run only when the question or nonce changes. The context is frozen at ask time: live topic
  // data (clocks, throughput, perf) must not abort and restart a streaming answer.
  $effect(() => {
    void nonce;
    const q = question;
    const c = untrack(() => $state.snapshot(context) as AskContext);
    untrack(() => void run(q, c));
    return () => ctrl?.abort();
  });

  /** while streaming, hide a dangling `**` / `*` / `` ` `` so half-open markdown doesn't flash raw */
  function balance(s: string, done: boolean) {
    if (done) return s;
    let out = s.replace(/\n[-*•]\s*$/, '\n');
    if ((out.match(/\*\*/g)?.length ?? 0) % 2) out = out.replace(/\*\*(?![\s\S]*\*\*)/, '');
    if ((out.match(/`/g)?.length ?? 0) % 2) out = out.replace(/`(?![\s\S]*`)/, '');
    return out.replace(/\*+$/, '');
  }
</script>

<Card class="ai-answer" padding="normal">
  <div class="head">
    <span class="spark"><Icon name="sparkle" size={15} stroke={2.1} /></span>
    <span class="q">{title ?? question}</span>
    <Pressable class="x" label="Ask a follow-up" onclick={() => overlays.openExplain(context, question)}>
      <Icon name="ellipsis" size={18} />
    </Pressable>
    {#if onclose}
      <Pressable class="x" label="Dismiss" onclick={() => (ctrl?.abort(), onclose?.())}>
        <Icon name="close" size={16} stroke={2.2} />
      </Pressable>
    {/if}
  </div>
  {#if error}
    <p class="err"><Icon name="warning" size={16} stroke={2} /> {error}</p>
  {:else if !tw.shown}
    <div class="shimmer" aria-label="Thinking">
      <span style="width:94%"></span><span style="width:80%"></span><span style="width:58%"></span>
    </div>
  {:else}
    <div class="answer selectable" class:typing={!tw.done} aria-busy={!tw.done}>{@html md(balance(tw.shown, tw.done))}</div>
    <!-- announce once, when the answer is complete (a live region on the stream spams screen readers) -->
    <span class="sr-only" role="status">{tw.done ? 'Answer ready' : ''}</span>
    {#if tw.done}
      {#if proposed.length}<ProposalChips actions={proposed} {onran} class="ai-props" />{/if}
      {@render footer?.()}
    {/if}
  {/if}
</Card>

<style>
  .head {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: -6px -10px 6px 0;
  }
  .spark {
    width: 26px;
    height: 26px;
    flex-shrink: 0;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--accent);
    background: var(--accent-soft);
  }
  .q {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .head :global(.x) {
    width: 40px;
    height: 40px;
    display: grid !important;
    place-items: center;
    border-radius: 50%;
    color: var(--label-3);
  }
  .answer {
    font-size: var(--fs-callout);
    line-height: 1.5;
    color: var(--label);
    text-wrap: pretty;
  }
  .answer :global(p + p),
  .answer :global(ul),
  .answer :global(ol) {
    margin-top: 0.65em;
  }
  .answer :global(ul),
  .answer :global(ol) {
    padding-left: 1.2em;
  }
  .answer :global(li + li) {
    margin-top: 0.3em;
  }
  .answer :global(strong) {
    font-weight: var(--w-semibold);
  }
  .answer :global(code) {
    font-family: var(--font-mono);
    font-size: 0.88em;
    padding: 1px 5px;
    border-radius: 5px;
    background: var(--fill);
  }
  .answer.typing > :global(:last-child)::after {
    content: '';
    display: inline-block;
    width: 0.5em;
    height: 0.5em;
    margin-left: 4px;
    border-radius: 50%;
    background: var(--accent);
    vertical-align: middle;
    animation: ao-pulse 1s infinite;
  }
  :global(.ai-answer .ai-props) {
    margin-top: var(--sp-3);
  }
  .err {
    display: flex;
    gap: 6px;
    align-items: center;
    color: var(--bad);
    font-size: var(--fs-subhead);
  }
  .shimmer {
    display: flex;
    flex-direction: column;
    gap: 9px;
    padding: 4px 0 2px;
  }
  .shimmer span {
    height: 12px;
    border-radius: 6px;
    background: linear-gradient(90deg, var(--skeleton) 0%, var(--accent-softer) 40%, var(--skeleton) 80%);
    background-size: 300% 100%;
    animation: think 1.6s linear infinite;
  }
  @keyframes think {
    from { background-position: 100% 0; }
    to { background-position: -200% 0; }
  }
  :global([data-motion='reduce']) .shimmer span {
    animation: none;
  }
</style>
