<!--
  "You already have this": a duplicate / conflict the AI found among the user's existing items, with the
  option to change that one instead of adding another.
-->
<script lang="ts">
  import { fly } from 'svelte/transition';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { md } from '$lib/core/md';
  import { settings } from '$lib/core/settings.svelte.js';
  import type { DraftConflict } from './composer-stream';

  interface Props {
    conflict: DraftConflict;
    busy?: boolean;
    /** omitted when the host can't apply updates (then only "Keep Both" shows) */
    onchange?: () => void;
    ondismiss: () => void;
  }
  let { conflict, busy = false, onchange, ondismiss }: Props = $props();
  const dur = (ms: number) => (settings.reducedMotion ? 0 : ms);
</script>

<div class="cf" class:clash={conflict.kind === 'conflict'} role="note" in:fly={{ y: 8, duration: dur(260) }}>
  <div class="top">
    <span class="ic"><Icon name={conflict.kind === 'conflict' ? 'warning' : 'copy'} size={15} stroke={2.2} /></span>
    <div class="body">
      <p class="t">{conflict.kind === 'conflict' ? 'This may fight one you have' : 'You may already have this'}</p>
      <div class="m">{@html md(conflict.message)}</div>
      {#if conflict.update && conflict.changes?.length}
        <ul>
          {#each conflict.changes as c (c)}<li>{@html md(c)}</li>{/each}
        </ul>
      {/if}
    </div>
  </div>
  <div class="acts" class:solo={!(conflict.update && onchange)}>
    {#if conflict.update && onchange}
      <Button variant="tinted" size="sm" full loading={busy} onclick={onchange}>{conflict.name.length <= 24 ? `Update “${conflict.name}”` : 'Update That One'}</Button>
    {/if}
    <Button variant="plain" size="sm" onclick={ondismiss}>Keep Both</Button>
  </div>
</div>

<style>
  .cf {
    padding: var(--sp-3);
    border-radius: 14px;
    background: color-mix(in oklch, var(--accent) 8%, transparent);
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .cf.clash {
    background: color-mix(in oklch, var(--warn) 11%, transparent);
  }
  .top {
    display: flex;
    gap: var(--sp-2);
    align-items: flex-start;
  }
  .ic {
    color: var(--accent);
    display: inline-grid;
    margin-top: 2px;
    flex-shrink: 0;
  }
  .clash .ic {
    color: var(--warn);
  }
  .body {
    min-width: 0;
    flex: 1;
  }
  .t {
    margin: 0;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .m {
    margin-top: 2px;
    font-size: var(--fs-subhead);
    color: var(--label-2);
    line-height: 1.35;
    text-wrap: pretty;
  }
  .m :global(p) {
    margin: 0;
  }
  .m :global(strong),
  ul :global(strong) {
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  ul {
    margin: 6px 0 0;
    padding: 0 0 0 18px;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    line-height: 1.45;
  }
  ul :global(p) {
    margin: 0;
  }
  .acts {
    display: flex;
    flex-direction: column;
    gap: 2px;
    align-items: stretch;
    padding-left: 23px;
  }
  /* a lone plain button: line its label up with the message text */
  .acts.solo {
    align-items: flex-start;
    padding-left: 15px;
  }
</style>
