<!--
  Level waveform (Voice Memos style): mirrored rounded bars from a rolling level history, newest on
  the right. Empty slots show as resting dots so the strip reads as "waiting for sound".
    <Waveform data={mic.history} color="var(--warn)" />
-->
<script lang="ts">
  interface Props {
    /** 0..1 levels, oldest first */
    data: number[];
    slots?: number;
    color?: string;
    height?: number;
    /** levels below this read as silence (room tone) */
    floor?: number;
    label?: string;
  }
  let { data, slots = 44, color = 'var(--accent)', height = 64, floor = 0.1, label = 'Sound level' }: Props = $props();

  const bars = $derived.by(() => {
    const d = data.slice(-slots);
    const pad = slots - d.length;
    return Array.from({ length: slots }, (_, i) => {
      if (i < pad) return -1;
      const v = Math.max(0, (d[i - pad] - floor) / (1 - floor));
      return Math.min(1, Math.pow(v, 0.8) * 1.15);
    });
  });
  const peak = $derived(Math.round(Math.max(0, ...data.slice(-8)) * 100));
</script>

<div class="wave" style="--c:{color}; height:{height}px" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={peak}>
  {#each bars as v, i (i)}
    <span class="bar" class:rest={v < 0} style="transform: scaleY({v < 0 ? 0.07 : Math.max(0.07, v)})"></span>
  {/each}
</div>

<style>
  .wave {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 2px;
    width: 100%;
  }
  .bar {
    flex: 1 1 0;
    max-width: 5px;
    height: 100%;
    border-radius: 3px;
    background: var(--c);
    transform-origin: center;
    transition: transform 140ms var(--ease-out);
  }
  .bar.rest {
    background: var(--label-4);
    opacity: 0.5;
  }
  :global([data-motion='reduce']) .bar {
    transition: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .bar {
      transition: none;
    }
  }
</style>
