<!--
  Control-Center toggle tile.
    <Tile icon="moon" title="Keep Awake" subtitle="Until 11 PM" on={awake} onclick={toggle} />
    <Tile icon="lock" label="Lock" shape="circle" onclick={lock} />
  shape: 'wide' (icon chip + text, default) · 'square' (icon over text) · 'circle' (icon only).
  `busy` shows a spinner in place of the icon while a request is in flight.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Pressable from './Pressable.svelte';
  import Icon from './Icon.svelte';
  import Spinner from './Spinner.svelte';
  import type { IconName } from './icons';
  import type { HapticKind } from '$lib/core/haptics';

  interface Props {
    icon: IconName;
    title?: string;
    subtitle?: string;
    on?: boolean;
    shape?: 'wide' | 'square' | 'circle';
    /** colour of the on-state chip (semantic) */
    tint?: 'accent' | 'good' | 'warn' | 'bad' | 'cool';
    busy?: boolean;
    disabled?: boolean;
    /** accessible name (defaults to title) */
    label?: string;
    haptic?: HapticKind | false;
    to?: string;
    onclick?: (e: MouseEvent | KeyboardEvent) => void;
    onlongpress?: (e: PointerEvent) => void;
    /** toggles expose aria-pressed; plain buttons (lock, sleep) don't */
    toggle?: boolean;
    class?: string;
    children?: Snippet;
  }

  let {
    icon,
    title,
    subtitle,
    on = false,
    shape = 'wide',
    tint = 'accent',
    busy = false,
    disabled = false,
    label,
    haptic = 'select',
    to,
    onclick,
    onlongpress,
    toggle = true,
    class: cls = '',
    children,
  }: Props = $props();
</script>

<Pressable
  class="ao-tile tile {shape} tint-{tint} {cls}"
  {onclick}
  {onlongpress}
  {to}
  {disabled}
  {haptic}
  label={label ?? title}
  pressed={toggle ? on : undefined}
>
  <span class="chip" class:on>
    {#if busy}<Spinner size={18} />{:else}<Icon name={icon} size={shape === 'circle' ? 24 : 20} stroke={2} />{/if}
  </span>
  {#if shape !== 'circle' && title}
    <span class="text">
      <span class="title">{title}</span>
      {#if subtitle}<span class="sub num">{subtitle}</span>{/if}
    </span>
  {/if}
  {#if children}{@render children()}{/if}
</Pressable>

{#if shape === 'circle' && title}
  <span class="circle-cap" aria-hidden="true">{title}</span>
{/if}

<style>
  :global(.ao-tile) {
    --chip-on: var(--accent);
    --chip-on-fg: var(--on-accent);
    background: var(--surface);
    border-radius: var(--r-card);
    box-shadow: var(--shadow-card);
    min-height: var(--tile-h);
    display: flex !important;
    align-items: center;
    gap: 10px;
    padding: 12px;
    color: var(--label);
    overflow: hidden;
  }
  :global(.ao-tile.tint-good) { --chip-on: var(--good); --chip-on-fg: oklch(0.2 0.03 150); }
  :global(.ao-tile.tint-warn) { --chip-on: var(--warn); --chip-on-fg: oklch(0.22 0.04 70); }
  :global(.ao-tile.tint-bad) { --chip-on: var(--bad); --chip-on-fg: oklch(0.99 0 0); }
  :global(.ao-tile.tint-cool) { --chip-on: var(--cool); --chip-on-fg: oklch(0.2 0.03 230); }
  :global(.ao-tile.square) {
    flex-direction: column;
    align-items: flex-start !important;
    justify-content: space-between;
    aspect-ratio: 1;
    min-height: 0;
    padding: 14px;
  }
  :global(.ao-tile.circle) {
    width: var(--tile-h);
    height: var(--tile-h);
    min-height: 0;
    border-radius: 50%;
    padding: 0;
    justify-content: center;
    background: var(--fill);
    box-shadow: none;
  }
  .chip {
    flex-shrink: 0;
    width: 40px;
    height: 40px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--fill);
    color: var(--label);
    transition:
      background-color var(--dur-ui) var(--ease-out),
      color var(--dur-ui) var(--ease-out),
      transform var(--dur-spring-bouncy) var(--spring-bouncy);
  }
  .chip.on {
    background: var(--chip-on);
    color: var(--chip-on-fg);
  }
  :global(.ao-tile.circle) .chip {
    width: 100%;
    height: 100%;
    background: transparent;
  }
  :global(.ao-tile.circle) .chip.on {
    background: var(--chip-on);
  }
  :global(.ao-tile[data-pressed]) .chip {
    transform: scale(0.94);
  }
  .text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .title {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    line-height: 1.25;
    letter-spacing: -0.01em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sub {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .circle-cap {
    display: block;
    margin-top: 6px;
    text-align: center;
    font-size: var(--fs-caption1);
    color: var(--label-2);
  }
</style>
