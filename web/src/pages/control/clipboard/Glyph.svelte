<!--
  Icon for clipboard kinds and actions: the shared <Icon> set plus the clipboard's own glyphs that
  the shared set doesn't have yet ('mail', an envelope, for e-mail addresses; 'braces', curly
  braces, for JSON). Same 24x24 grid, stroke and caps as <Icon>.
    <Glyph name={detected.icon} size={16} stroke={2} />
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import type { GlyphName } from './detect';

  let { name, size = 22, stroke = 1.75 }: { name: GlyphName; size?: number; stroke?: number } = $props();
</script>

{#if name === 'mail'}
  <svg class="glyph" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={stroke} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="3" y="5.25" width="18" height="13.5" rx="2.5" />
    <path d="m3.6 7.4 7.25 5.45a1.9 1.9 0 0 0 2.3 0L20.4 7.4" />
  </svg>
{:else if name === 'braces'}
  <svg class="glyph" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={stroke} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M8.5 4H8a2.5 2.5 0 0 0-2.5 2.5v2.75A2.75 2.75 0 0 1 2.75 12 2.75 2.75 0 0 1 5.5 14.75v2.75A2.5 2.5 0 0 0 8 20h.5" />
    <path d="M15.5 4h.5a2.5 2.5 0 0 1 2.5 2.5v2.75A2.75 2.75 0 0 0 21.25 12a2.75 2.75 0 0 0-2.75 2.75v2.75A2.5 2.5 0 0 1 16 20h-.5" />
  </svg>
{:else}
  <Icon {name} {size} {stroke} />
{/if}

<style>
  .glyph {
    display: block;
    flex-shrink: 0;
    overflow: visible;
  }
</style>
