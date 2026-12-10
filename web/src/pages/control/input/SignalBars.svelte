<!--
  Cellular-style signal bars for the input link's latency (no such glyph in the icon set, so it's drawn
  inline). `level` 0–4 lit bars; `busy` sweeps the bars while connecting.

  <SignalBars level={3} tone="good" />
-->
<script lang="ts">
  interface Props {
    level: number;
    tone?: 'good' | 'warn' | 'bad' | 'idle';
    busy?: boolean;
    size?: number;
  }
  let { level, tone = 'good', busy = false, size = 16 }: Props = $props();
  const BARS = [0, 1, 2, 3];
</script>

<svg class="bars {tone}" class:busy width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
  {#each BARS as i (i)}
    <rect class:on={i < level} x={1 + i * 3.75} y={15 - (3 + i * 3.5)} width="2.7" height={3 + i * 3.5} rx="0.9" style:--i={i} />
  {/each}
</svg>

<style>
  .bars {
    flex: none;
    display: block;
  }
  rect {
    fill: var(--label-3);
    opacity: 0.45;
    transition:
      fill var(--dur-ui) var(--ease-out),
      opacity var(--dur-ui) var(--ease-out);
  }
  rect.on {
    opacity: 1;
  }
  .good rect.on {
    fill: var(--good);
  }
  .warn rect.on {
    fill: var(--warn);
  }
  .bad rect.on {
    fill: var(--bad);
  }
  .idle rect.on {
    fill: var(--label-2);
  }
  .busy rect {
    animation: sweep 1.2s var(--ease-in-out) infinite;
    animation-delay: calc(var(--i) * 150ms);
  }
  @keyframes sweep {
    0%,
    100% {
      opacity: 0.3;
    }
    40% {
      opacity: 1;
      fill: var(--label-2);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .busy rect {
      animation: none;
    }
  }
  :global([data-motion='reduce']) .busy rect {
    animation: none;
  }
</style>
