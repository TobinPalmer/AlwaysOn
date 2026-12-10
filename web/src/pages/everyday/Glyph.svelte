<!-- Extra line glyphs this area needs that the shared icon set lacks (same 24px grid / stroke style as <Icon>).
     Wanted upstream: droplet, wind, sunrise, sunset, location, speaker-wave, snowflake, bell-ring, globe. -->
<script lang="ts" module>
  export type GlyphName = 'droplet' | 'wind' | 'sunrise' | 'sunset' | 'location' | 'speaker-wave' | 'snowflake' | 'bell-ring' | 'globe' | 'video';
  const G: Record<GlyphName, string> = {
    droplet: '<path d="M12 3.2c3.4 4 6 7.1 6 10.4a6 6 0 0 1-12 0c0-3.3 2.6-6.4 6-10.4Z"/>',
    wind: '<path d="M3 9h11.5a3 3 0 1 0-3-3"/><path d="M3 13.5h15.5a3 3 0 1 1-3 3"/><path d="M3 18h6"/>',
    sunrise: '<path d="M4 18.5h16M7.5 18.5a4.5 4.5 0 0 1 9 0"/><path d="M12 4.5v5M9.5 7 12 4.5 14.5 7M4.6 12.6l1.2 1.2M19.4 12.6l-1.2 1.2M2.5 21h19"/>',
    sunset: '<path d="M4 18.5h16M7.5 18.5a4.5 4.5 0 0 1 9 0"/><path d="M12 9.5v-5M9.5 7 12 9.5 14.5 7M4.6 12.6l1.2 1.2M19.4 12.6l-1.2 1.2M2.5 21h19"/>',
    location: '<path d="M20 4 4.5 10.6l6.4 2.5 2.5 6.4Z" fill="currentColor"/>',
    'speaker-wave': '<path d="M4 9.5h3l4.5-4v13l-4.5-4H4Z"/><path d="M15.5 9a4 4 0 0 1 0 6M18.2 6.5a7.5 7.5 0 0 1 0 11"/>',
    snowflake: '<path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9M9.5 4.5 12 7l2.5-2.5M9.5 19.5 12 17l2.5 2.5"/>',
    'bell-ring': '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15Z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0M3 7.5a9 9 0 0 1 2.4-4M21 7.5a9 9 0 0 0-2.4-4"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.6 3.8 5.6 3.8 9s-1.2 6.4-3.8 9c-2.6-2.6-3.8-5.6-3.8-9S9.4 5.6 12 3Z"/>',
    video: '<rect x="3" y="6" width="12.5" height="12" rx="3"/><path d="m15.5 10.5 5-3v9l-5-3Z"/>',
  };
</script>

<script lang="ts">
  let { name, size = 22, stroke = 1.75 }: { name: GlyphName; size?: number; stroke?: number } = $props();
</script>

<svg class="glyph" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={stroke} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  {@html G[name]}
</svg>

<style>
  .glyph {
    display: block;
    flex-shrink: 0;
    overflow: visible;
  }
</style>
