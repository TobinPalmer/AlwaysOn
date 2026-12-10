<!--
  Calendar colour picker: a row of round swatches (iOS Calendar), the current one ringed with a check.
  A colour outside the palette (set on the PC) is kept as the first swatch so it stays selectable.
    <Swatches value={color} onpick={(c) => …} />
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { PALETTE } from './sources';

  interface Props {
    value?: string;
    disabled?: boolean;
    onpick: (color: string) => void;
  }
  let { value, disabled = false, onpick }: Props = $props();

  const cur = $derived(value?.toLowerCase());
  const list = $derived(cur && !PALETTE.some((p) => p.color === cur) ? [{ color: value!, name: 'Current colour' }, ...PALETTE] : PALETTE);

  /** dark check on pale swatches (yellow, teal) */
  function pale(c: string) {
    const m = c.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i);
    if (!m) return false;
    const [r, g, b] = m.slice(1).map((h) => parseInt(h, 16) / 255);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.62;
  }

  function pick(c: string) {
    if (c.toLowerCase() === cur) return;
    haptic('select');
    onpick(c);
  }
</script>

<div class="sw" role="radiogroup" aria-label="Colour">
  {#each list as p (p.color)}
    {@const on = p.color.toLowerCase() === cur}
    <button type="button" class="s" class:on role="radio" aria-checked={on} aria-label={p.name} {disabled} style="--c:{p.color};--k:{pale(p.color) ? 'rgb(0 0 0 / 0.75)' : '#fff'}" onclick={() => pick(p.color)}>
      <span class="dot">{#if on}<Icon name="check" size={15} stroke={3} />{/if}</span>
    </button>
  {/each}
</div>

<style>
  .sw {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 6px 0;
    padding: 12px calc(var(--card-pad) - 6px);
  }
  .s {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: none;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .s:disabled {
    opacity: 0.5;
  }
  .dot {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: var(--c);
    color: var(--k);
    transition: transform var(--dur-spring-press) var(--spring-press);
  }
  .s.on .dot {
    box-shadow:
      0 0 0 2.5px var(--surface),
      0 0 0 4.5px var(--c);
  }
  .s:active .dot {
    transform: scale(0.86);
    transition: transform var(--dur-press) var(--ease-out);
  }
  .s:focus-visible {
    outline: none;
  }
  .s:focus-visible .dot {
    outline: 2px solid var(--accent);
    outline-offset: 5px;
  }
  :global([data-motion='reduce']) .dot {
    transition: none;
  }
</style>
