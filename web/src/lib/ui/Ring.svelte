<!--
  Ring gauge (Activity-ring style). value 0..1. Colour follows thresholds unless `color` is set.
  <Ring value={cpu / 100} warn={0.7} bad={0.9} size={64}>{cpu}%</Ring>
-->
<script lang="ts">
  import type { Snippet } from 'svelte';

  interface Props {
    value: number | null | undefined;
    size?: number;
    stroke?: number;
    /** CSS colour; default: good/warn/bad by thresholds */
    color?: string;
    warn?: number;
    bad?: number;
    /** sweep in degrees (360 = full ring, 270 = gauge with gap at the bottom) */
    sweep?: number;
    label?: string;
    children?: Snippet;
  }
  let { value, size = 64, stroke = 7, color, warn = 0.75, bad = 0.9, sweep = 360, label, children }: Props = $props();

  const v = $derived(Math.max(0, Math.min(1, value ?? 0)));
  const r = $derived((size - stroke) / 2);
  const circ = $derived(2 * Math.PI * r);
  const arc = $derived((circ * sweep) / 360);
  const rot = $derived(sweep === 360 ? -90 : 90 + (360 - sweep) / 2);
  const tone = $derived(color ?? (v >= bad ? 'var(--bad)' : v >= warn ? 'var(--warn)' : 'var(--good)'));
</script>

<div
  class="ring"
  style="width:{size}px;height:{size}px"
  role="meter"
  aria-label={label}
  aria-valuemin={0}
  aria-valuemax={100}
  aria-valuenow={value == null ? undefined : Math.round(v * 100)}
>
  <svg width={size} height={size} viewBox="0 0 {size} {size}" aria-hidden="true">
    <g transform="rotate({rot} {size / 2} {size / 2})">
      <circle
        cx={size / 2}
        cy={size / 2}
        {r}
        fill="none"
        stroke="var(--track)"
        stroke-width={stroke}
        stroke-linecap="round"
        stroke-dasharray="{arc} {circ}"
      />
      <circle
        class="val"
        cx={size / 2}
        cy={size / 2}
        {r}
        fill="none"
        stroke={tone}
        stroke-width={stroke}
        stroke-linecap="round"
        stroke-dasharray="{arc} {circ}"
        stroke-dashoffset={arc * (1 - v) + (v === 0 ? 0.001 : 0)}
        opacity={value == null ? 0 : 1}
      />
    </g>
  </svg>
  {#if children}<div class="center">{@render children()}</div>{/if}
</div>

<style>
  .ring {
    position: relative;
    flex-shrink: 0;
  }
  svg {
    display: block;
    overflow: visible;
  }
  .val {
    transition:
      stroke-dashoffset 700ms var(--ease-out),
      stroke 400ms var(--ease-out),
      opacity 300ms var(--ease-out);
  }
  :global([data-motion='reduce']) .val {
    transition: none;
  }
  .center {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    text-align: center;
  }
</style>
