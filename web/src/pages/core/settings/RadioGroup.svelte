<!--
  Accessible single-choice group (WAI-ARIA radio pattern) for visual pickers (appearance cards,
  accent swatches). role="radiogroup" > role="radio" + aria-checked, roving tabindex (only the
  checked item is in the tab order), arrow keys / Home / End move focus *and* select.
  Every item is a <label> bound to a hidden switch input so the user's own tap ticks on iOS.

    <RadioGroup label="Accent color" options={…} value={s.accent} onchange={…} class="swatches">
      {#snippet item(o, checked)}<span class="dot" class:on={checked}></span>{/snippet}
    </RadioGroup>
-->
<script lang="ts" generics="T extends string">
  import type { Snippet } from 'svelte';
  import { haptic, hapticId, hapticSwitch } from '$lib/core/haptics';
  import { pressable } from '$lib/core/motion';

  interface Option {
    value: T;
    label: string;
  }
  interface Props {
    label: string;
    options: Option[];
    value: T;
    onchange: (v: T) => void;
    item: Snippet<[Option, boolean]>;
    class?: string;
    itemClass?: string;
  }
  let { label, options, value, onchange, item, class: cls = '', itemClass = '' }: Props = $props();

  const ids = $derived(options.map(() => hapticId()));
  let els: HTMLElement[] = $state([]);

  function select(v: T, native: boolean) {
    if (v === value) return;
    haptic('select', native);
    onchange(v);
  }

  function onClick(e: MouseEvent, v: T) {
    // the label's synthetic click on the hidden input bubbles back: ignore it
    if (e.target instanceof HTMLInputElement) return;
    select(v, true);
  }

  function onKey(e: KeyboardEvent, i: number) {
    const n = options.length;
    let j = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') j = (i + 1) % n;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j = (i - 1 + n) % n;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = n - 1;
    else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      select(options[i].value, false);
      return;
    }
    if (j < 0) return;
    e.preventDefault();
    select(options[j].value, false);
    els[j]?.focus();
  }

  const active = $derived(Math.max(0, options.findIndex((o) => o.value === value)));
</script>

<div class="rg {cls}" role="radiogroup" aria-label={label}>
  {#each options as o, i (o.value)}
    {@const checked = o.value === value}
    <!-- a <label> (not a button) so the tap also toggles the hidden switch input: iOS's only web haptic -->
    <!-- svelte-ignore a11y_no_noninteractive_element_to_interactive_role -->
    <label
      bind:this={els[i]}
      class="ri {itemClass}"
      for={ids[i]}
      role="radio"
      aria-checked={checked}
      aria-label={o.label}
      tabindex={i === active ? 0 : -1}
      onclick={(e) => onClick(e, o.value)}
      onkeydown={(e) => onKey(e, i)}
      use:pressable
    >
      <input id={ids[i]} class="hx" use:hapticSwitch tabindex="-1" aria-hidden="true" />
      {@render item(o, checked)}
    </label>
  {/each}
</div>

<style>
  .ri {
    position: relative;
    display: block;
    cursor: pointer;
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
    user-select: none;
    -webkit-user-select: none;
    border-radius: 14px;
  }
  .ri:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .ri:focus:not(:focus-visible) {
    outline: none;
  }
  .hx {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: 0;
    padding: 0;
    opacity: 0;
    pointer-events: none;
    clip-path: inset(50%);
  }
</style>
