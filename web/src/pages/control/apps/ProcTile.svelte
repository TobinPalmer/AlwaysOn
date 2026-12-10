<!--
  Icon tile for a process without a window (see proc.ts): its own glyph or a monogram on the
  tool's colour, same footprint and corner radius as the app icons around it.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import { procLook } from './proc';

  interface Props {
    name: string;
    size?: number;
    r?: string;
  }
  let { name, size = 30, r = '7px' }: Props = $props();
  const look = $derived(procLook(name));
</script>

<span class="pt" style="--s:{size}px;--r:{r};--bg:{look.bg}" aria-hidden="true">
  {#if look.icon}
    <Icon name={look.icon} size={Math.round(size * 0.55)} stroke={2.1} />
  {:else}
    <b style="font-size:{Math.round(size * (look.mono.length > 1 ? 0.4 : 0.5))}px">{look.mono}</b>
  {/if}
</span>

<style>
  .pt {
    width: var(--s);
    height: var(--s);
    flex: none;
    display: grid;
    place-items: center;
    border-radius: var(--r);
    background: linear-gradient(180deg, color-mix(in srgb, var(--bg) 88%, #fff), var(--bg));
    color: #fff;
    box-shadow: inset 0 0 0 0.5px rgb(255 255 255 / 0.14);
  }
  b {
    font-weight: var(--w-bold);
    letter-spacing: -0.02em;
    line-height: 1;
  }
</style>
