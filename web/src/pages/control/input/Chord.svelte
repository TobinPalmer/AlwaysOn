<!--
  Read-only key chord, drawn as small key caps: <Chord key="s" modifiers={['win', 'shift']} />  →  Win + Shift + S.
  Used to preview AI-planned keystrokes before they're sent.
-->
<script lang="ts">
  import { keyLabel } from './plan';

  interface Props {
    key: string;
    modifiers?: string[];
    size?: 'sm' | 'md';
  }
  let { key, modifiers = [], size = 'md' }: Props = $props();
  const caps = $derived([...modifiers, key].map(keyLabel));
</script>

<span class="chord {size}" aria-label={caps.join(' plus ')} role="img">
  {#each caps as c, i (i)}
    {#if i > 0}<span class="plus" aria-hidden="true">+</span>{/if}
    <kbd aria-hidden="true">{c}</kbd>
  {/each}
</span>

<style>
  .chord {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 5px;
  }
  kbd {
    display: inline-grid;
    place-items: center;
    min-width: 30px;
    height: 30px;
    padding: 0 8px;
    border-radius: 8px;
    background: var(--surface);
    box-shadow:
      0 1px 0 0.5px var(--separator),
      inset 0 -1.5px 0 var(--fill-2);
    color: var(--label);
    font: inherit;
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    line-height: 1;
    white-space: nowrap;
  }
  .sm kbd {
    min-width: 24px;
    height: 24px;
    padding: 0 6px;
    border-radius: 6px;
    font-size: var(--fs-footnote);
  }
  .plus {
    color: var(--label-3);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
  }
</style>
