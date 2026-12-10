<!--
  Small status pill / count.
    <Badge tone="good">Running</Badge>   <Badge tone="bad" count={3} />   <Badge dot tone="warn" />
    <Badge dot tone="good">Mining</Badge>   (dot + plain status text, no pill)
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  interface Props {
    tone?: 'neutral' | 'accent' | 'good' | 'warn' | 'bad' | 'cool';
    count?: number;
    dot?: boolean;
    /** pulsing dot (live/recording) */
    live?: boolean;
    children?: Snippet;
  }
  let { tone = 'neutral', count, dot = false, live = false, children }: Props = $props();
</script>

{#if dot && children}
  <span class="dotted tone-{tone}"><span class="dot tone-{tone}" class:live aria-hidden="true"></span>{@render children()}</span>
{:else if dot}
  <span class="dot tone-{tone}" class:live aria-hidden="true"></span>
{:else}
  <span class="badge tone-{tone}" class:count={count !== undefined}>
    {#if live}<span class="dot tone-{tone} live" aria-hidden="true"></span>{/if}
    {#if count !== undefined}<span class="num">{count > 99 ? '99+' : count}</span>{:else if children}{@render children()}{/if}
  </span>
{/if}

<style>
  .badge {
    --c: var(--label-2);
    --b: var(--fill);
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 22px;
    padding: 0 8px;
    border-radius: var(--r-pill);
    background: var(--b);
    color: var(--c);
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    letter-spacing: 0.005em;
  }
  .badge.count {
    min-width: 22px;
    justify-content: center;
    padding: 0 6px;
  }
  .tone-accent { --c: var(--accent); --b: var(--accent-soft); }
  .tone-good { --c: var(--good); --b: var(--good-bg); }
  .tone-warn { --c: var(--warn); --b: var(--warn-bg); }
  .tone-bad { --c: var(--bad); --b: var(--bad-bg); }
  .tone-cool { --c: var(--cool); --b: color-mix(in oklab, var(--cool) 16%, transparent); }
  .dotted {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-medium);
    color: var(--label-2);
    white-space: nowrap;
  }
  .dot {
    --c: var(--label-3);
    display: inline-block;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--c);
    flex-shrink: 0;
  }
  .dot.tone-accent { --c: var(--accent); }
  .dot.tone-good { --c: var(--good); }
  .dot.tone-warn { --c: var(--warn); }
  .dot.tone-bad { --c: var(--bad); }
  .dot.tone-cool { --c: var(--cool); }
  .dot.live {
    animation: ao-pulse 2s var(--ease-in-out) infinite;
  }
</style>
