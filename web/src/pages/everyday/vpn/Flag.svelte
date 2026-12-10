<!-- Country flag (simplified vector, no emoji). Falls back to the agent's PNG, then a code badge. -->
<script lang="ts">
  import { flagSvg, flagSrc } from '../vpn';

  interface Props {
    code: string | null | undefined;
    png?: string | null;
    size?: number;
  }
  let { code, png = null, size = 22 }: Props = $props();
  const svg = $derived(flagSvg(code));
  const src = $derived(flagSrc(png));
</script>

{#if svg}
  <svg class="flag" viewBox="0 0 30 20" width={size} height={Math.round((size * 2) / 3)} aria-hidden="true" preserveAspectRatio="none">{@html svg}</svg>
{:else if src}
  <img class="flag" {src} alt="" width={size} height={Math.round((size * 2) / 3)} />
{:else if code}
  <span class="cc" style="min-width:{size}px">{code}</span>
{/if}

<style>
  .flag {
    flex-shrink: 0;
    display: block;
    border-radius: 3px;
    object-fit: cover;
    box-shadow: 0 0 0 0.5px var(--hairline);
  }
  .cc {
    flex-shrink: 0;
    display: inline-grid;
    place-items: center;
    font-size: var(--fs-caption2);
    font-weight: var(--w-bold);
    padding: 1px 4px;
    border-radius: 4px;
    background: var(--fill);
    color: var(--label-2);
  }
</style>
