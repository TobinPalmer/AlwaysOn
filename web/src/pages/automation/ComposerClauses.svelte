<!--
  The draft as When / Only If / Do clause rows. While the AI streams, rows that haven't arrived yet are
  skeletons; each clause fades/slides in (transform + opacity) as it lands. Words the AI had to guess are
  tappable tokens: tapping one opens its question with answer chips right under the row.
-->
<script lang="ts">
  import { fly, fade } from 'svelte/transition';
  import type { ActionSpec } from '$lib/types/core';
  import type { AutomationInput } from '$lib/types/extras';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { settings } from '$lib/core/settings.svelte.js';
  import { GROUPS, isDangerous, metaFor, stepTitle } from './catalog';
  import { TRIGGER_KINDS, conditionText, kindOf, triggerText } from './triggers';
  import { clauseOf, isPicked } from './composer-slots';
  import { selfConflicts } from './editor-checks';
  import type { ComposerMode, DraftStage, SlotOption, UncertainSlot } from './composer-stream';

  interface Props {
    mode: ComposerMode;
    draft: AutomationInput | null;
    /** clauses that have arrived */
    shown: Record<DraftStage, boolean>;
    streaming: boolean;
    specs: ActionSpec[];
    slots?: UncertainSlot[];
    open?: string | null;
    compact?: boolean;
    ontoken?: (path: string) => void;
    onanswer?: (slot: UncertainSlot, opt: SlotOption) => void;
    /** a condition its own trigger rules out: one-tap remove (only offered once streaming is done) */
    onremovecondition?: (index: number) => void;
  }
  let { mode, draft, shown, streaming, specs, slots = [], open = null, compact = false, ontoken, onanswer, onremovecondition }: Props = $props();

  const dur = (ms: number) => (settings.reducedMotion ? 0 : ms);
  const tintOf = (id: string) => GROUPS.find((g) => g.id === metaFor(id, specs).group)?.tint ?? 'neutral';
  const tKind = $derived(draft && shown.trigger ? TRIGGER_KINDS.find((k) => k.kind === kindOf(draft!.trigger)) : undefined);
  // answered slots stay tappable (so a pick can be changed), just quieter
  const slotFor = (part: 'when' | 'if' | 'do', index = 0) => slots.find((s) => clauseOf(s.path).part === part && clauseOf(s.path).index === index);
  const openSlot = $derived(slots.find((s) => s.path === open));
  const isOpenAt = (part: 'when' | 'if' | 'do', index = 0) => !!openSlot && clauseOf(openSlot.path).part === part && clauseOf(openSlot.path).index === index;

  /** split the clause text around the guessed word so it can be a token in place */
  function parts(text: string, s: UncertainSlot | undefined): [string, string | null, string] {
    if (!s) return [text, null, ''];
    const tok = s.token?.trim();
    if (tok) {
      const i = text.toLowerCase().indexOf(tok.toLowerCase());
      if (i >= 0) return [text.slice(0, i), text.slice(i, i + tok.length), text.slice(i + tok.length)];
    }
    return [text, null, ''];
  }
  const showWhen = $derived(mode === 'automation');
  const showIf = $derived(mode === 'automation' && (!shown.conditions ? streaming : !!draft?.conditions?.length));
  const steps = $derived(shown.steps && draft ? draft.actions : []);
  /** conditions the trigger contradicts (same check as the editor's) */
  const clashes = $derived(mode === 'automation' && draft && shown.conditions && shown.trigger ? selfConflicts(draft) : []);
</script>

{#snippet token(s: UncertainSlot, inline: string | null)}
  <button
    type="button"
    class="tok"
    class:on={open === s.path}
    class:done={!!s.answer}
    aria-expanded={open === s.path}
    aria-label={`${s.question} Now: ${inline ?? s.token ?? 'not set'}`}
    onclick={() => ontoken?.(s.path)}
  >
    {inline ?? s.token ?? 'Choose'}<Icon name="chevron-down" size={11} stroke={2.6} />
  </button>
{/snippet}

{#snippet text(t: string, s: UncertainSlot | undefined)}
  {@const [a, tok, b] = parts(t, s)}
  <span class="tx">
    {a}{#if s && tok}{@render token(s, tok)}{/if}{b}{#if s && !tok}&nbsp;{@render token(s, null)}{/if}
  </span>
{/snippet}

{#snippet ask(s: UncertainSlot)}
  <div class="ask" role="group" aria-label={s.question} in:fly={{ y: -6, duration: dur(200) }}>
    <p class="q"><Icon name="sparkle" size={13} stroke={2.2} />{s.question}</p>
    <div class="opts">
      {#each s.options as o (o.label)}
        <Pressable class="opt" haptic="select" pressed={isPicked(s, o)} onclick={() => onanswer?.(s, o)}>{o.label}</Pressable>
      {/each}
    </div>
  </div>
{/snippet}

<div class="clauses" class:compact aria-busy={streaming}>
  {#if showWhen}
    <div class="lbl">When</div>
    <div class="rows">
      {#if tKind && draft}
        {@const s = slotFor('when')}
        <div class="row" in:fly={{ y: 8, duration: dur(260) }}>
          <span class="chip" data-tint={tKind.tint}><Icon name={tKind.icon} size={13} stroke={2.2} /></span>
          {@render text(triggerText(draft.trigger), s)}
        </div>
        {#if isOpenAt('when') && openSlot}{@render ask(openSlot)}{/if}
      {:else}
        <div class="row sk" out:fade={{ duration: dur(100) }}><span class="chip ghost"></span><span class="bar" style="width:62%"></span></div>
      {/if}
    </div>
  {/if}

  {#if showIf}
    <div class="lbl">Only If</div>
    <div class="rows">
      {#if shown.conditions && draft}
        {#each draft.conditions ?? [] as c, i (i)}
          {@const s = slotFor('if', i)}
          {@const clash = clashes.find((x) => x.index === i)}
          <div class="row" class:clash={!!clash} in:fly={{ y: 8, duration: dur(260), delay: dur(i * 70) }}>
            <span class="chip" data-tint={clash ? 'warn' : 'neutral'}><Icon name={clash ? 'warning' : c.type === 'time' ? 'clock' : c.type === 'power' ? 'bolt' : 'filter'} size={12} stroke={2.3} /></span>
            {@render text(conditionText(c), s)}
          </div>
          {#if clash}
            <div class="flag" role="note" in:fly={{ y: -4, duration: dur(220) }}>
              <p class="fw"><strong>It would never run.</strong> {clash.why.replace(/, so it would never run\.$/, '.')}</p>
              {#if onremovecondition && !streaming}
                <button type="button" class="fixc" onclick={() => onremovecondition(i)}><Icon name="minus" size={13} stroke={2.8} />Remove Condition</button>
              {/if}
            </div>
          {/if}
          {#if isOpenAt('if', i) && openSlot}{@render ask(openSlot)}{/if}
        {/each}
      {:else}
        <div class="row sk" out:fade={{ duration: dur(100) }}><span class="chip ghost"></span><span class="bar" style="width:44%"></span></div>
      {/if}
    </div>
  {/if}

  <div class="lbl">Do</div>
  <div class="rows">
    {#each steps as st, i (i)}
      {@const m = metaFor(st.action, specs)}
      {@const s = slotFor('do', i)}
      <div class="row" in:fly={{ y: 8, duration: dur(260) }}>
        <span class="chip" data-tint={tintOf(st.action)}><Icon name={m.icon} size={12} stroke={2.3} /></span>
        {@render text(stepTitle(st, specs), s)}
        {#if isDangerous(st.action, specs)}<span class="prot" title="Protected action"><Icon name="shield" size={13} stroke={2.2} /><span class="sr">Protected</span></span>{/if}
      </div>
      {#if isOpenAt('do', i) && openSlot}{@render ask(openSlot)}{/if}
    {/each}
    {#if streaming}
      <div class="row sk"><span class="chip ghost"></span><span class="bar" style="width:{steps.length ? 48 : 70}%"></span></div>
      {#if !steps.length}<div class="row sk"><span class="chip ghost"></span><span class="bar" style="width:52%"></span></div>{/if}
    {/if}
  </div>
</div>

<style>
  .clauses {
    display: grid;
    grid-template-columns: 64px 1fr;
    column-gap: var(--sp-2);
    row-gap: var(--sp-2);
    align-items: start;
  }
  .clauses.compact {
    grid-template-columns: 56px 1fr;
  }
  .lbl {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 26px;
  }
  .rows {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .row {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-2);
    min-height: 26px;
    font-size: var(--fs-subhead);
    line-height: 20px;
    color: var(--label);
  }
  .tx {
    flex: 1;
    min-width: 0;
    padding-top: 3px;
    text-wrap: pretty;
  }
  .chip {
    width: 24px;
    height: 24px;
    margin-top: 1px;
    border-radius: 7px;
    display: grid;
    place-items: center;
    flex-shrink: 0;
    color: #fff;
    background: var(--accent);
  }
  .chip.ghost {
    background: var(--skeleton);
  }
  [data-tint='good'] {
    background: var(--good);
  }
  [data-tint='warn'] {
    background: var(--warn);
  }
  [data-tint='bad'] {
    background: var(--bad);
  }
  [data-tint='cool'] {
    background: var(--cool);
  }
  [data-tint='neutral'] {
    background: oklch(0.55 0.01 260);
  }
  :global([data-theme='dark']) .chip[data-tint]:not([data-tint='neutral']):not([data-tint='accent']) {
    color: oklch(0.16 0.01 260);
  }
  .bar {
    height: 12px;
    margin-top: 7px;
    border-radius: 6px;
    background: var(--skeleton);
    position: relative;
    overflow: hidden;
  }
  .bar::after {
    content: '';
    position: absolute;
    inset: 0;
    background: linear-gradient(90deg, transparent, var(--skeleton-hi), transparent);
    animation: ao-shimmer 1.3s ease-in-out infinite;
  }
  .prot {
    color: var(--warn);
    display: inline-grid;
    padding-top: 4px;
  }
  .tok {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    margin: 0 1px;
    padding: 0 5px 0 6px;
    border: 0;
    border-radius: 6px;
    font: inherit;
    line-height: 20px;
    color: var(--accent);
    background: color-mix(in oklch, var(--accent) 13%, transparent);
    box-shadow: inset 0 -1.5px 0 color-mix(in oklch, var(--accent) 55%, transparent);
    cursor: pointer;
    transition:
      background-color var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out);
  }
  .tok::after {
    content: '';
    position: absolute;
    inset: -12px -6px;
  }
  .tok.done {
    color: var(--label);
    background: transparent;
    box-shadow: inset 0 -1.5px 0 color-mix(in oklch, var(--accent) 45%, transparent);
  }
  .tok.on {
    background: var(--accent);
    color: var(--on-accent);
    box-shadow: none;
  }
  .ask {
    margin: 2px 0 4px;
    padding: var(--sp-3);
    border-radius: 14px;
    background: color-mix(in oklch, var(--accent) 8%, var(--fill-4, transparent));
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .q {
    margin: 0;
    display: flex;
    gap: 6px;
    align-items: flex-start;
    font-size: var(--fs-subhead);
    color: var(--label);
    text-wrap: pretty;
  }
  .q :global(svg) {
    color: var(--accent);
    flex-shrink: 0;
    margin-top: 3px;
  }
  .opts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .opts :global(.opt) {
    position: relative;
    min-height: 36px;
    display: inline-flex !important;
    align-items: center;
    padding: 0 var(--sp-3);
    border-radius: var(--r-pill);
    background: var(--bg-elevated, var(--fill-3));
    box-shadow: inset 0 0 0 0.5px var(--separator);
    color: var(--label);
    font-size: var(--fs-subhead);
  }
  .opts :global(.opt)::before {
    content: '';
    position: absolute;
    inset: -4px 0;
  }
  .opts :global(.opt[aria-selected='true']),
  .opts :global(.opt[aria-pressed='true']) {
    background: color-mix(in oklch, var(--accent) 16%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--accent) 60%, transparent);
    color: var(--accent);
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .row.clash .tx {
    color: var(--label-2);
  }
  .flag {
    margin: 0 0 4px 32px;
    padding: var(--sp-2) var(--sp-3);
    border-radius: 12px;
    background: color-mix(in oklch, var(--warn) 12%, transparent);
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
  }
  .fw {
    margin: 0;
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-2);
    text-wrap: pretty;
  }
  .fw strong {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .fixc {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 44px;
    margin: -4px 0 -6px -12px;
    padding: 0 12px;
    border: 0;
    border-radius: 999px;
    background: none;
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--bad);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition:
      transform var(--dur-press) var(--ease-out),
      opacity var(--dur-press) var(--ease-out);
  }
  .fixc:active {
    transform: scale(0.96);
    opacity: 0.6;
  }
  :global([data-motion='reduce']) .fixc {
    transition: none;
  }
  :global([data-motion='reduce']) .bar::after {
    animation: none;
  }
</style>
