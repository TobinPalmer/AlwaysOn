<!--
  Launch progress: Launch → Connect → First Share → Mining, with the time each finished step took
  under its label and the current step's own elapsed time in the caption ("Connecting to … · 12 s",
  only once it passes 5 s). The current step's dot carries an indeterminate spinning ring; each step
  that completes while watched draws its checkmark with a light haptic (both still under reduce-motion).
  After 60 s in total a soft "taking longer than usual" note offers the log (`onlog`).
--><script lang="ts">
  import { untrack } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';

  interface Props {
    step: number;
    pool?: string;
    /** seconds since the launch began (drives the clock; the per-step times are derived from it) */
    elapsed?: number | null;
    /** shows a "View Log" link in the slow-start note */
    onlog?: () => void;
  }
  let { step, pool, elapsed = null, onlog }: Props = $props();
  const STEPS = ['Launch', 'Connect', 'First Share', 'Mining'];
  const SLOW_S = 60;
  const detail = $derived(
    [
      'Starting BzMiner',
      pool ? `Connecting to ${pool}` : 'Connecting to the pool',
      'Waiting for the first accepted share',
      'Hashing',
    ][Math.min(3, step)],
  );

  // the second (of `elapsed`) each step began; steps already past when we mounted share the start
  let began = $state<number[]>([]);
  $effect(() => {
    const e = elapsed ?? 0;
    const s = Math.min(3, step);
    // untracked bookkeeping: only record the first time we see a step
    untrack(() => {
      if (began[s] != null) return;
      const next = [...began];
      // steps already past when we mounted stay unknown (no time under them); the step we mount in
      // counts from the launch, later ones from when we saw them begin
      next[s] = began.length || s === 0 ? e : 0;
      next.length = Math.max(next.length, s + 1);
      began = next;
    });
  });
  const stepTime = (i: number) => {
    const a = began[i];
    const b = began[i + 1];
    return a != null && b != null ? Math.max(0, Math.round(b - a)) : null;
  };
  const curElapsed = $derived(elapsed != null && began[Math.min(3, step)] != null ? Math.max(0, Math.round(elapsed - began[Math.min(3, step)])) : null);
  /** the raw clock only appears once a step is visibly slow ("· 1 s" read as noise) */
  const SHOW_ELAPSED_S = 5;

  // steps already done when we mounted show a static check; ones that finish while watched draw it
  const doneAtMount = untrack(() => step);
  let lastStep = untrack(() => step);
  $effect(() => {
    const s = step;
    if (s > lastStep) haptic('light');
    lastStep = s;
  });
  const slow = $derived(elapsed != null && elapsed >= SLOW_S && step < 3);
</script>

<div class="stepper" role="progressbar" aria-valuemin={0} aria-valuemax={3} aria-valuenow={step} aria-valuetext={detail}>
  <ol>
    {#each STEPS as s, i}
      {@const t = i < step ? stepTime(i) : null}
      <li class:done={i < step} class:cur={i === step}>
        <span class="dot">
          {#if i < step}
            <svg class="ck" class:draw={i >= doneAtMount} viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><path d="M2.5 6.4l2.3 2.3 4.7-5" pathLength="1" /></svg>
          {/if}
          {#if i === step && step < 3}<span class="ring" aria-hidden="true"></span>{/if}
        </span>
        <span class="lbl">{s}</span>
        <span class="tm num" aria-hidden={t == null}>{t != null ? `${t} s` : ''}</span>
      </li>
    {/each}
  </ol>
  <p class="detail">{detail}…{#if curElapsed != null && curElapsed > SHOW_ELAPSED_S}<span class="el num">{' · '}{curElapsed} s</span>{/if}</p>
  {#if slow}
    <p class="slow" role="status">
      <Icon name="clock" size={13} />
      <span>Taking longer than usual{step === 1 ? ' — the pool may be slow to answer' : step === 2 ? ' — shares can take a minute on a high difficulty' : ''}.</span>
      {#if onlog}<button class="link" onclick={onlog}>View Log</button>{/if}
    </p>
  {/if}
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
    gap: 4px;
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
    margin-bottom: 2px;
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
  }
  /* indeterminate ring around the current step: a quarter arc orbiting the dot */
  .ring {
    position: absolute;
    inset: -5px;
    border-radius: 50%;
    border: 2px solid transparent;
    border-top-color: var(--accent);
    border-right-color: color-mix(in srgb, var(--accent) 45%, transparent);
    animation: ring-spin 0.9s linear infinite;
  }
  .ck {
    display: block;
    overflow: visible;
  }
  .ck path {
    fill: none;
    stroke: currentColor;
    stroke-width: 2.2;
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-dasharray: 1;
    stroke-dashoffset: 0;
  }
  .ck.draw path {
    animation: ck-draw 360ms 80ms var(--ease-out) backwards;
  }
  .done .dot:has(.ck.draw) {
    animation: pop 360ms var(--ease-out);
  }
  :global([data-motion='reduce']) .ring {
    animation: none;
    border-color: color-mix(in srgb, var(--accent) 55%, transparent);
  }
  :global([data-motion='reduce']) .ck.draw path,
  :global([data-motion='reduce']) .done .dot:has(.ck.draw) {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .ring {
      animation: none;
      border-color: color-mix(in srgb, var(--accent) 55%, transparent);
    }
    .ck.draw path,
    .done .dot:has(.ck.draw) {
      animation: none;
    }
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
  .tm {
    min-height: 1.2em;
    font-size: var(--fs-caption2);
    color: var(--label-3);
  }
  .detail {
    margin: 0;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .el {
    color: var(--label-3);
  }
  .slow {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 4px 6px;
    margin: 2px 0 0;
    padding: 8px 12px;
    border-radius: 12px;
    background: var(--fill-2);
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-align: center;
    text-wrap: balance;
    animation: ao-fade-in 300ms var(--ease-out);
  }
  .slow > :global(svg) {
    flex: none;
    color: var(--label-3);
  }
  .link {
    all: unset;
    cursor: pointer;
    white-space: nowrap;
    color: var(--accent);
    font-weight: var(--w-semibold);
    padding: 12px 2px;
    margin: -12px 0;
  }
  .link:focus-visible {
    outline: 2px solid var(--accent);
    border-radius: 6px;
  }
  @keyframes ring-spin {
    to {
      transform: rotate(360deg);
    }
  }
  @keyframes ck-draw {
    from {
      stroke-dashoffset: 1;
    }
  }
  @keyframes pop {
    50% {
      transform: scale(1.18);
    }
  }
</style>
