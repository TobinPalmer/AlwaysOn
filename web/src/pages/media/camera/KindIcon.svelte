<!--
  Event-kind glyph: person / pet / motion. `pet` is a hand-drawn paw on the same 24px line grid as
  icons.ts (no paw icon exists there yet).
    <KindIcon kind="pet" size={14} />
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import type { EventKind } from './types';

  let { kind, size = 16, stroke = 2 }: { kind: EventKind; size?: number; stroke?: number } = $props();
</script>

{#if kind === 'pet'}
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={stroke} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 13.5c-2.6 0-5 2.6-5 4.6 0 1.5 1.2 2.4 2.6 2.4.9 0 1.5-.4 2.4-.4s1.5.4 2.4.4c1.4 0 2.6-.9 2.6-2.4 0-2-2.4-4.6-5-4.6Z" />
    <ellipse cx="5.2" cy="10.6" rx="1.7" ry="2.2" />
    <ellipse cx="9" cy="6" rx="1.7" ry="2.3" />
    <ellipse cx="15" cy="6" rx="1.7" ry="2.3" />
    <ellipse cx="18.8" cy="10.6" rx="1.7" ry="2.2" />
  </svg>
{:else}
  <Icon name={kind === 'person' ? 'user' : 'activity'} {size} {stroke} />
{/if}
