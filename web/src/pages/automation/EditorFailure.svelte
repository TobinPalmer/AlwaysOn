<!--
  Red callout at the top of the editor when the last run failed:
  "Failed 6 hr ago · Couldn’t switch to Silent: Armoury Crate isn’t responding." + Ask Gemini (streamed diagnosis with
  one-tap fixes that edit the draft) + Run Again.
-->
<script lang="ts">
  import type { ActionSpec } from '$lib/types/core';
  import type { ActionStep, Automation, RunResult, Shortcut } from '$lib/types/extras';
  import { fade, fly } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { md } from '$lib/core/md';
  import { haptic } from '$lib/core/haptics';
  import { Typewriter } from '$lib/core/typewriter.svelte.js';
  import { diagnose, fixesFor, type Fix } from './diagnose';
  import { failureSentence, since } from './failure';
  import { dur } from './editor-motion';

  interface Props {
    /** the automation that failed (or pass `shortcut` instead) */
    automation?: Automation;
    /** a failed shortcut: diagnosed as a manual run of its steps */
    shortcut?: Pick<Shortcut, 'name' | 'actions'>;
    result: RunResult;
    /** the draft's current steps (fixes are computed against them) */
    steps: ActionStep[];
    specs?: ActionSpec[];
    /** replace the draft's steps with a fixed list */
    onfix: (next: ActionStep[], fix: Fix) => void;
    onrunagain: () => void;
    running?: boolean;
  }
  let { automation, shortcut, result, steps, specs = [], onfix, onrunagain, running = false }: Props = $props();

  /** What Gemini sees: the automation as-is, or a shortcut framed as a manual trigger with no conditions. */
  const source = $derived(
    automation ?? { name: shortcut?.name ?? 'Shortcut', trigger: { type: 'manual' } as Automation['trigger'], actions: shortcut?.actions ?? steps },
  );

  const fixes = $derived(fixesFor({ actions: steps }, result));
  let applied = $state<string[]>([]);

  const tw = new Typewriter();
  let asking = $state(false);
  let asked = $state(false);
  let err = $state<string | null>(null);
  let ctl: AbortController | null = null;

  async function ask() {
    haptic('light');
    ctl?.abort();
    ctl = new AbortController();
    tw.reset();
    err = null;
    asking = asked = true;
    try {
      for await (const piece of diagnose({ ...source, actions: steps }, result, ctl.signal)) tw.push(piece);
    } catch (e) {
      if (!ctl.signal.aborted) err = (e as Error).message || 'Gemini couldn’t look at this right now.';
    } finally {
      tw.end();
      asking = false;
    }
  }

  function apply(f: Fix) {
    haptic('success');
    applied = [...applied, f.id];
    onfix(f.apply(structuredClone($state.snapshot(steps) as ActionStep[])), f);
  }

  $effect(() => () => ctl?.abort());
</script>

<section class="fail" role="alert" in:fly={{ y: -8, duration: dur(220), easing: cubicOut }} out:fade={{ duration: dur(160) }}>
  <div class="head">
    <span class="ic"><Icon name="warning" size={18} stroke={2.2} /></span>
    <div class="txt">
      <p class="t">Failed {since(result.ts)}</p>
      <p class="d">{failureSentence(source.actions, result, specs)}.</p>
    </div>
  </div>

  {#if asked}
    <div class="ans" in:fade={{ duration: dur(160) }}>
      {#if err}
        <p class="err">{err}</p>
      {:else if !tw.shown}
        <p class="wait"><Spinner size={14} /> Gemini is looking at the run…</p>
      {:else}
        <div class="md" aria-live="polite">{@html md(tw.shown)}</div>
      {/if}
      {#if fixes.length && (tw.done || err)}
        <div class="fixes" in:fade={{ duration: dur(160) }}>
          {#each fixes as f (f.id)}
            {@const on = applied.includes(f.id)}
            <button class="fix" class:on disabled={on} onclick={() => apply(f)} title={f.detail}>
              <Icon name={on ? 'check' : f.icon} size={15} stroke={2.2} />
              <span>{f.title}</span>
            </button>
          {/each}
        </div>
        {#if applied.length}<p class="note">Added to the steps below. Save to keep it.</p>{/if}
      {/if}
    </div>
  {/if}

  <div class="acts">
    <button class="btn ai" onclick={ask} disabled={asking}>
      {#if asking}<Spinner size={14} />{:else}<Icon name="sparkle" size={15} stroke={2.2} />{/if}
      {asked ? 'Ask Again' : 'Ask Gemini'}
    </button>
    <button class="btn again" onclick={() => (haptic('medium'), onrunagain())} disabled={running}>
      {#if running}<Spinner size={14} />{:else}<Icon name="refresh" size={15} stroke={2.2} />{/if}
      Run Again
    </button>
  </div>
</section>

<style>
  .fail {
    margin: 0 0 var(--sp-6);
    padding: var(--sp-4);
    border-radius: var(--r-card);
    background: color-mix(in oklab, var(--bad) 12%, var(--surface));
    box-shadow: inset 0 0 0 0.5px color-mix(in oklab, var(--bad) 35%, transparent);
  }
  .head {
    display: flex;
    gap: var(--sp-3);
    align-items: flex-start;
  }
  .ic {
    display: inline-grid;
    place-items: center;
    flex: none;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    color: #fff;
    background: var(--bad);
  }
  .txt {
    min-width: 0;
  }
  .t {
    margin: 0;
    font-size: var(--fs-body);
    font-weight: var(--w-semibold);
    color: var(--bad);
  }
  .d {
    margin: 2px 0 0;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .ans {
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-subhead);
    color: var(--label);
  }
  .md :global(p) {
    margin: 0 0 var(--sp-2);
  }
  .wait,
  .err,
  .note {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin: 0;
    color: var(--label-3);
  }
  .note {
    margin-top: var(--sp-2);
    font-size: var(--fs-footnote);
  }
  .fixes {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    margin-top: var(--sp-2);
  }
  .fix {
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
  .fix::after {
    content: '';
    position: absolute;
    inset: -4px 0;
  }
  .fix.on {
    color: var(--good);
    background: color-mix(in oklab, var(--good) 14%, transparent);
  }
  .fix:active:not(:disabled) {
    transform: scale(0.97);
  }
  .acts {
    display: flex;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .btn {
    flex: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 44px;
    border: 0;
    border-radius: 12px;
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    cursor: pointer;
    position: relative;
    overflow: hidden;
    -webkit-tap-highlight-color: transparent;
  }
  /* iOS tinted buttons: the colour at 15% behind a label in that colour */
  .btn.again {
    color: var(--bad);
    background: color-mix(in oklab, var(--bad) 15%, transparent);
  }
  /* neutral fill so it doesn't fight the red-tinted card (an accent tint reads lavender-gray here) */
  .btn.ai {
    color: var(--accent);
    background: rgb(255 255 255 / 0.9);
    box-shadow: 0 0 0 0.5px rgb(0 0 0 / 0.06);
  }
  :global([data-theme='dark']) .btn.ai {
    background: rgb(255 255 255 / 0.12);
    box-shadow: none;
  }
  .btn::after {
    content: '';
    position: absolute;
    inset: 0;
    background: currentColor;
    opacity: 0;
    transition: opacity var(--dur-press, 0.12s) var(--ease-out);
    pointer-events: none;
  }
  .btn:active:not(:disabled)::after {
    opacity: 0.12;
  }
  .btn:disabled {
    opacity: 0.6;
  }
</style>
