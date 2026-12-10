<!--
  A computer's identity mark: a rounded tile with its OS logo (monochrome, label-coloured, like the
  device icons in the Finder sidebar). Unknown platforms get the laptop/desktop line icon.
    <ComputerGlyph platform="macos" size={52} />
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import type { Platform } from '$lib/core/computers.svelte.js';

  interface Props {
    platform?: Platform;
    form?: 'laptop' | 'desktop';
    size?: number;
    /** greyed (offline) */
    dim?: boolean;
    class?: string;
  }
  let { platform, form, size = 44, dim = false, class: cls = '' }: Props = $props();
  const logo = $derived(Math.round(size * 0.5));
</script>

<span class="glyph {cls}" class:dim style="--s:{size}px" aria-hidden="true">
  {#if platform === 'macos'}
    <!-- Apple logo (Simple Icons, CC0) -->
    <svg width={logo} height={logo} viewBox="0 0 24 24" fill="currentColor">
      <path
        d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701"
      />
    </svg>
  {:else if platform === 'windows'}
    <svg width={logo * 0.86} height={logo * 0.86} viewBox="0 0 24 24" fill="currentColor">
      <rect x="1" y="1" width="10.5" height="10.5" rx="0.6" />
      <rect x="12.5" y="1" width="10.5" height="10.5" rx="0.6" />
      <rect x="1" y="12.5" width="10.5" height="10.5" rx="0.6" />
      <rect x="12.5" y="12.5" width="10.5" height="10.5" rx="0.6" />
    </svg>
  {:else if platform === 'linux'}
    <Icon name="terminal" size={logo} stroke={2} />
  {:else}
    <Icon name={form === 'desktop' ? 'desktop' : 'laptop'} size={logo} stroke={1.9} />
  {/if}
</span>

<style>
  .glyph {
    flex: none;
    width: var(--s);
    height: var(--s);
    border-radius: calc(var(--s) * 0.26);
    display: grid;
    place-items: center;
    color: var(--label);
    background: var(--fill-2);
    box-shadow: inset 0 0 0 0.5px var(--separator);
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .glyph.dim {
    color: var(--label-3);
  }
</style>
