<!--
  Send to PC mode picker: an ARIA tablist (roving tabindex, arrow keys, Home/End). The selected tile
  springs up (transform) while the accent fill layer and its on-accent glyph crossfade in (opacity).
  Per-mode colour lives only on the glyphs of unselected tiles, so the selected tile never reads as
  a status (a solid red Notify tile looked like an error). The label only changes colour, never
  weight, so nothing reflows.
-->
<script lang="ts">
  import type { Mode, ModeMeta } from '../send';
  import Pressable from '$lib/ui/Pressable.svelte';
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
    onchange(m);
  }

  // roving tabindex: only the selected tab is in the tab order (Pressable renders tabindex=0)
  $effect(() => {
    const v = value;
    for (const el of host?.querySelectorAll<HTMLElement>('[data-mode]') ?? []) {
      const tab = el.querySelector<HTMLElement>('.mode');
      if (tab) tab.tabIndex = el.dataset.mode === v ? 0 : -1;
    }
  });

  function onKey(e: KeyboardEvent, i: number) {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const m = modes[e.key === 'Home' ? 0 : modes.length - 1];
      pick(m);
      host?.querySelector<HTMLElement>(`[data-mode="${m.id}"] .mode`)?.focus();
      return;
    }
    if (!d) return;
    e.preventDefault();
    const m = modes[(i + d + modes.length) % modes.length];
    pick(m);
    host?.querySelector<HTMLElement>(`[data-mode="${m.id}"] .mode`)?.focus();
  }
</script>

{#snippet glyph(m: ModeMeta)}
  {#if m.glyph}<Glyph name={m.glyph} size={22} stroke={1.9} />{:else if m.icon}<Icon name={m.icon} size={22} stroke={1.9} />{/if}
{/snippet}

<div class="modes" role="tablist" aria-label="What to send" bind:this={host}>
  {#each modes as m, i (m.id)}
    {@const on = m.id === value}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="slot" class:on class:off={!available(m)} data-mode={m.id} style="--tone:{m.tone}" onkeydown={(e) => onKey(e, i)}>
      <Pressable class="mode" role="tab" selected={on} haptic={on ? false : 'select'} onclick={() => pick(m)}>
        <span class="tile" aria-hidden="true">
          <span class="fill"></span>
          <span class="ic ic-off">{@render glyph(m)}</span>
          <span class="ic ic-on">{@render glyph(m)}</span>
        </span>
        <span class="lb">{m.label}</span>
      </Pressable>
    </div>
  {/each}
</div>

<style>
  .modes {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 2px;
    margin: 0 -6px var(--sp-5);
  }
  .slot {
    display: contents;
  }
  .modes :global(.mode) {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 7px;
    min-height: 44px;
    padding: 4px 0 2px;
    border-radius: var(--r-sm);
  }
  .slot.off :global(.mode) {
    opacity: 0.5;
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
  .slot.on .tile {
    transform: scale(1.08);
  }
  .fill {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: var(--accent);
    opacity: 0;
    transform: scale(0.6);
    transition:
      opacity var(--dur-ui) var(--ease-out),
      transform var(--dur-spring-snappy) var(--spring-snappy);
  }
  .slot.on .fill {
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
    color: var(--on-accent);
    opacity: 0;
  }
  .slot.on .ic-off {
    opacity: 0;
  }
  .slot.on .ic-on {
    opacity: 1;
  }
  .lb {
    font-size: var(--fs-caption1);
    font-weight: var(--w-semibold);
    letter-spacing: -0.01em;
    white-space: nowrap;
    text-align: center;
    color: var(--label-2);
    transition: color var(--dur-ui) var(--ease-out);
  }
  .slot.on .lb {
    color: var(--label);
  }
  .modes :global(.mode:focus-visible) {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  :global([data-theme='light']) .tile {
    box-shadow: var(--shadow-card), 0 0 0 0.5px var(--hairline);
  }
</style>
