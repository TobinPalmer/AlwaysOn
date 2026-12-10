<!--
  "Explain This Automation" and "Optimize" chips. Both stream a short answer from /ai/ask
  (topics automation.explain / automation.optimize). Optimize also offers ProposalChips built from local
  rules (editor-checks optimizeFixes) plus any proposals the model returns; tapping one applies it to
  the draft (apply-on-confirm: nothing is saved until Save).
-->
<script lang="ts">
  import type { ActionSpec } from '$lib/types/core';
  import { fade, slide } from 'svelte/transition';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import { ask, type ProposedAction } from '$lib/core/ai';
  import { md } from '$lib/core/md';
  import { haptic } from '$lib/core/haptics';
  import { Typewriter } from '$lib/core/typewriter.svelte.js';
  import { isDangerous, metaFor } from './catalog';
  import { optimizeFixes, type Draft, type DraftFix } from './editor-checks';
  import { dur } from './editor-motion';

  interface Props {
    draft: Draft;
    specs?: ActionSpec[];
    /** apply a local fix to the draft */
    onapply: (fix: DraftFix) => void;
  }
  let { draft, specs = [], onapply }: Props = $props();

  type Mode = 'explain' | 'optimize';
  let mode = $state<Mode | null>(null);
  let busy = $state(false);
  let err = $state<string | null>(null);
  let remote = $state<ProposedAction[]>([]);
  let status = $state<Record<string, 'run' | 'ok' | 'err'>>({});
  let frozen = $state<DraftFix[]>([]);
  const tw = new Typewriter();
  let ctl: AbortController | null = null;

  const proposals = $derived<ProposedAction[]>([
    ...frozen.map((f) => ({ id: f.id, action: 'draft.fix', title: f.label, reason: f.reason })),
    ...remote.filter((p) => !draft.actions.some((s) => s.action === p.action)).map((p) => ({ ...p, title: `Add “${p.title || metaFor(p.action, specs).title}”`, dangerous: p.dangerous ?? isDangerous(p.action, specs) })),
  ]);

  async function go(m: Mode) {
    haptic('light');
    if (mode === m && !busy) {
      mode = null;
      ctl?.abort();
      return;
    }
    ctl?.abort();
    ctl = new AbortController();
    mode = m;
    err = null;
    remote = [];
    status = {};
    frozen = m === 'optimize' ? optimizeFixes(draft) : [];
    tw.reset();
    busy = true;
    const d = $state.snapshot(draft) as Draft;
    const data = { name: d.name, trigger: d.trigger, conditions: d.conditions, match: d.match ?? 'all', actions: d.actions, cooldown_s: d.cooldown_s, notify: d.notify, local_suggestions: frozen.map((f) => f.label) };
    const q = m === 'explain' ? `Explain “${d.name || 'this automation'}” in plain English: when it runs, what it does, and anything surprising.` : `How can I make “${d.name || 'this automation'}” more reliable? Suggest a cooldown or hysteresis if the trigger is noisy.`;
    try {
      for await (const piece of ask(q, { topic: m === 'explain' ? 'automation.explain' : 'automation.optimize', title: d.name, data }, ctl.signal, { onActions: (a) => (remote = a) })) tw.push(piece);
    } catch (e) {
      if (!ctl.signal.aborted) err = (e as Error).message || 'Gemini isn’t available right now.';
    } finally {
      tw.end();
      busy = false;
    }
  }

  async function runner(p: ProposedAction) {
    const f = frozen.find((x) => x.id === p.id);
    if (f) onapply(f);
    else onapply({ id: p.id, label: p.title, icon: 'plus', apply: (x) => void x.actions.push({ action: p.action, args: p.args }) });
  }

  $effect(() => () => ctl?.abort());
</script>

<div class="ai">
  <div class="chips">
    <button class="chip" class:on={mode === 'explain'} onclick={() => go('explain')} disabled={!draft.actions.length}>
      {#if busy && mode === 'explain'}<Spinner size={14} />{:else}<Icon name="sparkle" size={15} stroke={2.2} />{/if}
      Explain This
    </button>
    <button class="chip" class:on={mode === 'optimize'} onclick={() => go('optimize')} disabled={!draft.actions.length}>
      {#if busy && mode === 'optimize'}<Spinner size={14} />{:else}<Icon name="wand" size={15} stroke={2.2} />{/if}
      Optimize
    </button>
  </div>

  {#if mode}
    <div class="ans" transition:slide={{ duration: dur(200) }}>
      {#if err}
        <p class="muted">{err}</p>
      {:else if !tw.shown && busy}
        <p class="muted"><Spinner size={14} /> Thinking…</p>
      {:else}
        <div class="md" aria-live="polite">{@html md(tw.shown)}</div>
      {/if}
      {#if mode === 'optimize' && (tw.done || err || frozen.length)}
        {#if proposals.length}
          <div in:fade={{ duration: dur(160) }}>
            <ProposalChips actions={proposals} bind:status {runner} onran={() => haptic('success')} />
            {#if Object.values(status).includes('ok')}<p class="muted sm">Applied to the draft. Save to keep it.</p>{/if}
          </div>
        {:else if tw.done}
          <p class="muted sm"><Icon name="check-circle" size={14} stroke={2.2} /> Nothing to change.</p>
        {/if}
      {/if}
    </div>
  {/if}
</div>

<style>
  .ai {
    margin: calc(var(--sp-6) * -1 + var(--sp-2)) 0 var(--sp-6);
    padding: 0 var(--sp-1);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    padding: 0 var(--sp-3);
    border: 0;
    border-radius: 999px;
    font: inherit;
    font-size: var(--fs-subhead);
    color: var(--accent);
    background: var(--accent-soft);
    cursor: pointer;
    position: relative;
  }
  .chip::after {
    content: '';
    position: absolute;
    inset: -4px 0;
  }
  .chip.on {
    color: #fff;
    background: var(--accent);
  }
  .chip:disabled {
    opacity: 0.45;
  }
  .chip:active:not(:disabled) {
    transform: scale(0.97);
  }
  .ans {
    margin-top: var(--sp-3);
    padding: var(--sp-3) var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
    font-size: var(--fs-subhead);
    color: var(--label);
  }
  .md :global(p) {
    margin: 0 0 var(--sp-2);
  }
  .md :global(p:last-child) {
    margin-bottom: 0;
  }
  .muted {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin: 0;
    color: var(--label-3);
  }
  .sm {
    margin-top: var(--sp-2);
    font-size: var(--fs-footnote);
  }
</style>
