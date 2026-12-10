<!--
  Run detail sheet: outcome, why it ran, how long it took, and each step's result.
-->
<script lang="ts">
  import type { ActionSpec } from '$lib/types/core';
  import type { ActionStep, RunResult } from '$lib/types/extras';
  import Sheet from '$lib/ui/Sheet.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { ago } from '$lib/core/format';
  import { metaFor, stepTitle } from './catalog';
  import { reasonText } from './triggers';

  interface Props {
    open?: boolean;
    name: string;
    result: RunResult | null;
    /** configured steps (used for nicer titles when the result only has ids) */
    steps?: ActionStep[];
    specs?: ActionSpec[];
    onrunagain?: () => void;
  }
  let { open = $bindable(false), name, result, steps = [], specs = [], onrunagain }: Props = $props();

  const dur = (ms: number) => (ms < 1000 ? `${Math.max(1, Math.round(ms))} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`);
  const titleFor = (i: number, id: string) => (steps[i]?.action === id ? stepTitle(steps[i], specs) : metaFor(id, specs).title);
  const failed = $derived(result?.steps.filter((s) => !s.ok).length ?? 0);
</script>

<Sheet bind:open title="Last Run" subtitle={name} detents={['medium', 'large']} closeButton class="ao-form-sheet">
  {#if result}
    <div class="hero" class:bad={!result.ok}>
      <span class="badge"><Icon name={result.ok ? 'check' : 'close'} size={26} stroke={2.8} /></span>
      <div class="ht">
        <span class="h">{result.ok ? 'Succeeded' : failed === 1 ? '1 step failed' : `${failed} steps failed`}</span>
        <span class="s num">{ago(result.ts)} · took {dur(result.duration_ms)}</span>
      </div>
    </div>
    <p class="why"><Icon name="bolt" size={14} stroke={2.2} /> {reasonText(result.reason)}</p>
    <ol class="list surface">
      {#each result.steps as s, i (i)}
        {@const m = metaFor(s.action, specs)}
        <li class:fail={!s.ok}>
          <span class="st"><Icon name={s.ok ? 'check-circle' : 'error'} size={20} stroke={2} /></span>
          <span class="txt">
            <span class="t">{titleFor(i, s.action)}</span>
            {#if s.error}<span class="e">{s.error}</span>{:else if !s.ok}<span class="e">Didn’t complete</span>{/if}
          </span>
          <span class="ic"><Icon name={m.icon} size={16} stroke={2} /></span>
        </li>
      {:else}
        <li><span class="txt"><span class="t">No steps ran</span></span></li>
      {/each}
    </ol>
    {#if onrunagain}
      <div class="again"><Button variant="tinted" icon="play" full onclick={onrunagain}>Run Again</Button></div>
    {/if}
  {:else}
    <p class="why">It hasn’t run yet.</p>
  {/if}
</Sheet>

<style>
  .hero {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    padding: var(--sp-2) 0 var(--sp-4);
  }
  .badge {
    width: 52px;
    height: 52px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--good-bg);
    color: var(--good);
    flex-shrink: 0;
  }
  .bad .badge {
    background: var(--bad-bg);
    color: var(--bad);
  }
  .ht {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .h {
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    letter-spacing: -0.015em;
  }
  .s {
    font-size: var(--fs-subhead);
    color: var(--label-3);
  }
  .why {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin: 0 0 var(--sp-4);
    font-size: var(--fs-subhead);
    color: var(--label-2);
    text-wrap: pretty;
  }
  .why :global(svg) {
    color: var(--label-3);
    margin-top: 3px;
    flex-shrink: 0;
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    overflow: hidden;
  }
  li {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 52px;
    padding: var(--sp-2) var(--sp-4);
  }
  li + li {
    box-shadow: inset 0 0.5px 0 var(--separator);
  }
  .st {
    color: var(--good);
    display: inline-grid;
    flex-shrink: 0;
  }
  .fail .st {
    color: var(--bad);
  }
  .txt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .t {
    font-size: var(--fs-body);
  }
  .e {
    font-size: var(--fs-footnote);
    color: var(--bad);
    text-wrap: pretty;
  }
  .ic {
    color: var(--label-4);
    display: inline-grid;
  }
  .again {
    margin: var(--sp-5) 0 var(--sp-4);
  }
</style>
