<!--
  Run history in the editor: the last 10 runs as status dots plus rows; tapping one opens RunDetail.
  GET /automations/{id}/runs?limit=10 → { runs: RunResult[] } (falls back to last_result).
-->
<script lang="ts">
  import type { ActionSpec } from '$lib/types/core';
  import type { Automation, AutomationInput, RunResult } from '$lib/types/extras';
  import { fade } from 'svelte/transition';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import { api } from '$lib/core/api';
  import { since as ago } from './failure';
  import { haptic } from '$lib/core/haptics';
  import RunDetail from './RunDetail.svelte';
  import { friendlyError } from './editor-checks';
  import { dur } from './editor-motion';

  interface Props {
    automation: Automation;
    specs?: ActionSpec[];
    /** bump to reload (after Run Now finishes) */
    version?: number;
    onrunagain?: () => void;
    /** RunDetail's one-tap fix: applied to the draft by the editor */
    onfix?: (input: Partial<AutomationInput>) => void | Promise<void>;
  }
  let { automation, specs = [], version = 0, onrunagain, onfix }: Props = $props();

  let runs = $state<RunResult[] | null>(null);
  let failedLoad = $state(false);
  let open = $state(false);
  let picked = $state<RunResult | null>(null);
  let showAll = $state(false);

  $effect(() => {
    const id = automation.id;
    void version;
    const c = new AbortController();
    failedLoad = false;
    api
      .get<{ runs: RunResult[] }>(`/automations/${encodeURIComponent(id)}/runs?limit=10`, { signal: c.signal })
      .then((r) => (runs = (r.runs ?? []).slice(0, 10)))
      .catch(() => {
        if (c.signal.aborted) return;
        failedLoad = true;
        runs = automation.last_result ? [automation.last_result] : [];
      });
    return () => c.abort();
  });

  const list = $derived(runs ?? []);
  const okCount = $derived(list.filter((r) => r.ok).length);
  const rows = $derived(showAll ? list : list.slice(0, 3));

  function pick(r: RunResult) {
    haptic('light');
    picked = r;
    open = true;
  }
  const secs = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`);
</script>

<ListGroup header="History" footer={failedLoad && list.length ? 'Only the last run is available from this PC.' : undefined}>
    {#if runs === null}
      <div class="pad"><Skeleton w="60%" h="14px" /></div>
    {:else if !list.length}
      <p class="empty">Hasn’t run yet. Use Test Run to try the steps now.</p>
    {:else}
      <div class="dots" role="group" aria-label="Last {list.length} runs, {okCount} succeeded">
        {#each [...list].reverse() as r (r.ts)}
          <button class="dot" class:bad={!r.ok} aria-label="{r.ok ? 'Succeeded' : 'Failed'} {ago(r.ts)}" onclick={() => pick(r)} in:fade={{ duration: dur(140) }}>
            <span></span>
          </button>
        {/each}
        <span class="sum">{okCount} of {list.length} succeeded</span>
      </div>
      {#each rows as r (r.ts)}
        <button class="row" onclick={() => pick(r)}>
          <span class="st" class:bad={!r.ok}><Icon name={r.ok ? 'check-circle' : 'warning'} size={18} stroke={2.1} /></span>
          <span class="rt">
            <span class="t1">{r.ok ? 'Succeeded' : 'Failed'} <span class="when">· {ago(r.ts)}</span></span>
            {#if !r.ok}
              <span class="t2">{friendlyError(r.steps.find((s) => !s.ok)?.error ?? 'A step failed')}</span>
            {:else}
              <span class="t2">{r.steps.length} {r.steps.length === 1 ? 'step' : 'steps'} in {secs(r.duration_ms)}</span>
            {/if}
          </span>
          <Icon name="chevron-right" size={16} stroke={2.2} />
        </button>
      {/each}
      {#if list.length > 3}
        <button class="more" onclick={() => (haptic('tick'), (showAll = !showAll))}>{showAll ? 'Show Less' : `Show All ${list.length}`}</button>
      {/if}
    {/if}
</ListGroup>

<RunDetail bind:open name={automation.name} result={picked} steps={automation.actions} {specs} automationId={automation.id} {onrunagain} {onfix} />

<style>
  .pad,
  .empty {
    padding: var(--sp-4);
    margin: 0;
    color: var(--label-3);
    font-size: var(--fs-subhead);
  }
  .dots {
    display: flex;
    align-items: center;
    gap: 2px;
    padding: var(--sp-2) var(--sp-3);
    flex-wrap: wrap;
  }
  .dot {
    display: grid;
    place-items: center;
    width: 26px;
    height: 44px;
    padding: 0;
    border: 0;
    background: none;
    cursor: pointer;
  }
  .dot span {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: var(--good);
  }
  .dot.bad span {
    background: var(--bad);
  }
  .dot:active span {
    transform: scale(0.85);
  }
  .sum {
    margin-left: auto;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    min-height: 56px;
    padding: var(--sp-2) var(--sp-4);
    border: 0;
    background: none;
    font: inherit;
    text-align: left;
    color: var(--label-3);
    box-shadow: inset 0 0.5px 0 var(--separator);
    cursor: pointer;
    position: relative;
    -webkit-tap-highlight-color: transparent;
  }
  .row::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: var(--label);
    opacity: 0;
    transition: opacity var(--dur-press, 0.12s) var(--ease-out);
    pointer-events: none;
  }
  .row:active::after {
    opacity: 0.06;
  }
  .st {
    display: inline-grid;
    color: var(--good);
  }
  .st.bad {
    color: var(--bad);
  }
  .rt {
    flex: 1;
    min-width: 0;
    display: grid;
  }
  .t1 {
    font-size: var(--fs-body);
    color: var(--label);
  }
  .when {
    color: var(--label-3);
  }
  .t2 {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .more {
    width: 100%;
    min-height: 44px;
    border: 0;
    background: none;
    font: inherit;
    font-size: var(--fs-subhead);
    color: var(--accent);
    box-shadow: inset 0 0.5px 0 var(--separator);
    cursor: pointer;
  }
</style>
