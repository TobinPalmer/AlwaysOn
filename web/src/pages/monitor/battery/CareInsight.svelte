<!--
  "Battery care" insight under Health: the assistant reads cycles, wear rate, time at 100 % and
  temperature and answers in two or three sentences, with one-tap proposals (e.g. "Use 60%").
  Runs once when the data is ready and caches the answer for the session (30 min), so revisiting
  the page doesn't re-ask. Proposals come from ask()'s onActions; if the model mentions a lower
  limit but sends none, a local "Use 60%" chip runs perf.set_charge_limit directly.
-->
<script module lang="ts">
  import type { ProposedAction } from '$lib/core/ai';
  let cache: { text: string; actions: ProposedAction[]; at: number } | null = null;
  const TTL = 30 * 60e3;
</script>

<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import { ask } from '$lib/core/ai';
  import { ApiError } from '$lib/core/api';
  import { md } from '$lib/core/md';
  import { Typewriter } from '$lib/core/typewriter.svelte.js';
  import { toast } from '$lib/core/toast.svelte.js';

  interface Props {
    /** facts for the model; null until the page has enough to say something */
    data: Record<string, unknown> | null;
    /** current charge limit (hides the local 60 % chip when already ≤ 60) */
    limit: number | null;
    /** called after a proposal ran (e.g. to refresh perf) */
    onapplied?: (a: ProposedAction) => void;
  }
  let { data, limit, onapplied }: Props = $props();

  const PROMPT =
    'In 2–3 short sentences, interpret this battery for its owner: the wear rate, when it will reach 80% health at this rate, and how much a 60% limit while docked would extend that. Mention time at 100% and temperature only if they matter. Use the numbers given; no headings or lists. Propose perf.set_charge_limit {limit:60} if a lower limit would help.';

  const tw = new Typewriter();
  let text = $state(cache?.text ?? '');
  let actions = $state<ProposedAction[]>(cache?.actions ?? []);
  let at = $state<number | null>(cache?.at ?? null);
  let running = $state(false);
  let error = $state<string | null>(null);
  let status = $state<Record<string, 'run' | 'ok' | 'err'>>({});
  let ctl: AbortController | null = null;

  const shown = $derived(running || tw.shown ? tw.shown : text);
  const typing = $derived(running || (!!tw.shown && !tw.done));

  const localChip = $derived.by((): ProposedAction[] => {
    if (actions.length || typing || !shown || limit == null || limit <= 60 || !/60\s?%/.test(shown)) return [];
    return [{ id: 'local-60', action: 'perf.set_charge_limit', title: 'Use 60%', args: { limit: 60 }, reason: 'Lower the charge limit to 60% while docked.' }];
  });
  const chips = $derived(actions.length ? actions : localChip);

  async function run(force = false) {
    if (!data) return;
    if (!force && cache && Date.now() - cache.at < TTL) return;
    ctl?.abort();
    const c = new AbortController();
    ctl = c;
    running = true;
    error = null;
    actions = [];
    status = {};
    tw.reset();
    let got: ProposedAction[] = [];
    try {
      for await (const piece of ask(PROMPT, { topic: 'battery.care', title: 'Battery care', data }, c.signal, { onActions: (a) => (got = a) })) {
        if (c.signal.aborted) return;
        tw.push(piece);
      }
      if (c.signal.aborted) return;
      actions = got;
      text = tw.target;
      at = Date.now();
      cache = { text, actions: got, at };
    } catch (e) {
      if (c.signal.aborted) return;
      if (e instanceof ApiError && e.unsupported) error = "AI isn't set up on this PC yet.";
      else if (e instanceof ApiError && e.offline) error = "Couldn't reach your PC.";
      else error = (e as Error)?.message || 'The assistant ran into a problem.';
    } finally {
      if (ctl === c) {
        running = false;
        tw.end();
        ctl = null;
      }
    }
  }

  let started = false;
  $effect(() => {
    if (data && !started) {
      started = true;
      untrack(() => run());
    }
  });
  onDestroy(() => ctl?.abort());

  const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
</script>

<section class="care" aria-label="Battery care advice">
  <header>
    <span class="badge"><Icon name="sparkle" size={13} stroke={2.2} /></span>
    <span class="t">Battery care</span>
    {#if at && !running}<span class="when">{timeFmt.format(at)}</span>{/if}
    <span class="sp"></span>
    <Button variant="plain" size="sm" icon="refresh" label="Ask again" loading={running} disabled={!data || running} onclick={() => run(true)} />
  </header>
  {#if error}
    <p class="err" role="alert"><Icon name="warning" size={15} stroke={2} />{error}</p>
  {:else if !shown}
    <div class="shimmer" aria-label="Thinking" aria-busy="true"><span style="width:94%"></span><span style="width:86%"></span><span style="width:52%"></span></div>
  {:else}
    <div class="answer" class:typing aria-live="polite">{@html md(shown)}</div>
    {#if !typing}
      <ProposalChips
        actions={chips}
        bind:status
        onran={(a) => {
          toast.success(a.title === 'Use 60%' ? 'Charging will stop at 60%' : a.title);
          onapplied?.(a);
        }}
      />
    {/if}
  {/if}
</section>

<style>
  .care {
    margin-top: var(--sp-4);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
  }
  header {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 32px;
    margin-bottom: 6px;
  }
  .badge {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 7px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .t {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .when {
    font-size: var(--fs-caption1);
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
  }
  .sp {
    flex: 1;
  }
  .answer {
    font-size: var(--fs-subhead);
    line-height: 1.5;
    color: var(--label);
    text-wrap: pretty;
  }
  .answer :global(p) {
    margin: 0;
  }
  .answer :global(p + p) {
    margin-top: 0.6em;
  }
  .answer :global(strong) {
    font-weight: var(--w-semibold);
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
  .err {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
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
    from {
      background-position: 100% 0;
    }
    to {
      background-position: -200% 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .shimmer span,
    .answer.typing > :global(:last-child)::after {
      animation: none;
    }
  }
</style>
