<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HapticKind } from '$lib/core/haptics';
  import Pressable from './Pressable.svelte';
  import Icon from './Icon.svelte';
  import Spinner from './Spinner.svelte';
  import type { IconName } from './icons';

  interface Props {
    variant?: 'filled' | 'tinted' | 'gray' | 'plain' | 'destructive';
    size?: 'sm' | 'md' | 'lg';
    icon?: IconName;
    /** icon-only round button (requires `label`) */
    round?: boolean;
    full?: boolean;
    loading?: boolean;
    disabled?: boolean;
    label?: string;
    haptic?: HapticKind | false;
    to?: string;
    onclick?: (e: MouseEvent | KeyboardEvent) => void;
    class?: string;
    children?: Snippet;
  }
  let {
    variant = 'filled',
    size = 'md',
    icon,
    round = false,
    full = false,
    loading = false,
    disabled = false,
    label,
    haptic = 'tick',
    to,
    onclick,
    class: cls = '',
    children,
  }: Props = $props();

  const iconSize = $derived(size === 'sm' ? 17 : size === 'lg' ? 22 : 20);
</script>

<Pressable
  class="btn {variant} {size} {cls}"
  disabled={disabled || loading}
  {label}
  {haptic}
  {to}
  {onclick}
  style={full ? 'width:100%' : ''}
>
  <span class="inner" class:round class:loading>
    {#if icon}<Icon name={icon} size={iconSize} />{/if}
    {#if children && !round}<span class="text">{@render children()}</span>{/if}
  </span>
  {#if loading}<span class="spin"><Spinner size={iconSize} /></span>{/if}
</Pressable>

<style>
  :global(.btn) {
    display: inline-block;
    border-radius: var(--r-pill);
    font-weight: var(--w-semibold);
    text-align: center;
    white-space: nowrap;
  }
  :global(.btn.disabled) {
    opacity: 0.4;
  }
  .inner {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    width: 100%;
    height: 100%;
    transition: opacity var(--dur-fast) var(--ease-out);
  }
  .inner.loading {
    opacity: 0;
  }
  .spin {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: currentColor;
  }
  .spin :global(.spinner) {
    color: currentColor;
  }
  :global(.btn.sm) { height: 32px; padding: 0 14px; font-size: var(--fs-subhead); }
  :global(.btn.md) { height: 44px; padding: 0 20px; font-size: var(--fs-body); }
  :global(.btn.lg) { height: 52px; padding: 0 24px; font-size: var(--fs-body); border-radius: 16px; }
  :global(.btn:has(.round)) { padding: 0; aspect-ratio: 1; }
  :global(.btn.filled) { background: var(--accent); color: var(--on-accent); }
  :global(.btn.tinted) { background: var(--accent-soft); color: var(--accent); }
  :global(.btn.gray) { background: var(--fill-2); color: var(--label); }
  :global(.btn.plain) { color: var(--accent); padding-inline: 8px; }
  :global(.btn.destructive) { background: var(--bad-bg); color: var(--bad); }
</style>
