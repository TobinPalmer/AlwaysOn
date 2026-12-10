<!--
  Empty / error / unsupported state. Explains, and offers the next step.
    <EmptyState icon="package" title="Everything's up to date" body="Checked 2 min ago">
      {#snippet action()}<Button variant="tinted" onclick={check}>Check Again</Button>{/snippet}
    </EmptyState>
    <EmptyState icon="wifi" title="Offline" action={{ label: 'Retry', onclick: retry }} />
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import Button from './Button.svelte';
  import type { IconName } from './icons';
  interface ActionObj {
    label: string;
    onclick: () => void;
    icon?: IconName;
    variant?: 'filled' | 'tinted' | 'gray';
  }
  interface Props {
    icon?: IconName;
    title: string;
    body?: string;
    tone?: 'neutral' | 'good' | 'warn' | 'bad' | 'accent';
    compact?: boolean;
    action?: Snippet | ActionObj;
  }
  let { icon, title, body, tone = 'neutral', compact = false, action }: Props = $props();
</script>

<div class="empty tone-{tone}" class:compact>
  {#if icon}<span class="ic"><Icon name={icon} size={compact ? 28 : 40} stroke={1.6} /></span>{/if}
  <h3 class="t">{title}</h3>
  {#if body}<p class="b">{body}</p>{/if}
  {#if typeof action === 'function'}
    <div class="a">{@render action()}</div>
  {:else if action}
    <div class="a"><Button variant={action.variant ?? 'tinted'} icon={action.icon} onclick={action.onclick}>{action.label}</Button></div>
  {/if}
</div>

<style>
  .empty {
    --c: var(--label-3);
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    padding: var(--sp-11) var(--sp-6);
    animation: ao-fade-in 300ms var(--ease-out);
  }
  .compact {
    padding: var(--sp-6) var(--sp-4);
  }
  .tone-good { --c: var(--good); }
  .tone-warn { --c: var(--warn); }
  .tone-bad { --c: var(--bad); }
  .tone-accent { --c: var(--accent); }
  .ic {
    color: var(--c);
    margin-bottom: var(--sp-3);
  }
  .t {
    font-size: var(--fs-title3);
    font-weight: var(--w-semibold);
    letter-spacing: -0.016em;
  }
  .compact .t {
    font-size: var(--fs-headline);
  }
  .b {
    margin-top: 6px;
    max-width: 30ch;
    color: var(--label-2);
    font-size: var(--fs-subhead);
    line-height: 1.4;
    text-wrap: pretty;
  }
  .a {
    margin-top: var(--sp-5);
  }
</style>
