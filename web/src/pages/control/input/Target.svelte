<!--
  “Where will this land?” — the PC's focused window, named from the live `windows` topic, after a lead-in:

    <Target lead="Typing into" />                        [icon] Typing into VS Code · control.ts
    <Target lead="Will press Ctrl + A, Ctrl + C in" />   [icon] Will press Ctrl + A, Ctrl + C in VS Code · control.ts

  Until the topic arrives (or when no window has focus) it says “the focused window”. Updates live as
  focus moves on the PC (the topic is published every 3 s, and right after a switch).
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import { FocusedWindow } from './focus.svelte.js';

  interface Props {
    /** sentence before the window name (no trailing space) */
    lead: string;
    /** say “the PC’s focused window” rather than nothing while unknown */
    fallback?: string;
    /** larger, label-coloured variant (inside a card) vs a quiet footnote */
    tone?: 'foot' | 'card';
    class?: string;
  }
  let { lead, fallback = 'the focused window', tone = 'foot', class: cls = '' }: Props = $props();

  const focus = new FocusedWindow();
  let failed = $state<string | null>(null);
  const icon = $derived(focus.icon);
</script>

<p class="tgt {tone} {cls}" aria-live="polite">
  <span class="ic" aria-hidden="true">
    {#if icon && failed !== icon}
      <img src={icon} alt="" width="18" height="18" draggable="false" onerror={() => (failed = icon)} />
    {:else}
      <Icon name={focus.app ? 'apps' : 'cursor'} size={12} stroke={2.2} />
    {/if}
  </span>
  <span class="t">
    {lead}
    {#if focus.app}
      <b>{focus.app}</b>{#if focus.doc}<span class="doc"> · {focus.doc}</span>{/if}
    {:else}
      {fallback}
    {/if}
  </span>
</p>

<style>
  .tgt {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    margin: 0;
    font-size: var(--fs-footnote);
    line-height: 1.35;
    color: var(--label-2);
  }
  .tgt.card {
    font-size: var(--fs-subhead);
    color: var(--label);
  }
  .ic {
    display: grid;
    place-items: center;
    flex: none;
    width: 20px;
    height: 20px;
    border-radius: 5px;
    background: var(--fill-3);
    color: var(--label-2);
    overflow: hidden;
  }
  .ic img {
    width: 18px;
    height: 18px;
    object-fit: contain;
  }
  .t {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  b {
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .doc {
    color: var(--label-2);
  }
</style>
