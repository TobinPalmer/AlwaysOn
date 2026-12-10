<!--
  "Suggest Actions" for the shortcut editor: asks the AI (POST /ai/ask, topic `shortcut.suggest`) what usually
  goes with a shortcut of this name, streams the one-line answer ("Movie night usually also pauses the miner…")
  and offers the steps as chips. Tapping a chip appends that step. Candidate steps come from catalog.ts
  (`suggestSteps`) and are sent as context; proposals the agent returns (`actions`) replace them.
-->
<script lang="ts">
  import { fade } from 'svelte/transition';
  import type { ActionSpec } from '$lib/types/core';
  import type { ActionStep } from '$lib/types/extras';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { ask } from '$lib/core/ai';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte.js';
  import { CATALOG, defaultArgs, metaFor, stepTitle, suggestSteps, type StepIdea } from './catalog';

  interface Props {
    name: string;
    steps: ActionStep[];
    specs: ActionSpec[];
    onadd: (step: ActionStep) => void;
  }
  let { name, steps, specs, onadd }: Props = $props();

  const dur = (ms: number) => (settings.reducedMotion ? 0 : ms);

  let phase = $state<'idle' | 'loading' | 'done'>('idle');
  let text = $state('');
  let ideas = $state<StepIdea[]>([]);
  let asked = $state('');
  let ctrl: AbortController | null = null;

  const trimmed = $derived(name.trim());
  // a renamed shortcut gets fresh suggestions
  $effect(() => {
    if (asked && trimmed !== asked) reset();
  });
  $effect(() => () => ctrl?.abort());

  function reset() {
    ctrl?.abort();
    ctrl = null;
    phase = 'idle';
    text = '';
    ideas = [];
    asked = '';
  }

  async function suggest() {
    if (!trimmed || phase === 'loading') return;
    ctrl?.abort();
    ctrl = new AbortController();
    const signal = ctrl.signal;
    asked = trimmed;
    phase = 'loading';
    text = '';
    ideas = suggestSteps(trimmed, steps, specs);
    const candidates = ideas.map((i) => ({ action: i.step.action, args: i.step.args, title: i.label, why: i.why }));
    try {
      for await (const piece of ask(
        `What else should my “${trimmed}” shortcut do? Suggest up to 3 more steps.`,
        { topic: 'shortcut.suggest', data: { name: trimmed, actions: steps.map((s) => stepTitle(s, specs)), candidates } },
        signal,
        {
          onActions: (list) => {
            const fromAi = list
              .filter((a) => !steps.some((s) => s.action === a.action))
              .map<StepIdea>((a) => ({ label: a.title || metaFor(a.action, specs).title, icon: CATALOG[a.action]?.icon ?? metaFor(a.action, specs).icon, step: a.args ? { action: a.action, args: a.args } : { action: a.action, ...withDefaults(a.action) } }));
            if (fromAi.length) ideas = fromAi.slice(0, 4);
          },
        },
      )) {
        if (signal.aborted) return;
        text += piece;
      }
    } catch {
      if (signal.aborted) return;
      text = '';
    }
    if (signal.aborted) return;
    if (!text.trim()) text = ideas.length ? `These often go with “${trimmed}”.` : `“${trimmed}” already covers the usual steps.`;
    phase = 'done';
    haptic('light');
  }

  function withDefaults(action: string): { args?: Record<string, unknown> } {
    const args = defaultArgs(metaFor(action, specs));
    return args ? { args } : {};
  }

  function add(i: StepIdea) {
    haptic('select');
    onadd(structuredClone($state.snapshot(i.step)) as ActionStep);
    ideas = ideas.filter((x) => x !== i);
  }

  // strip the markdown emphasis the model may use
  const plain = $derived(text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/\*(.+?)\*/g, '$1'));
</script>

<div class="sug surface">
  <Pressable class="sug-row" feedback="highlight" haptic="light" disabled={!trimmed || phase === 'loading'} onclick={suggest} label={trimmed ? `Suggest actions for ${trimmed}` : 'Suggest actions. Name the shortcut first.'}>
    <span class="spark" aria-hidden="true">
      {#if phase === 'loading'}<Spinner size={16} />{:else}<Icon name="sparkle" size={16} stroke={2.2} />{/if}
    </span>
    <span class="tx">
      <span class="t" class:dim={!trimmed || phase === 'loading'}>{phase === 'done' ? 'Suggest Again' : 'Suggest Actions'}</span>
      {#if !trimmed}<span class="s">Name it first, then AI suggests steps</span>{:else if phase === 'idle'}<span class="s">Steps that usually go with “{trimmed}”</span>{/if}
    </span>
  </Pressable>

  {#if phase !== 'idle'}
    <div class="out" transition:fade={{ duration: dur(160) }} aria-live="polite">
      {#if plain}
        <p class="ans">{plain}</p>
      {:else}
        <p class="ans muted">Thinking…</p>
      {/if}
      {#if phase === 'done' && ideas.length}
        <div class="chips">
          {#each ideas as i (i.step.action)}
            <button type="button" class="chip" onclick={() => add(i)} aria-label="Add {i.label}" out:fade={{ duration: dur(140) }}>
              <Icon name="plus" size={13} stroke={2.6} />
              <Icon name={i.icon} size={15} stroke={2.1} />
              <span>{i.label}</span>
            </button>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .sug {
    border-radius: var(--r-card);
    overflow: hidden;
  }
  .sug :global(.sug-row) {
    display: flex !important;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 52px;
    padding: 8px var(--sp-4);
    text-align: left;
  }
  .t.dim {
    color: var(--label-3);
  }
  .spark {
    width: 30px;
    height: 30px;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: 8px;
    color: var(--accent);
    background: var(--accent-soft);
  }
  .tx {
    display: grid;
    gap: 1px;
    min-width: 0;
  }
  .t {
    font-size: var(--fs-body);
    color: var(--accent);
  }
  .s {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .out {
    padding: 0 var(--sp-4) var(--sp-3) calc(var(--sp-4) + 30px + var(--sp-3));
  }
  .ans {
    margin: 0;
    font-size: var(--fs-subhead);
    line-height: 1.4;
    color: var(--label);
    text-wrap: pretty;
  }
  .ans.muted {
    color: var(--label-3);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: var(--sp-3);
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 14px 0 12px;
    border: 0;
    border-radius: 22px;
    font: inherit;
    font-size: var(--fs-subhead);
    color: var(--accent);
    background: var(--accent-soft);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: transform 0.15s var(--ease-out);
  }
  .chip:active {
    transform: scale(0.95);
  }
  .chip:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>
