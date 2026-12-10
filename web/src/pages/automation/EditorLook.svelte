<!--
  The automation's look: a colored icon chip next to the name. Tap → a small sheet with ~24 icons and the
  8 palette swatches. Until the user picks, the chip shows the guessed look (automationLook) and the draft
  keeps `icon` / `color` unset so the guess can follow the name and steps.
-->
<script lang="ts">
  import type { IconName } from '$lib/ui/icons';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import FormSheet from './FormSheet.svelte';
  import { PALETTE, swatchFor } from './catalog';
  import type { Look, PaletteKey } from './templates';

  interface Props {
    icon?: string;
    color?: string;
    /** what to show when nothing is picked (the guess) */
    fallback: Look;
    /** accessible name prefix */
    label?: string;
  }
  let { icon = $bindable(), color = $bindable(), fallback, label = 'Icon and color' }: Props = $props();

  const ICONS: IconName[] = [
    'automation', 'moon', 'sun', 'sunrise', 'sunset', 'clock',
    'thermometer', 'snowflake', 'fan', 'gauge', 'bolt', 'battery',
    'pickaxe', 'gamepad', 'film', 'music', 'headphones', 'bell',
    'coffee', 'bed', 'briefcase', 'lock', 'shield', 'download',
  ];

  let open = $state(false);
  let pickIcon = $state<IconName>('automation');
  let pickColor = $state<PaletteKey>('blue');

  const shown = $derived<Look>({ icon: (icon as IconName) || fallback.icon, color: (color as PaletteKey) || fallback.color });
  const sw = $derived(swatchFor(shown.color));
  const psw = $derived(swatchFor(pickColor));
  const dirty = $derived(open && (pickIcon !== shown.icon || pickColor !== shown.color));

  function show() {
    haptic('light');
    pickIcon = shown.icon;
    pickColor = shown.color;
    open = true;
  }
  function done() {
    haptic('success');
    if (pickIcon !== shown.icon || icon) icon = pickIcon;
    if (pickColor !== shown.color || color) color = pickColor;
    open = false;
  }
  function useAuto() {
    haptic('select');
    icon = undefined;
    color = undefined;
    open = false;
  }
</script>

<button type="button" class="chip" class:ink={sw.ink} style="--sw: {sw.hex}" aria-label="{label}: {shown.icon}, {sw.name}" onclick={show}>
  <Icon name={shown.icon} size={19} stroke={2.1} />
  <span class="edit" aria-hidden="true"><Icon name="pencil" size={9} stroke={2.6} /></span>
</button>

<FormSheet bind:open title="Icon & Color" detents={['auto']} {dirty} ondone={done}>
  <div class="preview">
    <span class="big" class:ink={psw.ink} style="--sw: {psw.hex}"><Icon name={pickIcon} size={34} stroke={2} /></span>
  </div>
  <div class="card swatches" role="radiogroup" aria-label="Color">
    {#each PALETTE as p (p.key)}
      <button
        type="button"
        class="swatch"
        role="radio"
        aria-checked={pickColor === p.key}
        aria-label={p.name}
        style="--sw: {p.hex}"
        onclick={() => {
          haptic('select');
          pickColor = p.key;
        }}
      >
        <span class="dot"></span>
      </button>
    {/each}
  </div>
  <div class="card icons" class:ink={psw.ink} role="radiogroup" aria-label="Icon" style="--psw: {psw.hex}">
    {#each ICONS as n (n)}
      <button
        type="button"
        class="ic"
        class:on={pickIcon === n}
        role="radio"
        aria-checked={pickIcon === n}
        aria-label={n}
        onclick={() => {
          haptic('select');
          pickIcon = n;
        }}
      >
        <Icon name={n} size={22} stroke={2} />
      </button>
    {/each}
  </div>
  {#if icon || color}
    <button type="button" class="auto" onclick={useAuto}>Match the automation automatically</button>
  {/if}
</FormSheet>

<style>
  .chip {
    position: relative;
    flex: none;
    width: 36px;
    height: 36px;
    border: 0;
    padding: 0;
    border-radius: 10px;
    display: grid;
    place-items: center;
    color: #fff;
    background: var(--sw);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: transform var(--dur-spring-press) var(--spring-press, var(--ease-out));
  }
  /* 44px hit area around the 36px chip */
  .chip::before {
    content: '';
    position: absolute;
    inset: -4px;
  }
  .chip:active {
    transform: scale(calc(1 - 0.08 * var(--dur-move)));
  }
  .chip.ink,
  .big.ink {
    color: #1d1503;
  }
  .edit {
    position: absolute;
    right: -4px;
    bottom: -4px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--surface);
    color: var(--label-2);
    box-shadow:
      0 0 0 1.5px var(--surface),
      0 1px 2px rgb(0 0 0 / 0.2);
  }
  .preview {
    display: grid;
    place-items: center;
    padding: var(--sp-2) 0 var(--sp-5);
  }
  .big {
    width: 72px;
    height: 72px;
    border-radius: 18px;
    display: grid;
    place-items: center;
    color: #fff;
    background: var(--sw);
    box-shadow: 0 6px 18px color-mix(in oklab, var(--sw) 35%, transparent);
  }
  .card {
    margin: 0 var(--sp-4) var(--sp-4);
    border-radius: var(--r-lg, 12px);
    background: var(--surface);
    padding: var(--sp-3);
  }
  .swatches {
    display: grid;
    grid-template-columns: repeat(8, 1fr);
    justify-items: center;
  }
  .swatch {
    width: 44px;
    height: 44px;
    border: 0;
    padding: 0;
    background: none;
    display: grid;
    place-items: center;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .dot {
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: var(--sw);
    transition:
      transform var(--dur-fast) var(--ease-out),
      box-shadow var(--dur-fast) var(--ease-out);
  }
  .swatch[aria-checked='true'] .dot {
    box-shadow:
      0 0 0 2.5px var(--surface),
      0 0 0 4.5px var(--sw);
    transform: scale(calc(1 - 0.12 * var(--dur-move)));
  }
  .icons {
    display: grid;
    grid-template-columns: repeat(6, 1fr);
    gap: var(--sp-1);
    justify-items: center;
  }
  .ic {
    position: relative;
    isolation: isolate;
    width: 46px;
    height: 46px;
    border: 0;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--fill-3);
    color: var(--label-2);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: transform var(--dur-press, 0.12s) var(--ease-out);
  }
  /* the picked fill fades in on its own layer (opacity only) */
  .ic::before {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    border-radius: inherit;
    background: var(--psw);
    opacity: 0;
    transition: opacity var(--dur-fast) var(--ease-out);
  }
  .ic:active {
    transform: scale(calc(1 - 0.08 * var(--dur-move, 1)));
  }
  .ic.on::before {
    opacity: 1;
  }
  .ic.on {
    color: #fff;
  }
  .icons.ink .ic.on {
    color: #1d1503;
  }
  .auto {
    display: block;
    margin: 0 auto var(--sp-2);
    min-height: 44px;
    padding: 0 var(--sp-4);
    border: 0;
    background: none;
    font: inherit;
    font-size: var(--fs-subhead);
    color: var(--accent);
    cursor: pointer;
  }
  .auto:active {
    opacity: 0.5;
  }
</style>
