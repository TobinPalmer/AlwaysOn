<!-- Page-local glyph (see glyphs.ts) with the same API as lib/ui Icon: name, size, stroke. -->
<script lang="ts">
  import { GLYPHS, type GlyphName } from './glyphs';

  let { name, size = 24, stroke = 1.9 }: { name: GlyphName; size?: number; stroke?: number } = $props();
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width={stroke}
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
  focusable="false"
>
  {#each GLYPHS[name] as p}
    <path d={p.d} fill={'fill' in p && p.fill ? 'currentColor' : 'none'} stroke-width={'wide' in p && p.wide ? stroke * 1.45 : stroke} />
  {/each}
</svg>

<style>
  svg {
    display: block;
    flex: none;
  }
</style>
