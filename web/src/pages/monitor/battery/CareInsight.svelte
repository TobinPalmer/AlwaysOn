<!--
  "Battery care" insight under Health: the assistant reads cycles, wear rate, time at 100 % and
  temperature and answers in two or three sentences, then ends with one deterministic action chip
  ("Set limit to 60%" when the PC lives on the charger, "Set limit to 80%" from 100 %) that runs
  the real charge-limit call with a toast and haptics, whatever the model wrote.
  Layout: no reserved height. The thinking skeleton has as many lines as the last answer had, the
  answer area opens with the grid-template-rows 0fr → 1fr trick while the skeleton closes, and a
  hidden copy of the streamed text sizes the box so typing never grows it line by line.
  Runs once when the data is ready and caches the answer for the session (30 min).
-->
<script module lang="ts">
  let cache: { text: string; at: number } | null = null;
  const TTL = 30 * 60e3;
  const LINES_KEY = 'ao.battery.care.lines';
  function savedLines(): number {
    try {
      const n = Number(localStorage.getItem(LINES_KEY));
      return n >= 2 && n <= 8 ? n : 4;
    } catch {
      return 4;
    }
  }
</script>

<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import { ask, type ProposedAction } from '$lib/core/ai';
  import { ApiError } from '$lib/core/api';
  import { md } from '$lib/core/md';
  import { Typewriter } from '$lib/core/typewriter.svelte.js';
  import { toast } from '$lib/core/toast.svelte.js';
  import { mdStream } from '../streammd';

  interface Props {
    /** facts for the model; null until the page has enough to say something */
    data: Record<string, unknown> | null;
    /** the everyday charge limit (picks the action chip) */
    limit: number | null;
    /** sets the charge limit; rejects on failure (no toast or haptic of its own) */
    setlimit: (limit: number) => Promise<unknown>;
    /** called after the action ran */
    onapplied?: (limit: number) => void;
  }
  let { data, limit, setlimit, onapplied }: Props = $props();

  const PROMPT =
    'In 2–3 short sentences, interpret this battery for its owner: the wear rate, when it will reach 80% health at this rate, and how much a 60% limit while docked would extend that. Mention time at 100% and temperature only if they matter. Use the numbers given; no headings or lists.';

  const tw = new Typewriter();
  let text = $state(cache?.text ?? '');
  /** everything streamed so far (sizes the box while the typewriter catches up) */
  let full = $state('');
  let at = $state<number | null>(cache?.at ?? null);
  let running = $state(false);
  let error = $state<string | null>(null);
  let status = $state<Record<string, 'run' | 'ok' | 'err'>>({});
  let ctl: AbortController | null = null;
  let lines = $state(savedLines());

  const shown = $derived(running || tw.shown ? tw.shown : text);
  const typing = $derived(running || (!!tw.shown && !tw.done));
  const sizer = $derived(typing ? full : shown);
  const open = $derived(!!shown || !!error);

  // ------------------------------------------------------------------ the action chip (deterministic)
  const suggestion = $derived.by(() => {
    if (limit == null || !data) return null;
    const docked = typeof data.docked_pct === 'number' ? data.docked_pct : null;
    if (limit > 60 && (docked == null || docked >= 70))
      return { limit: 60, title: 'Set limit to 60%', reason: docked != null ? `It's on the charger ${Math.round(docked)}% of the time, so 60% costs you nothing day to day.` : 'Gentlest for a PC that stays on the desk.' };
    if (limit > 80) return { limit: 80, title: 'Set limit to 80%', reason: 'Keeps the cells out of the high-stress top of the charge.' };
    return null;
  });
  /** the chip that ran stays (with its check) after the limit moves */
  let ran = $state<ProposedAction | null>(null);
  const chips = $derived.by((): ProposedAction[] => {
    if (ran) return [ran];
    const s = suggestion;
    return s ? [{ id: `care-limit-${s.limit}`, action: 'perf.set_charge_limit', title: s.title, args: { limit: s.limit }, reason: s.reason }] : [];
  });
  const runner = (a: ProposedAction) => setlimit(Number(a.args?.limit));

  // ------------------------------------------------------------------ ask
  let answerEl = $state<HTMLDivElement>();
  function rememberLines() {
    const el = answerEl;
    if (!el) return;
    const lh = parseFloat(getComputedStyle(el).lineHeight) || 22;
    const n = Math.max(2, Math.min(8, Math.round(el.offsetHeight / lh)));
    lines = n;
    try {
      localStorage.setItem(LINES_KEY, String(n));
    } catch {
      /* private mode */
    }
  }

  async function run(force = false) {
    if (!data) return;
    if (!force && cache && Date.now() - cache.at < TTL) return;
    ctl?.abort();
    const c = new AbortController();
    ctl = c;
    running = true;
    error = null;
    status = {};
    ran = null;
    full = '';
    tw.reset();
    try {
      for await (const piece of ask(PROMPT, { topic: 'battery.care', title: 'Battery care', data }, c.signal)) {
        if (c.signal.aborted) return;
        tw.push(piece);
        full = tw.target;
      }
      if (c.signal.aborted) return;
      text = tw.target;
      at = Date.now();
      cache = { text, at };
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
  // once the typing settles, remember how tall answers are so the next skeleton matches
  $effect(() => {
    if (!typing && shown && answerEl) untrack(rememberLines);
  });

  let started = false;
  $effect(() => {
    if (data && !started) {
      started = true;
      untrack(() => run());
    }
  });
  onDestroy(() => ctl?.abort());

  const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
  const SK_W = [96, 91, 94, 88, 93, 90, 95, 89];
</script>

<section class="care" aria-label="Battery care advice">
  <header>
    <span class="badge"><Icon name="sparkle" size={13} stroke={2.2} /></span>
    <span class="t">Battery care</span>
    {#if at && !running}<span class="when">{timeFmt.format(at)}</span>{/if}
    <span class="sp"></span>
    <Button variant="plain" size="sm" icon="refresh" label="Ask again" loading={running} disabled={!data || running} onclick={() => run(true)} />
  </header>

  <!-- thinking: as many lines as the last answer, closes as the answer opens -->
  <div class="fold" class:open={!open} aria-hidden={open}>
    <div class="fold-in">
      <div class="shimmer" aria-label={open ? undefined : 'Thinking'} aria-busy={!open}>
        {#each { length: lines } as _, i (i)}
          <span class="skl"><i style="width:{i === lines - 1 ? 56 : SK_W[i % SK_W.length]}%"></i></span>
        {/each}
      </div>
    </div>
  </div>

  <div class="fold" class:open>
    <div class="fold-in">
      {#if error}
        <p class="err" role="alert"><Icon name="warning" size={15} stroke={2} />{error}</p>
      {:else if shown}
        <div class="answer" aria-live="polite">
          <!-- the full streamed text, invisible, holds the final height while typing -->
          <div class="layer ghost" aria-hidden="true">{@html md(sizer)}</div>
          <div class="layer" class:typing bind:this={answerEl}>{@html mdStream(shown, !typing)}</div>
        </div>
        <div class="fold" class:open={!typing && chips.length > 0}>
          <div class="fold-in">
            <ProposalChips
              actions={chips}
              bind:status
              {runner}
              onran={(a) => {
                const n = Number(a.args?.limit);
                ran = a;
                toast.show(`Charging will stop at ${n}%`, { icon: 'battery-charging' });
                onapplied?.(n);
              }}
            />
          </div>
        </div>
      {/if}
    </div>
  </div>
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
    margin-bottom: 4px;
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

  /* height reveal without measuring: rows animate 0fr ↔ 1fr */
  .fold {
    display: grid;
    grid-template-rows: 0fr;
    opacity: 0;
    transition:
      grid-template-rows 0.38s var(--ease-out, cubic-bezier(0.2, 0.8, 0.2, 1)),
      opacity 0.24s ease;
  }
  .fold.open {
    grid-template-rows: 1fr;
    opacity: 1;
  }
  .fold-in {
    min-height: 0;
    overflow: hidden;
  }

  .answer {
    display: grid;
    font-size: var(--fs-subhead);
    line-height: 1.5;
    color: var(--label);
    text-wrap: pretty;
  }
  .layer {
    grid-area: 1 / 1;
    min-width: 0;
  }
  .ghost {
    visibility: hidden;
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
  .layer.typing > :global(:last-child)::after {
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

  /* one skeleton line per text line: same line box as the answer (subhead × 1.5) */
  .shimmer {
    display: flex;
    flex-direction: column;
    font-size: var(--fs-subhead);
    line-height: 1.5;
  }
  .skl {
    display: flex;
    align-items: center;
    height: 1.5em;
  }
  .skl i {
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
    .fold {
      transition: none;
    }
    .skl i,
    .layer.typing > :global(:last-child)::after {
      animation: none;
    }
  }
</style>
