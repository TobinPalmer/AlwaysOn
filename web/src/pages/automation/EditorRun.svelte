<!--
  Inline, per-step progress for a run started from the editor (Test Now / Run Now):
  each step shows waiting → spinner → ✓ / ✕ with the error, then a one-line summary.
-->
<script lang="ts">
  import type { ActionSpec } from '$lib/types/core';
  import Icon from '$lib/ui/Icon.svelte';
  import Spinner from '$lib/ui/Spinner.svelte';
  import { stepTitle } from './catalog';
  import { friendlyError } from './editor-checks';
  import type { EditorRunState } from './editor-run.svelte.js';

  interface Props {
    run: EditorRunState;
    specs: ActionSpec[];
  }
  let { run, specs }: Props = $props();

  const label = $derived(run.kind === 'test' ? 'Test run' : 'Run');
  const failedCount = $derived(run.results.filter((r) => r && !r.ok).length);
  const summary = $derived.by(() => {
    if (run.error) return run.error;
    if (run.running) return run.waiting ? 'Started on the PC. Waiting for the result…' : `Running step ${Math.max(1, run.current + 1)} of ${run.steps.length}…`;
    const r = run.result;
    if (!r) return '';
    const secs = r.duration_ms < 1000 ? `${Math.max(1, Math.round(r.duration_ms / 100) / 10)} s` : `${Math.round(r.duration_ms / 100) / 10} s`;
    if (r.ok) return `${label} finished in ${secs}. Every step worked.`;
    const ran = run.results.filter(Boolean).length;
    const skipped = run.steps.length - ran;
    return `${failedCount} ${failedCount === 1 ? 'step' : 'steps'} failed${skipped > 0 ? `, ${skipped} not run` : ''}.`;
  });
  const tone = $derived(run.error || (run.result && !run.result.ok) ? 'bad' : run.result?.ok ? 'good' : 'neutral');

  function status(i: number): 'pending' | 'running' | 'ok' | 'fail' | 'skipped' {
    const r = run.results[i];
    if (r) return r.ok ? 'ok' : 'fail';
    if (run.running && (run.current === i || (run.waiting && run.current < 0))) return 'running';
    return run.running ? 'pending' : 'skipped';
  }
</script>

<div class="run" aria-live="polite">
  <ol>
    {#each run.steps as s, i (i)}
      {@const st = status(i)}
      {@const r = run.results[i]}
      <li class={st}>
        <span class="st">
          {#if st === 'running'}<Spinner size={16} />
          {:else if st === 'ok'}<Icon name="check-circle" size={18} stroke={2.2} />
          {:else if st === 'fail'}<Icon name="error" size={18} stroke={2.2} />
          {:else}<span class="dot"></span>{/if}
        </span>
        <span class="tx">
          <span class="t">{stepTitle(s, specs)}</span>
          {#if r && !r.ok && r.error}<span class="e">{friendlyError(r.error)}</span>{/if}
          {#if st === 'skipped' && run.result}<span class="e muted">Didn’t run</span>{/if}
        </span>
      </li>
    {/each}
  </ol>
  {#if summary}<p class="sum {tone}">{summary}</p>{/if}
</div>

<style>
  .run {
    padding: var(--sp-1) var(--sp-4) var(--sp-3);
  }
  ol {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
  }
  li {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
    min-height: 36px;
    padding: 7px 0;
    animation: in var(--dur-ui) var(--ease-out) both;
  }
  li + li {
    box-shadow: inset 0 0.5px 0 var(--separator);
  }
  @keyframes in {
    from {
      opacity: 0;
      transform: translateY(calc(4px * var(--dur-move)));
    }
  }
  .st {
    flex: none;
    width: 20px;
    height: 22px;
    display: grid;
    place-items: center;
    color: var(--label-4);
  }
  .ok .st {
    color: var(--good);
  }
  .fail .st {
    color: var(--bad);
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    border: 1.5px solid currentColor;
  }
  .tx {
    display: grid;
    gap: 2px;
    min-width: 0;
    padding-top: 1px;
  }
  .t {
    font-size: var(--fs-subhead);
    color: var(--label);
  }
  .pending .t,
  .skipped .t {
    color: var(--label-3);
  }
  .e {
    font-size: var(--fs-footnote);
    color: var(--bad);
    line-height: 1.3;
  }
  .e.muted {
    color: var(--label-3);
  }
  .sum {
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .sum.good {
    color: var(--good);
  }
  .sum.bad {
    color: var(--bad);
  }
</style>
