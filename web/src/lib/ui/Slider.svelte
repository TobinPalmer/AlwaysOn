<!--
  Control-Center slider. Relative drag (grab anywhere, the value follows the finger's movement),
  rubber-band stretch past the ends, a value bubble above the fill edge while dragging, light
  haptic ticks crossing 25/50/75 % and a firmer one at the limits, arrow keys.
    <Slider bind:value={vol} icon="volume" orientation="vertical" onchange={(v) => setVolume(v)} />
    <Slider bind:value variant="line" />               // thin media-scrubber style
    <Slider bind:value variant="line" icon="volume-mute" iconEnd="volume" />   // line with end glyphs
    <Slider bind:value showLabel showValue label="Brightness" icon="sun" />    // visible label + value
    <Slider bind:value tone="accent" … />              // accent-coloured fill instead of the CC white
  In dark mode the block fill is a translucent ~0.86 white (iOS Control Center), not a glaring slab.
  Hitting 0 % / 100 % gives a firmer haptic once (drag and keyboard).
  value is 0..1. `oninput` fires while dragging (coalesce network calls), `onchange` on release.
  VoiceOver reads `label, valueText(v)` (default "45 percent", or `format(v)` when given).
  `bubble={false}` hides the drag bubble (e.g. when the value is already shown inline).
-->
<script lang="ts">
  import Icon from './Icon.svelte';
  import type { IconName } from './icons';
  import { haptic } from '$lib/core/haptics';
  import { rubber, spring, SPRINGS } from '$lib/core/motion';

  interface Props {
    value?: number;
    orientation?: 'horizontal' | 'vertical';
    /** block = big filled Control-Center slab; line = thin track that thickens while dragging */
    variant?: 'block' | 'line';
    icon?: IconName | ((v: number) => IconName);
    /** line variant: glyph after the track (e.g. loud speaker) */
    iconEnd?: IconName;
    label: string;
    /** show the value as text (block horizontal: right side) */
    showValue?: boolean;
    /** show `label` as visible text after the icon (block horizontal). Truncates before it can hit the value. */
    showLabel?: boolean;
    format?: (v: number) => string;
    /** spoken value (aria-valuetext); default `format(v)` if given, else "45 percent" */
    valueText?: (v: number) => string;
    /** show the value bubble while dragging (default true) */
    bubble?: boolean;
    /** fill colour: neutral (CC white / dark label) or the accent */
    tone?: 'neutral' | 'accent';
    step?: number;
    disabled?: boolean;
    oninput?: (v: number) => void;
    onchange?: (v: number) => void;
    class?: string;
    style?: string;
  }

  let {
    value = $bindable(0),
    orientation = 'horizontal',
    variant = 'block',
    icon,
    iconEnd,
    label,
    showValue = false,
    showLabel = false,
    format: formatProp,
    valueText,
    bubble = true,
    tone = 'neutral',
    step = 0.01,
    disabled = false,
    oninput,
    onchange,
    class: cls = '',
    style = '',
  }: Props = $props();

  let el = $state<HTMLDivElement>();
  let dragging = $state(false);
  let stretch = $state(0); // px of overdrag (signed: <0 past min, >0 past max)
  let startV = 0;
  let startP = 0;
  let len = 1;
  let pid = -1;
  let moved = false;
  let anim: { cancel: () => unknown } | null = null;

  const format = $derived(formatProp ?? ((x: number) => `${Math.round(x * 100)}%`));
  const spoken = $derived(valueText ?? (formatProp ? formatProp : (x: number) => `${Math.round(x * 100)} percent`));

  /** haptic for a value change: firm at the ends, light when crossing a quarter mark */
  function tickFor(prev: number, next: number) {
    if ((next === 0 || next === 1) && prev !== next) return haptic('medium');
    for (const q of [0.25, 0.5, 0.75]) {
      if (prev < q !== next < q || (next === q && prev !== q)) return haptic('light');
    }
  }

  const vert = $derived(orientation === 'vertical');
  const v = $derived(Math.max(0, Math.min(1, value ?? 0)));
  const iconName = $derived(typeof icon === 'function' ? icon(v) : icon);

  // stretch → scale along the axis, anchored at the opposite end
  const scale = $derived(1 + Math.abs(stretch) / Math.max(1, len) * 0.9);
  const thin = $derived(variant === 'line');

  function pos(e: PointerEvent) {
    return vert ? -e.clientY : e.clientX;
  }

  function down(e: PointerEvent) {
    if (disabled || e.button > 0) return;
    anim?.cancel();
    stretch = 0;
    const r = el!.getBoundingClientRect();
    len = vert ? r.height : r.width;
    startV = v;
    startP = pos(e);
    pid = e.pointerId;
    moved = false;
    el!.setPointerCapture(pid);
    dragging = true;
  }

  function move(e: PointerEvent) {
    if (!dragging || e.pointerId !== pid) return;
    const raw = startV + (pos(e) - startP) / len;
    if (Math.abs(pos(e) - startP) > 3) moved = true;
    const next = Math.max(0, Math.min(1, Math.round(raw / step) * step));
    const over = raw < 0 ? raw * len : raw > 1 ? (raw - 1) * len : 0;
    stretch = over ? rubber(over, len * 0.6, 0.4) * 0.25 : 0;
    if (next !== value) {
      const prev = value ?? 0;
      value = next;
      oninput?.(next);
      tickFor(prev, next);
    }
  }

  function up(e: PointerEvent) {
    if (!dragging || e.pointerId !== pid) return;
    dragging = false;
    if (stretch) {
      anim = spring({ from: stretch, to: 0, ...SPRINGS.bouncy, restDelta: 0.1, onUpdate: (x) => (stretch = x) });
    }
    if (moved) onchange?.(value);
  }

  function key(e: KeyboardEvent) {
    if (disabled) return;
    const d = { ArrowUp: 0.05, ArrowRight: 0.05, ArrowDown: -0.05, ArrowLeft: -0.05, PageUp: 0.1, PageDown: -0.1 }[e.key];
    let next: number | undefined;
    if (d !== undefined) next = Math.max(0, Math.min(1, v + d));
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = 1;
    if (next === undefined) return;
    e.preventDefault();
    const prev = value;
    value = Math.round(next / step) * step;
    if (value === prev) return;
    tickFor(prev ?? 0, value);
    oninput?.(value);
    onchange?.(value);
  }

  // text/icon contrast flips once the fill passes under them
  const iconOnFill = $derived(vert ? v > 0.16 : v > 0.1);
</script>

<div
  bind:this={el}
  class="slider {orientation} {variant} {cls}"
  class:accent={tone === 'accent'}
  class:has-icon={thin && !vert && !!iconName}
  class:has-end={thin && !vert && !!iconEnd}
  class:dragging
  class:disabled
  style="--v:{v};--s:{scale};{style}"
  role="slider"
  tabindex={disabled ? -1 : 0}
  aria-label={label}
  aria-orientation={orientation}
  aria-valuemin={0}
  aria-valuemax={100}
  aria-valuenow={Math.round(v * 100)}
  aria-valuetext={spoken(v)}
  aria-disabled={disabled || undefined}
  onpointerdown={down}
  onpointermove={move}
  onpointerup={up}
  onpointercancel={up}
  onkeydown={key}
>
  <div class="body" style="transform-origin:{vert ? (stretch < 0 ? 'top' : 'bottom') : stretch < 0 ? 'right' : 'left'}">
    <div class="track">
      <div class="fill"></div>
    </div>
    {#if thin && !vert && iconName}
      <span class="lic start"><Icon name={iconName} size={17} stroke={2} /></span>
    {/if}
    {#if thin && !vert && iconEnd}
      <span class="lic end"><Icon name={iconEnd} size={17} stroke={2} /></span>
    {/if}
    {#if !thin && iconName}
      <span class="icon" class:on={iconOnFill}><Icon name={iconName} size={vert ? 26 : 20} stroke={2} /></span>
    {/if}
    {#if !thin && (showValue || showLabel) && !vert}
      <!-- text is drawn twice: plain, and in the "on fill" colour clipped to the fill, so it always reads -->
      {#each [false, true] as over (over)}
        <span class="text" class:over class:has-icon={!!iconName} aria-hidden="true">
          {#if showLabel}<span class="lbl">{label}</span>{/if}
          {#if showValue}<span class="val num">{format(v)}</span>{/if}
        </span>
      {/each}
    {/if}
  </div>
  {#if bubble && dragging && !disabled}
    <span class="bubble num" aria-hidden="true">{format(v)}</span>
  {/if}
</div>

<style>
  .slider {
    position: relative;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    cursor: grab;
    outline-offset: 3px;
    border-radius: var(--r-card);
  }
  .slider.disabled {
    opacity: 0.4;
    cursor: default;
  }
  .body {
    position: absolute;
    inset: 0;
    transition: transform var(--dur-spring-press) var(--spring-press);
  }
  .horizontal .body {
    transform: scaleX(var(--s)) scaleY(calc(2 - var(--s)));
  }
  .vertical .body {
    transform: scaleY(var(--s)) scaleX(calc(2 - var(--s)));
  }
  .dragging .body {
    transition: none;
  }
  .track {
    position: absolute;
    inset: 0;
    overflow: hidden;
    border-radius: inherit;
    background: var(--fill);
    /* clip children to the rounded rect even while transformed (Safari) */
    -webkit-mask-image: -webkit-radial-gradient(white, black);
    mask-image: radial-gradient(white, black);
  }
  .fill {
    position: absolute;
    inset: 0;
    background: var(--tile-on-bg);
    transition: transform 320ms var(--ease-out);
    will-change: transform;
  }
  .dragging .fill {
    transition: none;
  }
  /* dark: translucent white on the material, like iOS Control Center, instead of a pure-white slab */
  :global([data-theme='dark']) .block .fill {
    background: oklch(1 0 0 / 0.84);
  }
  .block.accent .fill,
  :global([data-theme='dark']) .block.accent .fill {
    background: var(--accent);
  }
  .block.accent .icon.on,
  .block.accent .text.over {
    color: var(--on-accent);
  }
  .horizontal .fill {
    transform: translateX(calc((var(--v) - 1) * 100%));
  }
  .vertical .fill {
    transform: translateY(calc((1 - var(--v)) * 100%));
  }

  /* ----- block ----- */
  .block .body,
  .block .track {
    border-radius: var(--r-card);
  }
  .block .body {
    box-shadow: var(--shadow-card);
  }
  .block.horizontal {
    height: 52px;
  }
  .block.vertical {
    width: 100%;
    height: 100%;
    min-height: 150px;
  }
  .icon {
    position: absolute;
    display: grid;
    place-items: center;
    color: var(--label);
    pointer-events: none;
    transition: color var(--dur-ui) var(--ease-out);
  }
  .icon.on {
    color: var(--tile-on-fg);
  }
  .horizontal .icon {
    left: 16px;
    top: 50%;
    translate: 0 -50%;
  }
  .vertical .icon {
    left: 50%;
    bottom: 18px;
    translate: -50% 0;
  }
  .text {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 16px;
    pointer-events: none;
    font-size: var(--fs-subhead);
    color: var(--label-2);
  }
  .text.has-icon {
    padding-left: 48px;
  }
  .text.over {
    color: var(--tile-on-fg);
    clip-path: inset(0 calc((1 - var(--v)) * 100%) 0 0);
    transition: clip-path 320ms var(--ease-out);
  }
  .dragging .text.over {
    transition: none;
  }
  .lbl {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: var(--w-medium);
    color: var(--label);
  }
  .over .lbl {
    color: inherit;
  }
  .val {
    flex: none;
    margin-left: auto;
    font-weight: var(--w-semibold);
    white-space: nowrap;
  }

  /* ----- line (thin scrubber) ----- */
  .line.horizontal {
    height: 28px;
    border-radius: var(--r-pill);
  }
  .line .track {
    inset: 50% 0 auto 0;
    height: 6px;
    margin-top: -3px;
    border-radius: var(--r-pill);
    background: var(--track);
    transition: transform var(--dur-spring-snappy) var(--spring-snappy);
  }
  .line .fill {
    background: var(--label);
    opacity: 0.9;
  }
  .line.has-icon .track {
    left: 30px;
  }
  .line.has-end .track {
    right: 30px;
  }
  .lic {
    position: absolute;
    top: 50%;
    translate: 0 -50%;
    display: grid;
    place-items: center;
    color: var(--label-3);
    pointer-events: none;
  }
  .lic.start {
    left: 2px;
  }
  .lic.end {
    right: 2px;
  }
  .line.dragging .track {
    transform: scaleY(2);
  }

  /* ----- value bubble (while dragging) ----- */
  .bubble {
    position: absolute;
    z-index: 5;
    bottom: calc(100% + 8px);
    min-width: 44px;
    padding: 4px 10px;
    border-radius: var(--r-pill);
    background: var(--label);
    color: var(--bg);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    line-height: 1.25;
    text-align: center;
    white-space: nowrap;
    box-shadow: var(--shadow-float);
    pointer-events: none;
    transform-origin: 50% 100%;
    animation: bubble-in var(--dur-spring-bouncy, 380ms) var(--spring-bouncy, var(--ease-out)) both;
  }
  /* horizontal: rides the fill edge, clamped so it never leaves the track */
  .horizontal .bubble {
    left: clamp(22px, calc(var(--v) * 100%), calc(100% - 22px));
    translate: -50% 0;
  }
  .vertical .bubble {
    left: 50%;
    translate: -50% 0;
  }
  @keyframes bubble-in {
    from {
      opacity: 0;
      transform: translateY(calc(6px * var(--dur-move))) scale(calc(1 - 0.3 * var(--dur-move)));
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .bubble {
      animation: ao-fade-in 120ms linear both;
    }
  }
  :global([data-motion='reduce']) .bubble {
    animation: ao-fade-in 120ms linear both;
  }
</style>
