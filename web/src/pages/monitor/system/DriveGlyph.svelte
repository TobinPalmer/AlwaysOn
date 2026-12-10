<!--
  External / removable drive glyph (icons.ts has no such icon yet — requested in the report). Lucide
  geometry: a portable SSD body with an activity LED and a short cable.
-->
<script lang="ts">
  let { size = 17, stroke = 2 }: { size?: number; stroke?: number } = $props();
</script>

<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={stroke} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <rect x="6" y="2" width="12" height="15" rx="2.5" />
  <path d="M10 13.5h4" />
  <circle cx="12" cy="6.5" r="0.6" fill="currentColor" />
  <path d="M12 17v2.5a2 2 0 0 1-2 2H8" />
</svg>
