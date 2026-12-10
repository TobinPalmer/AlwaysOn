<!--
  "Review & Add": the last look before the composer creates anything. One sentence of what it does, every
  protected action named, the guesses it still relies on, then Add — or hold-to-confirm when it has
  protected actions.
-->
<script lang="ts">
  import { fly } from 'svelte/transition';
  import type { ActionSpec } from '$lib/types/core';
  import type { AutomationInput } from '$lib/types/extras';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import { settings } from '$lib/core/settings.svelte.js';
  import { stepTitle, swatchFor, tileIcon } from './catalog';
  import { protectedSteps, sentence } from './composer-slots';
  import type { ComposerMode, Look, UncertainSlot } from './composer-stream';
  import type { SelfConflict } from './editor-checks';

  interface Props {
    mode: ComposerMode;
    draft: AutomationInput;
    look: Look;
    specs: ActionSpec[];
    /** guesses the user didn't answer */
    open?: UncertainSlot[];
    adding?: boolean;
    /** conditions its own trigger rules out (it would never run) */
    clashes?: SelfConflict[];
    onremovecondition?: (index: number) => void;
    onback: () => void;
    onadd: (allowProtected: boolean) => void;
  }
  let { mode, draft, look, specs, open = [], adding = false, clashes = [], onremovecondition, onback, onadd }: Props = $props();

  const dur = (ms: number) => (settings.reducedMotion ? 0 : ms);
  const prot = $derived(protectedSteps(draft, specs));
  const sw = $derived(swatchFor(look.color));
  const noun = $derived(mode === 'automation' ? 'Automation' : 'Shortcut');
</script>

<div class="review" in:fly={{ x: 16, duration: dur(260) }}>
  <div class="head">
    <span class="tile" class:ink={sw.ink} style="--h:{sw.h};--c:{sw.c};--l:{sw.l}"><Icon name={tileIcon(look.icon)} size={20} stroke={2.1} /></span>
    <div class="ht">
      <h3>{draft.name || `New ${noun.toLowerCase()}`}</h3>
      <p>{sentence(mode, draft, specs)}</p>
    </div>
  </div>

  {#each clashes as c (c.id)}
    <div class="clash" role="alert" in:fly={{ y: 6, duration: dur(220) }} out:fly={{ y: -4, duration: dur(140) }}>
      <p class="pt"><Icon name="warning" size={15} stroke={2.2} />It would never run</p>
      <p class="pf">“{c.what}”: {c.why.replace(/, so it would never run\.$/, '.')}</p>
      {#if onremovecondition}
        <button type="button" class="rmc" onclick={() => onremovecondition(c.index)}><Icon name="minus" size={13} stroke={2.8} />Remove Condition</button>
      {/if}
    </div>
  {/each}

  {#if prot.length}
    <div class="prot" role="note">
      <p class="pt"><Icon name="shield" size={15} stroke={2.2} />{prot.length === 1 ? '1 protected action' : `${prot.length} protected actions`}</p>
      <ul>
        {#each prot as s, i (i)}<li>{stepTitle(s, specs)}</li>{/each}
      </ul>
      <p class="pf">
        {mode === 'automation' ? 'Once it’s on, these run without asking whenever it fires.' : 'You’ll still hold to confirm each time you run it.'}
      </p>
    </div>
  {/if}

  {#if open.length}
    <div class="guess">
      {#each open as s (s.path)}
        <p><Icon name="info" size={14} stroke={2.2} /><span>{s.question} <strong>{s.token ?? s.options[0]?.label}</strong>, as guessed.</span></p>
      {/each}
    </div>
  {/if}

  <div class="acts">
    <Button variant="gray" size="sm" icon="chevron-left" onclick={onback}>Back</Button>
    {#if prot.length}
      <HoldButton label="Hold to Add" holdingLabel="Keep holding…" icon="shield" tone="warn" busy={adding} onconfirm={() => onadd(true)} />
    {:else}
      <Button variant="filled" size="sm" full icon="plus" loading={adding} onclick={() => onadd(false)}>Add {noun}</Button>
    {/if}
  </div>
</div>

<style>
  .review {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .head {
    display: flex;
    gap: var(--sp-3);
    align-items: flex-start;
  }
  .tile {
    width: 40px;
    height: 40px;
    border-radius: 11px;
    display: grid;
    place-items: center;
    flex-shrink: 0;
    background: oklch(var(--l) var(--c) var(--h));
    color: #fff;
  }
  .tile.ink {
    color: oklch(0.22 0.03 70);
  }
  .ht {
    min-width: 0;
  }
  h3 {
    margin: 0;
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
    letter-spacing: -0.01em;
  }
  .ht p {
    margin: 2px 0 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.35;
    text-wrap: pretty;
  }
  .prot,
  .clash {
    padding: var(--sp-3);
    border-radius: 14px;
    background: color-mix(in oklch, var(--warn) 12%, transparent);
  }
  .rmc {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 44px;
    margin: 2px 0 -8px 15px;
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
  .rmc:active {
    transform: scale(0.96);
    opacity: 0.6;
  }
  :global([data-motion='reduce']) .rmc {
    transition: none;
  }
  .pt {
    margin: 0;
    display: flex;
    gap: 6px;
    align-items: center;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .pt :global(svg) {
    color: var(--warn);
  }
  ul {
    margin: 6px 0 0;
    padding: 0 0 0 27px;
    font-size: var(--fs-subhead);
    color: var(--label);
    line-height: 1.5;
  }
  .pf {
    margin: 6px 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-wrap: pretty;
  }
  .guess {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .guess p {
    margin: 0;
    display: flex;
    gap: 6px;
    align-items: flex-start;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .guess :global(svg) {
    color: var(--label-3);
    flex-shrink: 0;
    margin-top: 2px;
  }
  .guess strong {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .acts {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: var(--sp-2);
    align-items: center;
  }
</style>
