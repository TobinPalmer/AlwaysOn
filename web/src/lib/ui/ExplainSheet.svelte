<!--
  AI explanation sheet (mounted once in App; opened by <AIButton> via overlays.openExplain()).
  Streams POST /ai/ask with a typewriter, shimmer lines until the first token, follow-up questions.
  Actions the AI proposes show under the answer as confirmable chips (hold for dangerous ones).
-->
<script lang="ts">
  import { overlays } from '$lib/core/overlays.svelte.js';
  import { ask, defaultFollowups, type AskContext, type ProposedAction } from '$lib/core/ai';
  import { md } from '$lib/core/md';
  import { Typewriter } from '$lib/core/typewriter.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import Sheet from './Sheet.svelte';
  import Icon from './Icon.svelte';
  import ProposalChips from './ProposalChips.svelte';

  interface Turn {
    q: string;
    tw: Typewriter;
    error?: string;
    actions: ProposedAction[];
  }

  let turns = $state<Turn[]>([]);
  let input = $state('');
  let ctrl: AbortController | null = null;
  let ctx: AskContext | null = null;
  let scroller = $state<HTMLDivElement>();

  // start a fresh conversation whenever the sheet opens with a new context
  let lastOpen = false;
  $effect(() => {
    const o = overlays.explain.open;
    if (o && !lastOpen) {
      ctx = overlays.explain.context;
      turns = [];
      void run(overlays.explain.question);
    }
    if (!o && lastOpen) ctrl?.abort();
    lastOpen = o;
  });

  async function run(q: string) {
    ctrl?.abort();
    ctrl = new AbortController();
    const turn: Turn = $state({ q, tw: new Typewriter(), actions: [] });
    turns = [...turns, turn];
    try {
      const opts = { onActions: (a: ProposedAction[]) => (turn.actions = a) };
      for await (const piece of ask(q, ctx ?? undefined, ctrl.signal, opts)) turn.tw.push(piece);
    } catch (e) {
      if ((e as Error).name !== 'AbortError' && !ctrl.signal.aborted) turn.error = (e as Error).message || 'The assistant is unavailable right now.';
    } finally {
      turn.tw.end();
    }
  }

  function send(e: SubmitEvent) {
    e.preventDefault();
    const q = input.trim();
    if (!q) return;
    haptic('tick');
    input = '';
    void run(q);
    requestAnimationFrame(() => {
      const sc = scroller?.parentElement;
      sc?.scrollTo({ top: sc.scrollHeight, behavior: 'smooth' });
    });
  }

  const title = $derived(overlays.explain.context?.title ?? 'Assistant');

  // Suggested follow-ups: caller-supplied (context.followups) or generic for the topic; ones already
  // asked drop out. Shown once the latest answer has finished.
  const asked = $derived(new Set(turns.map((t) => t.q)));
  const followups = $derived.by(() => {
    const c = overlays.explain.context;
    const list = c?.followups?.length ? c.followups : defaultFollowups(c?.topic ?? c?.title);
    return list.filter((q) => !asked.has(q)).slice(0, 3);
  });
  const last = $derived(turns.at(-1));
  const idle = $derived(!!last && (last.tw.done || !!last.error));

  function follow(q: string) {
    haptic('tick');
    void run(q);
    requestAnimationFrame(() => {
      const sc = scroller?.parentElement;
      sc?.scrollTo({ top: sc.scrollHeight, behavior: 'smooth' });
    });
  }
</script>

<Sheet bind:open={overlays.explain.open} detents={['medium', 'large']} title="" class="explain">
  {#snippet header()}
    <div class="eh">
      <span class="spark"><Icon name="sparkle" size={18} stroke={2} /></span>
      <div class="eht">
        <span class="t">Explain</span>
        <span class="s">{title}</span>
      </div>
    </div>
  {/snippet}
  <div class="convo" bind:this={scroller}>
    {#each turns as t, i (i)}
      {#if i > 0}<p class="q">{t.q}</p>{/if}
      {#if t.error}
        <p class="err"><Icon name="warning" size={16} stroke={2} /> {t.error}</p>
      {:else if !t.tw.shown}
        <div class="shimmer" aria-label="Thinking">
          <span style="width:92%"></span><span style="width:78%"></span><span style="width:85%"></span><span style="width:46%"></span>
        </div>
      {:else}
        <div class="answer" class:typing={!t.tw.done}>{@html md(t.tw.shown)}</div>
        {#if t.tw.done && t.actions.length}<ProposalChips actions={t.actions} />{/if}
      {/if}
    {/each}
    {#if idle && followups.length}
      <div class="sugg" role="group" aria-label="Suggested follow-ups">
        {#each followups as q (q)}
          <button class="sq" onclick={() => follow(q)}><Icon name="sparkle" size={13} stroke={2} /><span>{q}</span></button>
        {/each}
      </div>
    {/if}
  </div>
  {#snippet footer()}
    <form class="follow" onsubmit={send}>
      <input bind:value={input} placeholder="Ask a follow-up" enterkeyhint="send" autocomplete="off" />
      <button type="submit" class="send" disabled={!input.trim()} aria-label="Send"><Icon name="arrow-up" size={18} stroke={2.5} /></button>
    </form>
  {/snippet}
</Sheet>

<style>
  .eh {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 52px;
    padding: 4px 20px 12px;
  }
  .spark {
    width: 34px;
    height: 34px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .eht {
    display: flex;
    flex-direction: column;
  }
  .t {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
  }
  .s {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .convo {
    padding: 4px 0 12px;
    min-height: 160px;
  }
  .q {
    margin: 18px 0 10px auto;
    width: fit-content;
    max-width: 85%;
    padding: 8px 14px;
    border-radius: 18px 18px 6px 18px;
    background: var(--accent);
    color: var(--on-accent);
    font-size: var(--fs-subhead);
  }
  .answer {
    font-size: var(--fs-body);
    line-height: 1.5;
    color: var(--label);
    text-wrap: pretty;
  }
  .answer :global(p + p),
  .answer :global(ul),
  .answer :global(ol) {
    margin-top: 0.7em;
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
    font-size: 0.9em;
    padding: 1px 5px;
    border-radius: 5px;
    background: var(--fill);
  }
  .answer :global(h4) {
    font-size: var(--fs-headline);
    margin-top: 0.8em;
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
  .shimmer {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding-top: 6px;
  }
  .shimmer span {
    height: 13px;
    border-radius: 6px;
    background: linear-gradient(90deg, var(--skeleton) 0%, var(--accent-softer) 40%, var(--skeleton) 80%);
    background-size: 300% 100%;
    animation: think 1.6s linear infinite;
  }
  @keyframes think {
    from { background-position: 100% 0; }
    to { background-position: -200% 0; }
  }
  .sugg {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
    margin-top: 18px;
    animation: ao-rise-in 320ms var(--ease-out) both;
  }
  .sq {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 36px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    background: var(--fill);
    color: var(--label);
    font-size: var(--fs-subhead);
    text-align: left;
    transition: transform var(--dur-spring-press) var(--spring-press);
  }
  .sq::after {
    content: '';
    position: absolute;
    inset: -4px 0;
  }
  .sq :global(svg) {
    color: var(--accent);
    flex-shrink: 0;
  }
  .sq:active {
    transform: scale(0.96);
  }
  .err {
    display: flex;
    gap: 8px;
    align-items: center;
    color: var(--warn);
    font-size: var(--fs-subhead);
  }
  .follow {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px;
    border-radius: var(--r-pill);
    background: var(--fill);
  }
  .follow input {
    flex: 1;
    height: 36px;
    padding: 0 12px;
    border: 0;
    background: none;
    outline: none;
    color: var(--label);
    font-size: 16px;
  }
  .follow input::placeholder {
    color: var(--label-3);
  }
  .send {
    width: 34px;
    height: 34px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--accent);
    color: var(--on-accent);
    transition: opacity var(--dur-fast) var(--ease-out), transform var(--dur-spring-press) var(--spring-press);
  }
  .send:disabled {
    opacity: 0.3;
  }
  .send:active {
    transform: scale(0.9);
  }
</style>
