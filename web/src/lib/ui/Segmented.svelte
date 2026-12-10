<!--
  Segmented control with a sliding thumb.
  <Segmented bind:value options={[{ value: 'day', label: 'Day' }, ...]} />
-->
<script lang="ts" generics="T extends string | number">
  import { haptic } from '$lib/core/haptics';
  import Pressable from './Pressable.svelte';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons';

  interface Props {
    options: { value: T; label: string; icon?: IconName }[];
    value: T;
    onchange?: (v: T) => void;
    label?: string;
    size?: 'sm' | 'md';
  }
  let { options, value = $bindable(), onchange, label, size = 'md' }: Props = $props();

  const index = $derived(Math.max(0, options.findIndex((o) => o.value === value)));

  function pick(v: T) {
    if (v === value) return;
    value = v;
    onchange?.(v);
  }
</script>

<div class="seg {size}" role="tablist" aria-label={label} style="--n:{options.length}; --i:{index}">
  <span class="thumb" aria-hidden="true"></span>
  {#each options as o (o.value)}
    <Pressable
      class="opt"
      role="tab"
      selected={o.value === value}
      haptic="select"
      feedback="none"
      onclick={() => pick(o.value)}
    >
      <span class="lbl" class:on={o.value === value}>
        {#if o.icon}<Icon name={o.icon} size={16} stroke={2} />{/if}
        {o.label}
      </span>
    </Pressable>
  {/each}
</div>

<style>
  .seg {
    position: relative;
    display: grid;
    grid-template-columns: repeat(var(--n), 1fr);
    padding: 2px;
    border-radius: 10px;
    background: var(--fill-2);
    isolation: isolate;
  }
  .seg.md {
    height: 36px;
  }
  .seg.sm {
    height: 30px;
  }
  .thumb {
    position: absolute;
    z-index: -1;
    top: 2px;
    bottom: 2px;
    left: 2px;
    width: calc((100% - 4px) / var(--n));
    border-radius: 8px;
    background: var(--surface);
    box-shadow:
      0 3px 8px oklch(0 0 0 / 0.12),
      0 0 0 0.5px oklch(0 0 0 / 0.04);
    transform: translateX(calc(var(--i) * 100%));
    transition: transform var(--dur-spring-snappy) var(--spring-snappy);
  }
  :global([data-theme='dark']) .thumb {
    background: oklch(0.42 0.008 var(--hue));
  }
  .seg :global(.opt) {
    display: grid;
    place-items: center;
    height: 100%;
    border-radius: 8px;
    min-width: 0;
    padding: 0 12px;
  }
  .lbl {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    white-space: nowrap;
    transition: color var(--dur-fast) var(--ease-out);
  }
  .sm .lbl {
    font-size: var(--fs-caption1);
  }
  .lbl.on {
    color: var(--label);
  }
  :global(.opt[data-pressed]) .lbl {
    opacity: 0.6;
  }
</style>
