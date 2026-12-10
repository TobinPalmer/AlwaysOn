<!--
  AirPods noise control: Off / Transparency / Adaptive / Noise Cancel (iOS Control Center order) as a
  segmented control with a noise-control glyph stacked over a one-line label. The glyphs are page-local
  (glyphs.ts: a listener, outside sound, and a solid / porous / half-and-half wall) because the shared
  icon set has none. Same look and sliding thumb as lib/ui Segmented, which only takes shared icons.
  Optimism + rollback live in the page.
    <NoiseControl value={pods.anc} onchange={setAnc} />
-->
<script lang="ts">
  import Pressable from '$lib/ui/Pressable.svelte';
  import NoiseGlyph from './NoiseGlyph.svelte';
  import type { NoiseGlyphName } from './glyphs';
  import type { Anc } from './types';

  interface Props {
    value: Anc;
    disabled?: boolean;
    onchange: (v: Anc) => void;
  }
  let { value, disabled = false, onchange }: Props = $props();

  const OPTIONS: { value: Anc; label: string; glyph: NoiseGlyphName; hint: string }[] = [
    { value: 'off', label: 'Off', glyph: 'off', hint: 'No processing — just your music' },
    { value: 'transparency', label: 'Transparency', glyph: 'transparency', hint: 'Lets outside sound in naturally' },
    { value: 'adaptive', label: 'Adaptive', glyph: 'adaptive', hint: 'Blends both as your surroundings change' },
    { value: 'anc', label: 'Noise Cancel', glyph: 'anc', hint: 'Blocks out the world around you' },
  ];
  const index = $derived(Math.max(0, OPTIONS.findIndex((o) => o.value === value)));
  const hint = $derived(OPTIONS[index]?.hint ?? '');
</script>

<div class="noise" class:disabled>
  <div class="seg" role="tablist" aria-label="Noise control" style="--n:{OPTIONS.length}; --i:{index}">
    <span class="thumb" aria-hidden="true"></span>
    {#each OPTIONS as o (o.value)}
      <Pressable class="opt" role="tab" selected={o.value === value} haptic="select" feedback="none" {disabled} onclick={() => o.value !== value && onchange(o.value)}>
        <span class="lbl" class:on={o.value === value}>
          <NoiseGlyph name={o.glyph} size={20} stroke={1.8} />
          {o.label}
        </span>
      </Pressable>
    {/each}
  </div>
  <p class="hint" aria-live="polite">{hint}</p>
</div>

<style>
  .noise {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .noise.disabled {
    opacity: 0.5;
    pointer-events: none;
  }
  .seg {
    position: relative;
    display: grid;
    grid-template-columns: repeat(var(--n), 1fr);
    height: 62px;
    padding: 2px;
    border-radius: 14px;
    background: var(--fill-2);
    isolation: isolate;
  }
  .thumb {
    position: absolute;
    z-index: -1;
    top: 2px;
    bottom: 2px;
    left: 2px;
    width: calc((100% - 4px) / var(--n));
    border-radius: 12px;
    background: var(--surface);
    box-shadow:
      0 3px 8px oklch(0 0 0 / 0.12),
      0 0 0 0.5px oklch(0 0 0 / 0.04);
    transform: translateX(calc(var(--i) * 100%));
    transition: transform var(--dur-spring-snappy) var(--spring-snappy);
  }
  :global([data-theme='dark']) .thumb {
    background: oklch(0.42 0.008 var(--hue));
  }
  .seg :global(.opt) {
    display: grid;
    height: 100%;
    min-width: 0;
    padding: 0 2px;
    border-radius: 12px;
  }
  /* glyph in a fixed-height row at the top, label on one line underneath — every label lines up */
  .lbl {
    display: flex;
    flex-direction: column;
    justify-content: flex-start;
    align-items: center;
    gap: 5px;
    padding-top: 10px;
    min-width: 0;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    line-height: 13px;
    letter-spacing: -0.01em;
    white-space: nowrap;
    color: var(--label-2);
    transition: color var(--dur-fast) var(--ease-out);
  }
  .lbl.on {
    color: var(--label);
  }
  .lbl.on :global(svg) {
    color: var(--accent);
  }
  :global(.opt[data-pressed]) .lbl {
    opacity: 0.6;
  }
  :global([data-motion='reduce']) .thumb {
    transition: none;
  }
  .hint {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-align: center;
  }
</style>
