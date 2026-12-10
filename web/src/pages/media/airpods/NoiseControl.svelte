<!--
  AirPods noise control: Off / Noise Cancellation / Transparency / Adaptive as a Segmented control
  with the icon stacked over the label (Control Center style). Optimism + rollback live in the page.
    <NoiseControl value={pods.anc} busy={ancBusy} onchange={setAnc} />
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
    { value: 'anc', label: 'Noise Cancellation', icon: 'shield', hint: 'Blocks out the world around you' },
    { value: 'transparency', label: 'Transparency', icon: 'wind', hint: 'Lets outside sound in naturally' },
    { value: 'adaptive', label: 'Adaptive', icon: 'sparkle', hint: 'Blends both as your surroundings change' },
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
    height: 62px;
    border-radius: 14px;
  }
  .noise :global(.seg .thumb) {
    border-radius: 12px;
  }
  .noise :global(.seg .opt) {
    padding: 0 2px;
    border-radius: 12px;
  }
  .noise :global(.seg .lbl) {
    flex-direction: column;
    gap: 4px;
    font-size: var(--fs-caption2);
    line-height: 1.15;
    white-space: normal;
    text-align: center;
    text-wrap: balance;
  }
  .hint {
    margin: 0;
    font-size: var(--fs-footnote);
    color: var(--label-2);
    text-align: center;
  }
</style>
