<!--
  Streamed tool progress for an assistant turn ("Reading sensors ✓ · Checking miner ✓ · Comparing fan
  modes…"). While the agent works each step rises in with a spinner that turns into a check; once the
  reply text starts (`collapsed`) it folds into one line ("Checked sensors, miner and fans") that can be
  tapped open again. With no steps yet it shows a quiet thinking state. Static under reduce-motion.

    <Steps steps={m.steps} collapsed={!!shown} />
-->
<script lang="ts" module>
  /** "Reading sensors" → "sensors", "Checking the miner" → "miner", "Comparing fan modes" → "fan modes" */
  export function stepNoun(label: string): string {
    const s = label
      .replace(/[.…]+$/, '')
      .replace(/^(\w+ing|Looked at|Checked|Read)\s+/i, '')
      .replace(/^(the|your|my|current)\s+/i, '')
      .trim();
    return s ? s[0].toLowerCase() + s.slice(1) : label.toLowerCase();
  }

  const list = (xs: string[]) => {
    try {
      return new Intl.ListFormat('en', { style: 'long', type: 'conjunction' }).format(xs);
    } catch {
      return xs.join(', ');
    }
  };

  export function stepSummary(steps: { label: string; state: string }[]): string {
    const done = steps.filter((s) => s.state !== 'error').map((s) => stepNoun(s.label));
    const failed = steps.filter((s) => s.state === 'error').length;
    const uniq = [...new Set(done)].slice(0, 4);
    const more = new Set(done).size - uniq.length;
    let t = uniq.length ? `Checked ${list(more > 0 ? [...uniq, `${more} more`] : uniq)}` : '';
    if (failed) t += `${t ? ' · ' : ''}${failed} couldn’t be read`;
    return t || 'Done';
  }
</script>

<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import type { Step } from './store.svelte.js';

  interface Props {
    steps?: Step[];
    /** reply text has started: fold into a one-line summary */
    collapsed?: boolean;
    /** command mode: "Working on it" instead of "Thinking" */
    command?: boolean;
  }
  let { steps = [], collapsed = false, command = false }: Props = $props();

  let open = $state(false);
  const summary = $derived(stepSummary(steps));
  const running = $derived(steps.find((s) => s.state === 'running'));
  const failed = $derived(steps.some((s) => s.state === 'error'));
</script>

{#if !steps.length}
  <div class="thinking" role="status" aria-label={command ? 'Working on it' : 'Thinking'}>
    <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
    <span class="tl">{command ? 'Working on it' : 'Thinking'}</span>
  </div>
{:else if collapsed && !open}
  <button class="summary" onclick={() => { haptic('tick'); open = true; }} aria-expanded="false" aria-label="{summary}. Show steps">
    <span class="sico" class:bad={failed}><Icon name={failed ? 'warning' : 'check-circle'} size={14} stroke={2.2} /></span>
    <span class="stxt">{summary}</span>
    <Icon name="chevron-down" size={13} stroke={2.4} />
  </button>
{:else}
  <ol class="steps" class:folded={collapsed} aria-label="Steps" aria-live="polite">
    {#each steps as s (s.id)}
      <li class="step" data-state={s.state}>
        <span class="mark" aria-hidden="true">
          {#if s.state === 'running'}
            <span class="spin"></span>
          {:else if s.state === 'done'}
            <svg viewBox="0 0 16 16" width="16" height="16"><circle cx="8" cy="8" r="8" class="disc" /><path class="tick" d="m4.6 8.3 2.2 2.2 4.6-4.8" /></svg>
          {:else}
            <Icon name="error" size={16} stroke={2.2} />
          {/if}
        </span>
        <span class="lbl">{s.label}{s.state === 'running' ? '…' : ''}</span>
        <span class="sr">{s.state === 'done' ? 'done' : s.state === 'running' ? 'in progress' : 'failed'}</span>
      </li>
    {/each}
    {#if collapsed}
      <li class="hide">
        <button onclick={() => { haptic('tick'); open = false; }} aria-expanded="true">Hide steps <Icon name="chevron-up" size={12} stroke={2.4} /></button>
      </li>
    {/if}
  </ol>
  {#if running && !collapsed}<span class="sr" role="status">{running.label}</span>{/if}
{/if}

<style>
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }

  /* -------- thinking (no steps) -------- */
  .thinking {
    display: flex;
    align-items: center;
    gap: 9px;
    height: 28px;
    color: var(--label-3);
    font-size: var(--fs-subhead);
  }
  .dots {
    display: inline-flex;
    gap: 4px;
  }
  .dots i {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--label-3);
    animation: hop 1.2s var(--ease-in-out) infinite;
  }
  .dots i:nth-child(2) {
    animation-delay: 0.15s;
  }
  .dots i:nth-child(3) {
    animation-delay: 0.3s;
  }
  @keyframes hop {
    0%,
    60%,
    100% {
      transform: translateY(0);
      opacity: 0.45;
    }
    30% {
      transform: translateY(-4px);
      opacity: 1;
    }
  }

  /* -------- live steps -------- */
  .steps {
    list-style: none;
    margin: 0;
    padding: 2px 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .step {
    display: flex;
    align-items: center;
    gap: 9px;
    min-height: 26px;
    color: var(--label-2);
    font-size: var(--fs-subhead);
    animation: ao-rise-in var(--dur-spring-smooth) var(--spring-smooth) both;
  }
  .step[data-state='running'] {
    color: var(--label);
  }
  .step[data-state='error'] {
    color: var(--bad);
  }
  .mark {
    flex: none;
    display: grid;
    place-items: center;
    width: 16px;
    height: 16px;
  }
  .spin {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    border: 2px solid var(--fill);
    border-top-color: var(--accent);
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .disc {
    fill: var(--good);
    transform-origin: 8px 8px;
    animation: pop var(--dur-spring-bouncy) var(--spring-bouncy) both;
  }
  .tick {
    fill: none;
    stroke: #fff;
    stroke-width: 1.9;
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-dasharray: 12;
    stroke-dashoffset: 12;
    animation: draw 0.32s 0.12s var(--ease-out) forwards;
  }
  @keyframes pop {
    from {
      transform: scale(0.4);
      opacity: 0;
    }
    to {
      transform: scale(1);
      opacity: 1;
    }
  }
  @keyframes draw {
    to {
      stroke-dashoffset: 0;
    }
  }
  .lbl {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .steps.folded .step {
    animation: none;
  }
  .hide button {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 44px;
    margin: -8px 0 -10px;
    padding: 0 0 0 25px;
    color: var(--label-3);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }

  /* -------- collapsed summary -------- */
  .summary {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    max-width: 100%;
    min-height: 44px;
    margin: -8px 0 -6px;
    color: var(--label-3);
    font-size: var(--fs-footnote);
    font-weight: var(--w-medium, 500);
    text-align: left;
    animation: ao-fade-in var(--dur-ui) var(--ease-out) both;
  }
  .sico {
    display: grid;
    color: var(--good);
  }
  .sico.bad {
    color: var(--warn);
  }
  .stxt {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .summary:hover,
  .summary:focus-visible,
  .hide button:hover,
  .hide button:focus-visible {
    color: var(--label);
  }

  :global([data-motion='reduce']) .dots i,
  :global([data-motion='reduce']) .step,
  :global([data-motion='reduce']) .disc,
  :global([data-motion='reduce']) .summary {
    animation: none;
  }
  :global([data-motion='reduce']) .dots i {
    opacity: 0.6;
  }
  :global([data-motion='reduce']) .tick {
    animation: none;
    stroke-dashoffset: 0;
  }
  :global([data-motion='reduce']) .spin {
    animation-duration: 2.4s;
  }
</style>
