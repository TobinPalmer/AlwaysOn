<!--
  Send to PC mode picker: an ARIA radiogroup (roving tabindex, arrow keys). The selected tile
  springs up (transform) while its filled colour layer and white glyph crossfade in (opacity).
-->
<script lang="ts">
  import type { Mode, ModeMeta } from '../send';
  import { pressable } from '$lib/core/motion';
  import { haptic } from '$lib/core/haptics';
  import Icon from '$lib/ui/Icon.svelte';
  import Glyph from '../Glyph.svelte';

  interface Props {
    modes: ModeMeta[];
    value: Mode;
    available: (m: ModeMeta) => boolean;
    onchange: (m: ModeMeta) => void;
  }
  let { modes, value, available, onchange }: Props = $props();
  let host = $state<HTMLDivElement>();

  function pick(m: ModeMeta) {
    if (m.id === value) return;
    haptic('select');
    onchange(m);
  }

  function onKey(e: KeyboardEvent, i: number) {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const m = modes[e.key === 'Home' ? 0 : modes.length - 1];
      pick(m);
      host?.querySelector<HTMLElement>(`[data-mode="${m.id}"]`)?.focus();
      return;
    }
    if (!d) return;
    e.preventDefault();
    const m = modes[(i + d + modes.length) % modes.length];
    pick(m);
    host?.querySelector<HTMLElement>(`[data-mode="${m.id}"]`)?.focus();
  }
</script>

{#snippet glyph(m: ModeMeta)}
  {#if m.glyph}<Glyph name={m.glyph} size={22} stroke={1.9} />{:else if m.icon}<Icon name={m.icon} size={22} stroke={1.9} />{/if}
{/snippet}

<div class="modes" role="radiogroup" aria-label="What to send" bind:this={host}>
  {#each modes as m, i (m.id)}
    {@const on = m.id === value}
    <button
      type="button"
      class="mode"
      class:on
      class:off={!available(m)}
      role="radio"
      aria-checked={on}
      tabindex={on ? 0 : -1}
      data-mode={m.id}
      style="--tone:{m.tone}"
      onclick={() => pick(m)}
      onkeydown={(e) => onKey(e, i)}
      use:pressable
    >
      <span class="tile" aria-hidden="true">
        <span class="fill"></span>
        <span class="ic ic-off">{@render glyph(m)}</span>
        <span class="ic ic-on">{@render glyph(m)}</span>
      </span>
      <span class="lb">
        <span class="lb-off">{m.label}</span>
        <span class="lb-on" aria-hidden="true">{m.label}</span>
      </span>
    </button>
  {/each}
</div>

<style>
  .modes {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 2px;
    margin: 0 -6px var(--sp-5);
  }
  .mode {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 7px;
    min-height: 44px;
    padding: 4px 0 2px;
    border: 0;
    background: none;
    font: inherit;
    color: inherit;
    border-radius: var(--r-sm);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    touch-action: manipulation;
  }
  .mode.off {
    opacity: 0.4;
  }
  .tile {
    position: relative;
    display: grid;
    place-items: center;
    width: 50px;
    height: 50px;
    border-radius: 15px;
    background: var(--surface);
    box-shadow: var(--shadow-card);
    transform: scale(1);
    transition: transform var(--dur-spring-bouncy) var(--spring-bouncy);
  }
  .mode.on .tile {
    transform: scale(1.08);
  }
  .fill {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: var(--tone);
    opacity: 0;
    transform: scale(0.6);
    transition:
      opacity var(--dur-ui) var(--ease-out),
      transform var(--dur-spring-snappy) var(--spring-snappy);
  }
  .mode.on .fill {
    opacity: 1;
    transform: scale(1);
  }
  .ic {
    grid-area: 1 / 1;
    position: relative;
    display: grid;
    place-items: center;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .ic-off {
    color: var(--tone);
  }
  .ic-on {
    color: var(--tile-on-bg);
    opacity: 0;
  }
  .mode[data-mode='clip'] .ic-on {
    color: var(--tile-on-fg);
  }
  .mode.on .ic-off {
    opacity: 0;
  }
  .mode.on .ic-on {
    opacity: 1;
  }
  .lb {
    display: grid;
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    letter-spacing: -0.01em;
    white-space: nowrap;
  }
  .lb > span {
    grid-area: 1 / 1;
    text-align: center;
    transition: opacity var(--dur-ui) var(--ease-out);
  }
  .lb-off {
    color: var(--label-2);
  }
  .lb-on {
    color: var(--label);
    opacity: 0;
  }
  .mode.on .lb-off {
    opacity: 0;
  }
  .mode.on .lb-on {
    opacity: 1;
  }
  .mode:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  :global([data-theme='light']) .tile {
    box-shadow: var(--shadow-card), 0 0 0 0.5px var(--hairline);
  }
</style>
