<!--
  AI Log Doctor body: streams the diagnosis (Markdown, typewriter) and shows the proposed fixes
  as confirmable chips (ProposalChips → runProposed → POST /ai/actions/confirm). Reusable:

    <LogDoctor auto />                                   fetches the tail of /miner/log itself
    <LogDoctor auto compact getLines={() => lines} />    diagnose specific lines (Log page filters)
    <LogDoctor bind:this={doc} />  …  doc.run()          run on demand

  `compact` drops the min-height and uses footnote-size text (for the failed hero / cards).
  `onresult` fires after a successful run with the full text + proposals (e.g. to cache a headline).
  Aborts the request when unmounted.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Button from '$lib/ui/Button.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import ProposalChips from '$lib/ui/ProposalChips.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { md } from '$lib/core/md';
  import { Typewriter } from '$lib/core/typewriter.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { ProposedAction } from '$lib/core/ai';
  import { runLogDoctor, type DoctorResult } from './doctor';

  interface Props {
    /** run as soon as it mounts */
    auto?: boolean;
    compact?: boolean;
    /** lines to diagnose (evaluated on each run); default: the doctor fetches /miner/log */
    getLines?: () => string[] | undefined;
    onresult?: (r: DoctorResult) => void;
    /** fired when a run starts with the number of lines read (when known) */
    onstart?: (lines: number | null) => void;
    class?: string;
  }
  let { auto = false, compact = false, getLines, onresult, onstart, class: cls = '' }: Props = $props();

  const tw = new Typewriter();
  let phase = $state<'idle' | 'run' | 'done' | 'err'>('idle');
  let err = $state<string | null>(null);
  let fixes = $state<ProposedAction[]>([]);
  let fixStatus = $state<Record<string, 'run' | 'ok' | 'err'>>({});
  let ctl: AbortController | null = null;

  export async function run() {
    ctl?.abort();
    const c = (ctl = new AbortController());
    tw.reset();
    err = null;
    fixes = [];
    fixStatus = {};
    phase = 'run';
    const lines = getLines?.();
    onstart?.(lines ? lines.length : null);
    try {
      const r = await runLogDoctor(c.signal, { onText: (t) => tw.push(t), onActions: (a) => (fixes = a) }, { lines });
      if (r.aborted || c.signal.aborted) return;
      tw.end();
      phase = 'done';
      haptic(r.actions.length ? 'warning' : 'success');
      onresult?.(r);
    } catch (e) {
      if (c.signal.aborted) return;
      tw.end();
      err = (e as Error).message || 'The Log Doctor ran into a problem';
      phase = 'err';
      haptic('error');
    }
  }
  export function cancel() {
    ctl?.abort();
    ctl = null;
  }

  $effect(() => {
    if (auto) untrack(run);
    return cancel;
  });

  const showFixes = $derived(fixes.length > 0 && (tw.done || phase === 'done'));
</script>

<div class="doc {cls}" class:compact aria-busy={phase === 'run'}>
  {#if phase === 'err'}
    <EmptyState compact icon="warning" tone="bad" title="Diagnosis Failed" body={err ?? undefined}>
      {#snippet action()}<Button variant="tinted" size="sm" icon="refresh" onclick={run}>Try Again</Button>{/snippet}
    </EmptyState>
  {:else if phase === 'run' && !tw.shown}
    <div class="thinking" role="status">
      <span class="pulse"><Icon name="sparkle" size={compact ? 15 : 17} stroke={2.2} /></span>
      <span>Reading the log…</span>
    </div>
    <div class="sk"><Skeleton lines={compact ? 2 : 4} /></div>
  {:else if tw.shown}
    <div class="md" aria-live="polite">
      <!-- eslint-disable-next-line svelte/no-at-html-tags -->
      {@html md(tw.shown)}{#if !tw.done}<span class="caret"></span>{/if}
    </div>
    {#if showFixes}
      <div class="fixes">
        <div class="fixlbl">Suggested Fixes</div>
        <ProposalChips
          actions={fixes}
          bind:status={fixStatus}
          onran={(a) => toast.success(`${a.title} — done`)}
          onerror={(a, m) => toast.error(`${a.title}: ${m}`)}
        />
      </div>
    {/if}
    {#if phase === 'done' && !compact}
      <div class="again">
        <Button variant="gray" size="sm" icon="refresh" onclick={run}>Run Again</Button>
      </div>
    {/if}
  {/if}
</div>

<style>
  .doc {
    min-height: 200px;
    padding: 0 var(--sp-1) var(--sp-5);
  }
  .doc.compact {
    min-height: 0;
    padding: 0;
  }
  .thinking {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    color: var(--label-2);
    font-size: var(--fs-subhead);
    font-weight: var(--w-medium, 500);
    padding: var(--sp-3) 0 var(--sp-3);
  }
  .pulse {
    display: inline-grid;
    color: var(--accent);
    animation: pulse 1.4s var(--ease-in-out, ease-in-out) infinite;
  }
  @keyframes pulse {
    50% {
      opacity: 0.35;
      transform: scale(0.88);
    }
  }
  .sk {
    padding-top: var(--sp-1);
  }
  .md {
    font-size: var(--fs-body);
    line-height: 1.45;
    color: var(--label);
  }
  .compact .md {
    font-size: var(--fs-subhead);
  }
  .md :global(p) {
    margin: 0 0 0.7em;
  }
  .md :global(ul) {
    margin: 0 0 0.7em;
    padding-left: 1.2em;
  }
  .md :global(li) {
    margin-bottom: 0.35em;
  }
  .md :global(strong) {
    font-weight: var(--w-semibold);
  }
  .md :global(code) {
    font-family: var(--font-mono);
    font-size: 0.88em;
    padding: 1px 4px;
    border-radius: 4px;
    background: var(--fill-3);
  }
  .caret {
    display: inline-block;
    width: 2px;
    height: 1em;
    vertical-align: -2px;
    background: var(--accent);
    margin-left: 1px;
    animation: blink 1s steps(2) infinite;
  }
  @keyframes blink {
    50% {
      opacity: 0;
    }
  }
  .fixes {
    margin-top: var(--sp-2);
    animation: ao-rise-in 320ms var(--ease-out) both;
  }
  .fixlbl {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .fixes :global(.pc) {
    margin-top: var(--sp-2);
  }
  .again {
    margin-top: var(--sp-4);
  }
  :global([data-motion='reduce']) .caret,
  :global([data-motion='reduce']) .pulse {
    animation: none;
  }
</style>
