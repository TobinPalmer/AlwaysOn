<!--
  Undo pill with a draining ring: shown for 10 s after a reversible action ran.
  Used by ProposalCard, PlanCard and Message.

    <UndoPill left={msLeft} busy={undoing} onclick={undo} />
-->
<script lang="ts" module>
  /** how long a reversible action can be undone */
  export const UNDO_MS = 10_000;
</script>

<script lang="ts">
  import Spinner from '$lib/ui/Spinner.svelte';

  interface Props {
    /** milliseconds left in the undo window */
    left: number;
    busy?: boolean;
    label?: string;
    onclick: () => void;
  }
  let { left, busy = false, label = 'Undo', onclick }: Props = $props();
</script>

<button class="ao-undo" {onclick} disabled={busy} aria-label="{label}, {Math.ceil(left / 1000)} seconds left">
  <span class="ao-undo-ring" aria-hidden="true">
    {#if busy}
      <Spinner size={14} />
    {:else}
      <svg viewBox="0 0 20 20" width="20" height="20">
        <circle cx="10" cy="10" r="8" class="trk" />
        <circle cx="10" cy="10" r="8" class="run" style="stroke-dashoffset:{(50.27 * (1 - left / UNDO_MS)).toFixed(2)}" />
      </svg>
      <span class="ao-undo-n">{Math.ceil(left / 1000)}</span>
    {/if}
  </span>
  {label}
</button>

<style>
  .ao-undo {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 12px 0 6px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    animation: ao-rise-in var(--dur-spring-bouncy) var(--spring-bouncy) both;
    transition: transform var(--dur-press) var(--ease-out);
  }
  .ao-undo::before {
    content: '';
    position: absolute;
    inset: -6px -2px;
  }
  .ao-undo:active {
    transform: scale(0.94);
  }
  .ao-undo:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  .ao-undo-ring {
    position: relative;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
  }
  .ao-undo-ring svg {
    width: 22px;
    height: 22px;
    transform: rotate(-90deg);
  }
  .ao-undo-ring circle {
    fill: none;
    stroke-width: 2;
  }
  .trk {
    stroke: color-mix(in oklch, var(--accent) 22%, transparent);
  }
  .run {
    stroke: var(--accent);
    stroke-linecap: round;
    stroke-dasharray: 50.27;
    /* the clock ticks every 500 ms; a linear transition makes the drain continuous */
    transition: stroke-dashoffset 0.5s linear;
  }
  .ao-undo-n {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    font-size: 10px;
    font-weight: var(--w-bold);
    font-variant-numeric: tabular-nums;
  }
  /* reduce-motion: the ring steps instead of draining */
  :global([data-motion='reduce']) .run {
    transition: none;
  }
  :global([data-motion='reduce']) .ao-undo {
    animation: none;
  }
</style>
