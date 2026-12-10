<!-- Page-local noise-control glyph (see glyphs.ts) with the same API as lib/ui Icon: name, size, stroke. -->
<script lang="ts">
  import { NOISE_GLYPHS, type NoiseGlyphName } from './glyphs';

  let { name, size = 24, stroke = 1.9 }: { name: NoiseGlyphName; size?: number; stroke?: number } = $props();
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
  {#each NOISE_GLYPHS[name] as p, i (i)}
    <path d={p.d} fill={'fill' in p && p.fill ? 'currentColor' : 'none'} />
  {/each}
</svg>

<style>
  svg {
    display: block;
    flex: none;
  }
</style>
