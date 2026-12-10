<!--
  App icon from the agent's icon cache (`/windows/icon?pid=`, `/apps/icon?id=`, data URLs in the mock),
  via the same `iconSrc` helper the Apps page uses; falls back to a neutral glyph tile if it fails.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import { iconSrc } from '../apps/util';
  import type { IconName } from '$lib/ui/icons';

  interface Props {
    src?: string | null;
    name: string;
    size?: number;
    fallback?: IconName;
  }
  let { src = null, name, size = 30, fallback = 'apps' }: Props = $props();
  let broken = $state(false);
  $effect(() => {
    void src;
    broken = false;
  });
  const url = $derived(src ? iconSrc(src, Math.round(size * 2)) : '');
</script>

{#if url && !broken}
  <img class="aic" src={url} alt="" width={size} height={size} style="--s:{size}px" loading="lazy" decoding="async" onerror={() => (broken = true)} />
{:else}
  <span class="aic fb" style="--s:{size}px" aria-hidden="true" title={name}><Icon name={fallback} size={Math.round(size * 0.55)} stroke={2} /></span>
{/if}

<style>
  .aic {
    flex: none;
    width: var(--s);
    height: var(--s);
    border-radius: calc(var(--s) * 0.24);
    object-fit: cover;
    display: block;
  }
  .fb {
    display: grid;
    place-items: center;
    background: var(--fill-2);
    color: var(--label-2);
  }
</style>
