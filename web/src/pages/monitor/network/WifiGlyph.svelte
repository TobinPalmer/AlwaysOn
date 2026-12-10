<!--
  Wi-Fi signal glyph (three arcs + dot, iOS style). `bars` 0–4 lights arcs from the inside out;
  inherits currentColor, unlit arcs are dimmed.
    <WifiGlyph bars={3} size={18} />
-->
<script lang="ts">
  interface Props {
    bars: number;
    size?: number;
    stroke?: number;
    label?: string;
  }
  let { bars, size = 18, stroke = 2.4, label }: Props = $props();
  const ARCS = ['M8.5 15.2a5 5 0 0 1 7 0', 'M5.3 12a9.5 9.5 0 0 1 13.4 0', 'M2 8.8a14 14 0 0 1 20 0'];
</script>

<svg viewBox="0 0 24 24" width={size} height={size} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : 'true'}>
  {#each ARCS as d, i (i)}
    <path {d} fill="none" stroke="currentColor" stroke-width={stroke} stroke-linecap="round" opacity={bars >= i + 2 ? 1 : 0.25} />
  {/each}
  <circle cx="12" cy="18.6" r={stroke * 0.72} fill="currentColor" opacity={bars >= 1 ? 1 : 0.25} />
</svg>

<style>
  svg {
    flex-shrink: 0;
    display: block;
  }
</style>
