<!--
  Backlight colour: a row of tuned swatches (keyboard LEDs render pastel and dark colours badly,
  so these are saturated, LED-friendly picks) plus a hue track for anything in between.
  The hue track is a slider: drag / tap anywhere, arrow keys ±5°, Page keys ±30°, Home/End.
  `oninput` fires while dragging (coalesce), `onchange` on release or a swatch tap.
-->
<script lang="ts">
  import Pressable from '$lib/ui/Pressable.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { haptic } from '$lib/core/haptics';
  import { colorName, hexToHsv, hueToHex, isNeutral } from './types';

  interface Props {
    value: string;
    disabled?: boolean;
    oninput?: (hex: string) => void;
    onchange?: (hex: string) => void;
  }
  let { value, disabled = false, oninput, onchange }: Props = $props();

  const SWATCHES = [
    { hex: '#ff3b30', name: 'Red' },
    { hex: '#ff7a1a', name: 'Orange' },
    { hex: '#ffc21a', name: 'Amber' },
    { hex: '#34c759', name: 'Green' },
    { hex: '#2fd5e0', name: 'Cyan' },
    { hex: '#0a84ff', name: 'Blue' },
    { hex: '#ff375f', name: 'Pink' },
    { hex: '#f4f1ea', name: 'White' },
  ];

  /** thumb radius + ring: the hue range runs between the thumb centres at either end */
  const INSET = 14;
  const SPECTRUM = `linear-gradient(90deg, ${Array.from({ length: 13 }, (_, i) => `${hueToHex(Math.min(359, i * 30))} calc(${INSET}px + (100% - ${INSET * 2}px) * ${(i / 12).toFixed(4)})`).join(', ')})`;

  let dragHue = $state<number | null>(null);
  const hue = $derived(dragHue ?? hexToHsv(value).h);
  const neutral = $derived(isNeutral(value));
  const current = $derived(value.toLowerCase());
  const matched = $derived(SWATCHES.some((s) => s.hex === current));

  let track = $state<HTMLDivElement>();
  let lastTick = -1;
  function hueAt(clientX: number) {
    const r = track!.getBoundingClientRect();
    return Math.max(0, Math.min(359, ((clientX - r.left - INSET) / (r.width - INSET * 2)) * 359));
  }
  function emit(h: number, final: boolean) {
    const hex = hueToHex(h);
    const bucket = Math.floor(h / 30);
    if (bucket !== lastTick) {
      lastTick = bucket;
      haptic('tick');
    }
    if (final) onchange?.(hex);
    else oninput?.(hex);
  }
  function down(e: PointerEvent) {
    if (disabled || !track) return;
    track.setPointerCapture(e.pointerId);
    lastTick = Math.floor(hue / 30);
    dragHue = hueAt(e.clientX);
    emit(dragHue, false);
  }
  function move(e: PointerEvent) {
    if (dragHue == null) return;
    dragHue = hueAt(e.clientX);
    emit(dragHue, false);
  }
  function up(e: PointerEvent) {
    if (dragHue == null) return;
    const h = hueAt(e.clientX);
    dragHue = null;
    emit(h, true);
  }
  function key(e: KeyboardEvent) {
    if (disabled) return;
    const step = e.key === 'PageUp' || e.key === 'PageDown' ? 30 : 5;
    let h = hue;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'PageUp') h = (h + step) % 360;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown' || e.key === 'PageDown') h = (h - step + 360) % 360;
    else if (e.key === 'Home') h = 0;
    else if (e.key === 'End') h = 359;
    else return;
    e.preventDefault();
    emit(h, true);
  }
  function pick(hex: string) {
    if (hex === current) return;
    haptic('select');
    onchange?.(hex);
  }
</script>

<div class="picker" class:disabled>
  <div class="swatches" role="listbox" aria-label="Backlight colour">
    {#each SWATCHES as s (s.hex)}
      <Pressable class="sw" role="option" selected={s.hex === current} label={s.name} haptic={false} onclick={() => pick(s.hex)} {disabled}>
        <span class="dot" class:light={s.name === 'White'} style="--c:{s.hex}">
          {#if s.hex === current}<Icon name="check" size={14} stroke={3} />{/if}
        </span>
      </Pressable>
    {/each}
  </div>

  <div class="hue-row">
    <div
      bind:this={track}
      class="track"
      role="slider"
      tabindex={disabled ? -1 : 0}
      aria-label="Hue"
      aria-valuemin={0}
      aria-valuemax={359}
      aria-valuenow={Math.round(hue)}
      aria-valuetext={colorName(hueToHex(hue))}
      aria-disabled={disabled}
      onpointerdown={down}
      onpointermove={move}
      onpointerup={up}
      onpointercancel={up}
      onkeydown={key}
      style="background:{SPECTRUM}"
    >
      <span class="thumb" class:ghost={neutral && dragHue == null} class:dragging={dragHue != null} style="--x:{hue / 359};--c:{hueToHex(hue)}"></span>
    </div>
    <span class="cur" style="--c:{value}" class:light={neutral} aria-hidden="true"></span>
  </div>
  <p class="cap num">{matched ? (SWATCHES.find((s) => s.hex === current)?.name ?? '') : colorName(value)}<span class="hex">{value.toUpperCase()}</span></p>
</div>

<style>
  .picker.disabled {
    opacity: 0.45;
    pointer-events: none;
  }
  .swatches {
    display: grid;
    grid-template-columns: repeat(8, 1fr);
    gap: var(--sp-1);
    margin: 0 calc(-1 * var(--sp-1));
  }
  .swatches :global(.sw) {
    display: grid;
    place-items: center;
    min-height: 44px;
    border-radius: var(--r-pill);
  }
  .dot {
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: var(--c);
    display: grid;
    place-items: center;
    color: #fff;
    box-shadow: inset 0 0 0 0.5px oklch(0 0 0 / 0.12);
    transition: transform var(--dur-spring-press) var(--spring-press);
  }
  .dot.light {
    color: oklch(0.25 0 0);
    box-shadow: inset 0 0 0 1px var(--separator);
  }
  .swatches :global(.sw[aria-selected='true'] .dot) {
    box-shadow:
      0 0 0 2px var(--surface),
      0 0 0 4px var(--c);
  }
  .swatches :global(.sw[aria-selected='true'] .dot.light) {
    box-shadow:
      0 0 0 2px var(--surface),
      0 0 0 4px var(--label-3);
  }
  .hue-row {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin-top: var(--sp-3);
  }
  .track {
    position: relative;
    flex: 1;
    height: 28px;
    border-radius: var(--r-pill);
    /* the spectrum (inline style) is the control itself — what you pick from — not decoration */
    box-shadow: inset 0 0 0 0.5px oklch(0 0 0 / 0.14);
    touch-action: none;
    cursor: pointer;
    outline: none;
  }
  .track:focus-visible {
    box-shadow:
      inset 0 0 0 0.5px oklch(0 0 0 / 0.14),
      0 0 0 3px var(--accent-soft);
  }
  .thumb {
    position: absolute;
    top: 50%;
    left: calc(14px + var(--x) * (100% - 28px));
    width: 24px;
    height: 24px;
    margin: -12px 0 0 -12px;
    border-radius: 50%;
    background: var(--c);
    box-shadow:
      0 0 0 3px #fff,
      0 1px 6px oklch(0 0 0 / 0.35);
    transition:
      transform var(--dur-spring-press) var(--spring-press),
      opacity var(--dur-ui) var(--ease-out);
  }
  .thumb.dragging {
    transform: scale(1.18);
  }
  .thumb.ghost {
    opacity: 0.45;
  }
  .cur {
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: var(--c);
    box-shadow: inset 0 0 0 0.5px oklch(0 0 0 / 0.14);
    flex-shrink: 0;
  }
  .cur.light {
    box-shadow: inset 0 0 0 1px var(--separator);
  }
  .cap {
    display: flex;
    justify-content: space-between;
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .hex {
    color: var(--label-3);
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
  }
</style>
