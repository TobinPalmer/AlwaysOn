<!--
  Live voice waveform: bars scroll right→left, each one the mic level at that moment.
    <Waveform level={() => dictation.level} />
-->
<script lang="ts">
  let { level, bars = 36, active = true }: { level: () => number; bars?: number; active?: boolean } = $props();

  let hist = $state<number[]>([]);
  $effect.pre(() => {
    if (hist.length !== bars) hist = Array.from({ length: bars }, () => 0.08);
  });

  $effect(() => {
    if (!active) return;
    let raf = 0;
    let last = 0;
    const tick = (t: number) => {
      if (t - last > 55) {
        last = t;
        const v = Math.max(0.08, Math.min(1, level()));
        hist = [...hist.slice(1), v];
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  });
</script>

<div class="wave" aria-hidden="true">
  {#each hist as h, i (i)}
    <span style="transform:scaleY({h.toFixed(3)});opacity:{(0.35 + (i / hist.length) * 0.65).toFixed(2)}"></span>
  {/each}
</div>

<style>
  .wave {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 3px;
    height: 36px;
    width: 100%;
    min-width: 0;
  }
  span {
    flex: 1 1 0;
    max-width: 4px;
    min-width: 2px;
    height: 100%;
    border-radius: var(--r-pill);
    background: var(--accent);
    transform-origin: center;
    transition: transform 90ms linear;
  }
  :global([data-motion='reduce']) span {
    transition: none;
  }
</style>
