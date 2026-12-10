<!--
  AirPods noise control: Off / Transparency / Adaptive / Noise Cancel (iOS Control Center order) as a
  Segmented control with the icon stacked over a one-line label. Icons sit in a fixed-height row at
  the top of each segment so every label shares one baseline. Optimism + rollback live in the page.
    <NoiseControl value={pods.anc} onchange={setAnc} />
-->
<script lang="ts">
  import Segmented from '$lib/ui/Segmented.svelte';
  import type { IconName } from '$lib/ui/icons';
  import type { Anc } from './types';

  interface Props {
    value: Anc;
    disabled?: boolean;
    onchange: (v: Anc) => void;
  }
  let { value, disabled = false, onchange }: Props = $props();

  // wanted icons: 'noise-cancellation', 'transparency', 'adaptive-audio'
  const OPTIONS: { value: Anc; label: string; icon: IconName; hint: string }[] = [
    { value: 'off', label: 'Off', icon: 'power', hint: 'No processing — just your music' },
    { value: 'transparency', label: 'Transparency', icon: 'wind', hint: 'Lets outside sound in naturally' },
    { value: 'adaptive', label: 'Adaptive', icon: 'sparkle', hint: 'Blends both as your surroundings change' },
    { value: 'anc', label: 'Noise Cancel', icon: 'shield', hint: 'Blocks out the world around you' },
  ];
  const hint = $derived(OPTIONS.find((o) => o.value === value)?.hint ?? '');
</script>

<div class="noise" class:disabled>
  <Segmented label="Noise control" options={OPTIONS} {value} onchange={(v: Anc) => v !== value && onchange(v)} />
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
  .noise :global(.seg.md) {
    height: 60px;
    border-radius: 14px;
  }
  .noise :global(.seg .thumb) {
    border-radius: 12px;
  }
  .noise :global(.seg .opt) {
    place-items: stretch;
    padding: 0 2px;
    border-radius: 12px;
  }
  /* icon in a fixed-height row at the top, label on one line underneath — every label lines up */
  .noise :global(.seg .lbl) {
    flex-direction: column;
    justify-content: flex-start;
    align-items: center;
    gap: 5px;
    padding-top: 11px;
    min-width: 0;
    font-size: var(--fs-caption2);
    line-height: 13px;
    white-space: nowrap;
    letter-spacing: -0.01em;
    text-align: center;
  }
  .noise :global(.seg .lbl svg) {
    flex: none;
    width: 18px;
    height: 18px;
  }
  .hint {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-align: center;
  }
</style>
