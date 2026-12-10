<!--
  The streamed "What did I miss?" answer: an inset accent quote (not a nested card) with a
  label, a close button, markdown body and, optionally, follow-up chips below it.
--><script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { md } from '$lib/core/md';

  interface Props {
    label: string;
    text: string;
    done: boolean;
    onclose: () => void;
    children?: Snippet;
  }
  let { label, text, done, onclose, children }: Props = $props();
</script>

<blockquote class="sum" aria-live="polite">
  <div class="sum-h">
    <Icon name="sparkle" size={13} stroke={2.2} />
    <span>{label}</span>
    <span class="sp"></span>
    <button class="x" aria-label="Close summary" onclick={onclose}><Icon name="close" size={14} stroke={2.4} /></button>
  </div>
  <div class="sum-t" class:pending={!done}>
    {#if text}{@html md(text)}{:else}<p><span class="caret" aria-hidden="true"></span></p>{/if}
  </div>
  {#if done && children}{@render children()}{/if}
</blockquote>

<style>
  .sum {
    margin: var(--sp-3) 0 0;
    padding: 2px 0 2px var(--sp-3);
    border-left: 3px solid var(--accent);
    animation: ao-fade-in 200ms var(--ease-out);
    pointer-events: auto;
  }
  .sum-h {
    display: flex;
    align-items: center;
    gap: 5px;
    min-height: 24px;
    color: var(--accent);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .sp {
    flex: 1;
  }
  .x {
    position: relative;
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border: 0;
    border-radius: 50%;
    background: var(--fill-3);
    color: var(--label-2);
    cursor: pointer;
  }
  .x::after {
    content: '';
    position: absolute;
    inset: -9px;
  }
  .sum-t {
    margin-top: 4px;
    font-size: var(--fs-subhead);
    line-height: 1.42;
    color: var(--label);
  }
  .sum-t.pending {
    color: var(--label-2);
  }
  .sum-t :global(p),
  .sum-t :global(ul) {
    margin: 0 0 6px;
  }
  .sum-t :global(ul) {
    padding-left: 1.1em;
  }
  .sum-t :global(li + li) {
    margin-top: 3px;
  }
  .sum-t :global(:last-child) {
    margin-bottom: 0;
  }
  .caret {
    display: inline-block;
    width: 2px;
    height: 1em;
    vertical-align: -0.12em;
    border-radius: 1px;
    background: var(--accent);
    animation: ao-pulse 1s ease-in-out infinite;
  }
  @media (prefers-reduced-motion: reduce) {
    .sum,
    .caret {
      animation: none;
    }
  }
  :global([data-motion='reduce']) .sum,
  :global([data-motion='reduce']) .caret {
    animation: none;
  }
</style>
