<!-- Launch progress: Launching → Connecting → First share → Mining. -->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';

  interface Props {
    step: number;
    pool?: string;
    /** seconds since the launch began — shown after the caption ("Connecting to … · 12 s") */
    elapsed?: number | null;
  }
  let { step, pool, elapsed = null }: Props = $props();
  const STEPS = ['Launch', 'Connect', 'First Share', 'Mining'];
  const detail = $derived(
    [
      'Starting BzMiner',
      pool ? `Connecting to ${pool}` : 'Connecting to the pool',
      'Waiting for the first accepted share',
      'Hashing',
    ][Math.min(3, step)],
  );
</script>

<div class="stepper" role="progressbar" aria-valuemin={0} aria-valuemax={3} aria-valuenow={step} aria-valuetext={detail}>
  <ol>
    {#each STEPS as s, i}
      <li class:done={i < step} class:cur={i === step}>
        <span class="dot">
          {#if i < step}<Icon name="check" size={11} stroke={3} />{/if}
        </span>
        <span class="lbl">{s}</span>
      </li>
    {/each}
  </ol>
  <p class="detail">{detail}…{#if elapsed != null}<span class="el num"> · {elapsed} s</span>{/if}</p>
</div>

<style>
  .stepper {
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 100%;
  }
  ol {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(4, 1fr);
  }
  li {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }
  /* connector line to the previous step */
  li + li::before {
    content: '';
    position: absolute;
    top: 8px;
    right: 50%;
    width: 100%;
    height: 2px;
    background: var(--fill-2);
    transition: background-color 300ms var(--ease-out);
  }
  li.done + li::before {
    background: var(--accent);
  }
  .dot {
    position: relative;
    z-index: 1;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--fill-2);
    color: var(--on-accent);
    transition:
      background-color 300ms var(--ease-out),
      transform 300ms var(--ease-out);
  }
  .done .dot {
    background: var(--accent);
  }
  .cur .dot {
    background: var(--accent);
    box-shadow: 0 0 0 4px var(--accent-soft);
    animation: pulse 1.2s ease-in-out infinite;
  }
  :global([data-motion='reduce']) .cur .dot {
    animation: none;
  }
  .lbl {
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    text-align: center;
  }
  .done .lbl,
  .cur .lbl {
    color: var(--label);
  }
  .detail {
    margin: 0;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  @keyframes pulse {
    50% {
      transform: scale(1.15);
    }
  }
</style>
