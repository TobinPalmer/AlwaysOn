<!--
  Sticky footer hint for builder sheets ("Add an action to save…"): tappable, jumps to the missing piece.
  Shared by the automation and shortcut editors (pass it as FormSheet's `footer`).
-->
<script lang="ts">
  import { fade } from 'svelte/transition';
  import type { IconName } from '$lib/ui/icons';
  import Icon from '$lib/ui/Icon.svelte';
  import { dur } from './editor-motion';

  interface Props {
    text: string;
    icon?: IconName;
    onclick: () => void;
  }
  let { text, icon = 'plus', onclick }: Props = $props();
</script>

<button type="button" class="why" in:fade={{ duration: dur(150) }} {onclick}>
  <Icon name={icon} size={14} stroke={2.4} />
  {text}
</button>

<style>
  .why {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    width: 100%;
    min-height: 44px;
    margin: 0;
    padding: var(--sp-2) var(--sp-4);
    border: 0;
    background: none;
    font: inherit;
    font-size: var(--fs-footnote);
    color: var(--accent);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: opacity var(--dur-press) var(--ease-out);
  }
  .why:active {
    opacity: 0.5;
  }
  .why:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -4px;
    border-radius: 10px;
  }
  :global([data-motion='reduce']) .why {
    transition: none;
  }
</style>
