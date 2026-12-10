<!--
  The symbol for a detected sound: a local glyph (pawprint, washer, cracked pane, pram, smoke
  detector) where the shared set has none, otherwise the shared icon from SOUNDS.
--><script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import { SOUND_GLYPHS } from './glyphs';
  import { soundMeta, type SoundKind } from './types';

  interface Props {
    kind: SoundKind;
    size?: number;
    stroke?: number;
  }
  let { kind, size = 18, stroke = 2 }: Props = $props();
  const glyph = $derived(SOUND_GLYPHS[kind]);
</script>

{#if glyph}
  <svg class="sg" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={stroke} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    {@html glyph}
  </svg>
{:else}
  <Icon name={soundMeta(kind).icon} {size} {stroke} />
{/if}

<style>
  .sg {
    display: block;
    flex-shrink: 0;
    overflow: visible;
  }
</style>
