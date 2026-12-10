<!--
  One-tap "add" suggestion chips shared by every builder (Only If suggestions, automation Do starters,
  shortcut starter actions): filled tinted capsules (accent 12%, accent label) with a leading +,
  drawn at 32pt so two or three fit per line, with a transparent ::before that keeps a 44pt target.
-->
<script lang="ts" generics="T">
  import { fly, fade } from 'svelte/transition';
  import { flip } from 'svelte/animate';
  import Icon from '$lib/ui/Icon.svelte';
  import { dur } from './editor-motion';

  interface Props {
    items: T[];
    key: (item: T) => string;
    text: (item: T) => string;
    /** accessible name of the group */
    label: string;
    onadd: (item: T, e: MouseEvent) => void;
  }
  let { items, key, text, label, onadd }: Props = $props();
</script>

{#if items.length}
  <div class="chips" role="group" aria-label={label} in:fly={{ y: 6, duration: dur(200) }}>
    {#each items as it (key(it))}
      <button
        type="button"
        class="chip"
        aria-label="Add {text(it)}"
        onclick={(e) => onadd(it, e)}
        in:fly={{ y: 4, duration: dur(180) }}
        out:fade={{ duration: dur(120) }}
        animate:flip={{ duration: dur(200) }}
      >
        <Icon name="plus" size={12} stroke={2.8} />
        <span>{text(it)}</span>
      </button>
    {/each}
  </div>
{/if}

<style>
  .chips {
    display: flex;
    flex-wrap: wrap;
    /* 12pt row gap so neighbouring 44pt hit areas overlap by at most 6pt instead of stacking */
    gap: 12px var(--sp-2);
    padding: 6px 0;
  }
  .chip {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 32px;
    padding: 0 12px 0 10px;
    border: 0;
    border-radius: 999px;
    font: inherit;
    font-size: var(--fs-subhead);
    white-space: nowrap;
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition:
      transform 0.15s var(--ease-out),
      opacity 0.15s var(--ease-out);
  }
  /* 44pt hit area around the 32pt capsule */
  .chip::before {
    content: '';
    position: absolute;
    inset: -6px -2px;
  }
  .chip:active {
    transform: scale(0.96);
    opacity: 0.7;
  }
  .chip:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  :global([data-motion='reduce']) .chip {
    transition: none;
  }
</style>
