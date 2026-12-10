<!--
  Post-apply watch strip, between the Fans card and the Fan Curve card: "watching… N min left",
  the Keep / Revert question when the watch nudged the curve, and a short verdict when it ends.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import type { PerfWatch } from './watch.svelte';

  let { watch }: { watch: PerfWatch } = $props();

  const s = $derived(watch.s);
  const mmss = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;
  const peaks = $derived(
    s ? [s.max.cpu ? `CPU ${s.max.cpu}°` : '', s.max.gpu ? `GPU ${s.max.gpu}°` : '', s.hotspotMax ? `hotspot ${s.hotspotMax}°` : ''].filter(Boolean).join(' · ') : '',
  );

  let announced = false;
  $effect(() => {
    if (watch.ask && !announced) {
      announced = true;
      haptic('warning');
    }
    if (!watch.ask) announced = false;
  });

  async function revert() {
    haptic('light');
    await watch.revert();
    toast.show('Back to the curve you applied', { icon: 'restart' });
  }
  function keep() {
    haptic('success');
    watch.keep();
    toast.success('Kept the nudged curve', { icon: 'fan' });
  }
</script>

{#if s}
  <section class="watch {watch.ask ? 'ask' : s.finished ? 'done' : 'on'}" aria-live="polite">
    {#if watch.ask}
      <span class="ic warn"><Icon name="thermometer" size={18} stroke={2.2} /></span>
      <div class="txt">
        <b>{watch.message}</b>
        <small>Watching for another {mmss(watch.left)} · {peaks}</small>
      </div>
      <div class="btns">
        <Button size="sm" variant="gray" onclick={revert} loading={watch.busy}>Revert</Button>
        <Button size="sm" variant="filled" onclick={keep} disabled={watch.busy}>Keep</Button>
      </div>
    {:else if s.finished}
      <span class="ic good"><Icon name="check-circle" size={18} stroke={2.2} /></span>
      <div class="txt">
        <b>The new curve held up{s.nudge?.decided ? ' after one nudge' : ''}</b>
        <small>Peaks over 10 minutes: {peaks || 'no readings'}</small>
      </div>
      <Button size="sm" variant="plain" haptic="light" onclick={() => watch.dismiss()}>Done</Button>
    {:else}
      <span class="ic accent"><Icon name="activity" size={18} stroke={2.2} /><i class="pulse"></i></span>
      <div class="txt">
        <b>Watching temperatures · {mmss(watch.left)} left</b>
        <small>{peaks ? `Peaks so far: ${peaks}` : 'I’ll nudge the curve if anything runs hotter than predicted'}</small>
      </div>
      <Button size="sm" variant="plain" haptic="light" onclick={() => watch.stop()}>Stop</Button>
    {/if}
  </section>
{/if}

<style>
  .watch {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 12px var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    animation: ao-rise-in 360ms var(--ease-out) both;
  }
  .watch.ask {
    flex-wrap: wrap;
    box-shadow: var(--shadow-card), inset 0 0 0 1.5px var(--warn);
  }
  .ic {
    position: relative;
    flex: none;
    width: 34px;
    height: 34px;
    border-radius: 50%;
    display: grid;
    place-items: center;
  }
  .ic.warn {
    color: var(--warn);
    background: var(--warn-bg);
  }
  .ic.good {
    color: var(--good);
    background: var(--good-bg);
  }
  .ic.accent {
    color: var(--accent);
    background: var(--accent-soft);
  }
  .pulse {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    box-shadow: 0 0 0 2px var(--accent);
    opacity: 0;
    animation: ring 2.4s var(--ease-out) infinite;
  }
  @keyframes ring {
    0% {
      transform: scale(0.85);
      opacity: 0.5;
    }
    100% {
      transform: scale(1.35);
      opacity: 0;
    }
  }
  :global([data-motion='reduce']) .pulse {
    animation: none;
  }
  .txt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .txt b {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
    line-height: 1.3;
  }
  .txt small {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .btns {
    display: flex;
    gap: var(--sp-2);
    margin-left: auto;
  }
  @media (max-width: 420px) {
    .watch.ask .btns {
      flex-basis: 100%;
      padding-left: calc(34px + var(--sp-3));
    }
  }
</style>
