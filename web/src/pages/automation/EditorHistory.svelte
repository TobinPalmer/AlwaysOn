<!--
  Run history in the editor: the last 10 runs as status dots (5 or more) plus rows; tapping one opens RunDetail.
  Automations: GET /automations/{id}/runs?limit=10 → { runs: RunResult[] } (falls back to last_result).
  Shortcuts (pass `shortcut` instead of `automation`): shortcutRuns(): GET /shortcuts/{id}/runs when the agent has it,
  else this session's runs + last_result.
-->
<script lang="ts">
  import type { ActionSpec } from '$lib/types/core';
  import type { Automation, AutomationInput, RunResult, Shortcut } from '$lib/types/extras';
  import { fade } from 'svelte/transition';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import { api } from '$lib/core/api';
  import { since as ago, stamp } from './failure';
  import { haptic } from '$lib/core/haptics';
  import RunDetail from './RunDetail.svelte';
  import { friendlyError } from './editor-checks';
  import { dur } from './editor-motion';
  import { shortcutRuns } from './shortcut-activity.svelte.js';

  interface Props {
    automation?: Automation;
    /** a shortcut's history instead of an automation's */
    shortcut?: Shortcut;
    specs?: ActionSpec[];
    /** bump to reload (after Run Now finishes) */
    version?: number;
    onrunagain?: () => void;
    /** RunDetail's one-tap fix: applied to the draft by the editor */
    onfix?: (input: Partial<AutomationInput>) => void | Promise<void>;
  }
  let { automation, shortcut, specs = [], version = 0, onrunagain, onfix }: Props = $props();

  /** the dots strip only earns its space once there's a pattern to see */
  const DOTS_MIN = 5;

  const item = $derived<Automation | Shortcut | undefined>(automation ?? shortcut);
  let runs = $state<RunResult[] | null>(null);
  let failedLoad = $state(false);
  let open = $state(false);
  let picked = $state<RunResult | null>(null);
  let showAll = $state(false);

  $effect(() => {
    const it = item;
    if (!it) return;
    const id = it.id;
    const last = it.last_result;
    const isShortcut = !automation;
    void version;
    const c = new AbortController();
    failedLoad = false;
    const load = isShortcut
      ? shortcutRuns({ id, last_result: last }, 10, c.signal).then((r) => {
          failedLoad = !r.complete;
          return r.runs;
        })
      : api.get<{ runs: RunResult[] }>(`/automations/${encodeURIComponent(id)}/runs?limit=10`, { signal: c.signal }).then((r) => (r.runs ?? []).slice(0, 10));
    load
      .then((r) => {
        if (!c.signal.aborted) runs = r;
      })
      .catch(() => {
        if (c.signal.aborted) return;
        failedLoad = true;
        runs = last ? [last] : [];
      });
    return () => c.abort();
  });

  const list = $derived(runs ?? []);
  const okCount = $derived(list.filter((r) => r.ok).length);
  const rows = $derived(showAll ? list : list.slice(0, 3));
  const footer = $derived(failedLoad && list.length ? (list.length > 1 ? 'Older runs aren’t available from this PC.' : 'Only the last run is available from this PC.') : undefined);

  function pick(r: RunResult) {
    haptic('light');
    picked = r;
    open = true;
  }
  const secs = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`);
</script>

<ListGroup header="History" {footer}>
  {#if runs === null}
    <div class="pad"><Skeleton w="60%" h="14px" /></div>
  {:else if !list.length}
    <p class="empty">Hasn’t run yet. Use Test Run to try the steps now.</p>
  {:else}
    {#if list.length >= DOTS_MIN}
      <div class="dots">
        <span class="sum num">{okCount} of {list.length} succeeded</span>
        <!-- newest on the right; on narrow screens the oldest dots clip off the left so every dot keeps a 44×44 target -->
        <div class="strip" role="group" aria-label="Last {list.length} runs, {okCount} succeeded">
          {#each list as r (r.ts)}
            <button type="button" class="dot" class:bad={!r.ok} aria-label="{r.ok ? 'Succeeded' : 'Failed'}, {stamp(r.ts)}" onclick={() => pick(r)} in:fade={{ duration: dur(140) }}>
              <span></span>
            </button>
          {/each}
        </div>
      </div>
    {/if}
    {#each rows as r (r.ts)}
      <button type="button" class="row" onclick={() => pick(r)}>
        <span class="st" class:bad={!r.ok}><Icon name={r.ok ? 'check-circle' : 'warning'} size={18} stroke={2.1} /></span>
        <span class="rt">
          <span class="t1">{r.ok ? 'Succeeded' : 'Failed'} <span class="when">· {ago(r.ts)}</span></span>
          {#if !r.ok}
            <span class="t2">{friendlyError(r.steps.find((s) => !s.ok)?.error ?? 'A step failed')}</span>
          {:else}
            <span class="t2">{r.steps.length} {r.steps.length === 1 ? 'step' : 'steps'} in {secs(r.duration_ms)}</span>
          {/if}
        </span>
        <span class="chev"><Icon name="chevron-right" size={15} stroke={2.25} /></span>
      </button>
    {/each}
    {#if list.length > 3}
      <button type="button" class="more" onclick={() => (haptic('tick'), (showAll = !showAll))}>{showAll ? 'Show Less' : `Show All ${list.length}`}</button>
    {/if}
  {/if}
</ListGroup>

{#if item}
  <RunDetail
    bind:open
    name={item.name}
    result={picked}
    steps={item.actions}
    {specs}
    automationId={automation?.id}
    shortcutId={automation ? undefined : shortcut?.id}
    {onrunagain}
    {onfix}
  />
{/if}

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
    gap: var(--sp-2);
    min-height: 44px;
    padding: 0 var(--sp-2) 0 var(--sp-4);
  }
  .sum {
    flex: none;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .strip {
    flex: 1;
    min-width: 0;
    display: flex;
    /* newest first in the DOM, laid out right to left: overflow (the oldest) clips off the left edge */
    flex-direction: row-reverse;
    overflow: clip;
  }
  .dot {
    flex: 0 0 44px;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
    background: none;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .dot span {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: var(--good);
    transition: transform var(--dur-press, 0.12s) var(--ease-out);
  }
  .dot.bad span {
    background: var(--bad);
  }
  .dot:active span {
    transform: scale(0.8);
  }
  .dot:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -6px;
    border-radius: 50%;
  }
  :global([data-motion='reduce']) .dot span {
    transition: none;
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
    cursor: pointer;
    position: relative;
    -webkit-tap-highlight-color: transparent;
  }
  /* hairline inset to the text, like ListGroup rows (16 padding + 18 icon + 12 gap) */
  .row:not(:first-child)::before,
  .more::before {
    content: '';
    position: absolute;
    top: 0;
    right: 0;
    left: calc(var(--sp-4) + 18px + var(--sp-3));
    height: 0.5px;
    background: var(--separator);
    pointer-events: none;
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
  .chev {
    display: inline-grid;
    color: var(--label-4, var(--label-3));
  }
  .more {
    position: relative;
    width: 100%;
    min-height: 44px;
    border: 0;
    background: none;
    font: inherit;
    font-size: var(--fs-subhead);
    color: var(--accent);
    cursor: pointer;
  }
</style>
