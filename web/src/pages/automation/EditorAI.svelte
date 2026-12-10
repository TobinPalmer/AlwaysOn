<!--
  "Ask Gemini About This…": a sheet that streams a plain-English explanation of the draft from /ai/ask
  (topic automation.explain), grounded in what the editor already knows (`facts`: backtest, run
  history, conflicts). Any concrete actions the model proposes show as ProposalChips; tapping one adds it
  to the draft (apply-on-confirm: nothing is saved until Save). "Continue in Assistant" hands the same
  question to the full assistant (only while there are no unsaved edits to lose).
-->
<script lang="ts">
  import type { ActionSpec } from '$lib/types/core';
  import { fade } from 'svelte/transition';
  import Icon from '$lib/ui/Icon.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import { ask, type ProposedAction } from '$lib/core/ai';
  import { md } from '$lib/core/md';
  import { haptic } from '$lib/core/haptics';
  import { Typewriter } from '$lib/core/typewriter.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import FormSheet from './FormSheet.svelte';
  import { isDangerous, metaFor } from './catalog';
  import { type Draft, type DraftFix } from './editor-checks';
  import { dur } from './editor-motion';

  interface Props {
    open?: boolean;
    draft: Draft;
    specs?: ActionSpec[];
    /** what the editor knows beyond the draft: backtest, run history, conflicts (one sentence each) */
    facts?: string[];
    /** unsaved edits: hide "Continue in Assistant" (leaving the sheet would drop them) */
    dirty?: boolean;
    /** leave the editor before navigating to the assistant */
    onleave?: () => void;
    /** apply a proposal to the draft */
    onapply: (fix: DraftFix) => void;
  }
  let { open = $bindable(false), draft, specs = [], facts = [], dirty = false, onleave, onapply }: Props = $props();

  let busy = $state(false);
  let err = $state<string | null>(null);
  let remote = $state<ProposedAction[]>([]);
  let status = $state<Record<string, 'run' | 'ok' | 'err'>>({});
  const tw = new Typewriter();
  let ctl: AbortController | null = null;

  const name = $derived(draft.name.trim() || 'this automation');
  const question = $derived(`Explain my automation “${name}” in plain English: when it runs, what it does, and anything surprising or worth changing.${facts.length ? ` Context: ${facts.join(' ')}` : ''}`);
  const proposals = $derived<ProposedAction[]>(
    remote.filter((p) => !draft.actions.some((s) => s.action === p.action)).map((p) => ({ ...p, title: `Add “${p.title || metaFor(p.action, specs).title}”`, dangerous: p.dangerous ?? isDangerous(p.action, specs) })),
  );

  async function go() {
    ctl?.abort();
    ctl = new AbortController();
    err = null;
    remote = [];
    status = {};
    tw.reset();
    busy = true;
    const d = $state.snapshot(draft) as Draft;
    const data = { name: d.name, trigger: d.trigger, conditions: d.conditions, match: d.match ?? 'all', actions: d.actions, cooldown_s: d.cooldown_s, notify: d.notify, facts };
    try {
      for await (const piece of ask(question, { topic: 'automation.explain', title: d.name, data }, ctl.signal, { onActions: (a) => (remote = a) })) tw.push(piece);
    } catch (e) {
      if (!ctl.signal.aborted) err = (e as Error).message || 'Gemini isn’t available right now.';
    } finally {
      tw.end();
      busy = false;
    }
  }

  // start streaming as the sheet rises; stop when it closes
  let was = false;
  $effect(() => {
    if (open && !was) void go();
    if (!open && was) ctl?.abort();
    was = open;
  });
  $effect(() => () => ctl?.abort());

  async function runner(p: ProposedAction) {
    onapply({ id: p.id, label: p.title, icon: 'plus', apply: (x) => void x.actions.push({ action: p.action, args: p.args }) });
  }

  function continueInAssistant() {
    haptic('light');
    const q = question;
    open = false;
    onleave?.();
    setTimeout(() => nav.push('assistant', { ask: q }), dur(300));
  }
</script>

<FormSheet bind:open title="Gemini" noDone detents={['medium', 'large']}>
  <div class="ans" aria-live="polite">
    {#if err}
      <p class="muted"><Icon name="warning" size={14} stroke={2.2} /> {err}</p>
      <button type="button" class="retry" onclick={() => (haptic('light'), go())}>Try Again</button>
    {:else if !tw.shown && busy}
      <p class="muted"><Spinner size={14} /> Reading “{name}”…</p>
    {:else}
      <div class="md">{@html md(tw.shown)}</div>
    {/if}
    {#if tw.done && proposals.length}
      <div class="props" in:fade={{ duration: dur(160) }}>
        <ProposalChips actions={proposals} bind:status {runner} onran={() => haptic('success')} />
        {#if Object.values(status).includes('ok')}<p class="muted sm">Added to the draft. Save to keep it.</p>{/if}
      </div>
    {/if}
  </div>
  {#if !dirty}
    <ListGroup footer="Opens the assistant with this question so you can ask follow-ups.">
      <ListRow icon="sparkle" iconTint="accent" title="Continue in Assistant" chevron onclick={continueInAssistant} haptic={false} />
    </ListGroup>
  {/if}
</FormSheet>

<style>
  .ans {
    margin: 0 0 var(--sp-6);
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
    font-size: var(--fs-body);
    line-height: 1.4;
    color: var(--label);
    min-height: 88px;
  }
  .md :global(p) {
    margin: 0 0 var(--sp-2);
  }
  .md :global(p:last-child) {
    margin-bottom: 0;
  }
  .md :global(ul) {
    margin: 0 0 var(--sp-2);
    padding-left: 1.2em;
  }
  .muted {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin: 0;
    color: var(--label-3);
    font-size: var(--fs-subhead);
  }
  .sm {
    margin-top: var(--sp-2);
    font-size: var(--fs-footnote);
  }
  .props {
    margin-top: var(--sp-3);
  }
  .retry {
    margin-top: var(--sp-2);
    min-height: 44px;
    padding: 0;
    border: 0;
    background: none;
    font: inherit;
    font-size: var(--fs-subhead);
    color: var(--accent);
    cursor: pointer;
  }
</style>
