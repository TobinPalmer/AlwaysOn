<!--
  Post-apply watch UI.
    · While watching: a compact "live activity" pill pinned above the tab bar (portal, so it stays put
      while you scroll or open sheets): a progress ring, live temps vs the limit, time left, Stop.
    · After an auto-revert: an inline card that says what happened, with Apply Again.
    · After a clean run: a short verdict with Done.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import { portal } from '$lib/core/motion';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import type { PerfWatch } from './watch.svelte.js';

  let { watch }: { watch: PerfWatch } = $props();

  const s = $derived(watch.s);
  const mmss = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;
  const peaks = $derived(
    s ? [s.max.cpu ? `CPU ${s.max.cpu}°` : '', s.max.gpu ? `GPU ${s.max.gpu}°` : '', s.hotspotMax ? `hotspot ${s.hotspotMax}°` : ''].filter(Boolean).join(' · ') : '',
  );
  const live = $derived.by(() => {
    const l = s?.last;
    if (!s || !l) return 'Waiting for readings';
    const parts: string[] = [];
    if (s.curves.cpu && l.cpu != null) parts.push(`CPU ${Math.round(l.cpu)}°/${watch.limitFor('cpu')}°`);
    if (s.curves.gpu && l.gpu != null) parts.push(`GPU ${Math.round(l.gpu)}°/${watch.limitFor('gpu')}°`);
    return parts.join(' · ') || 'Waiting for readings';
  });
  const R = 9;
  const C = 2 * Math.PI * R;

  async function again() {
    haptic('medium');
    if (await watch.reapply()) toast.show('New curve applied again — still watching', { icon: 'fan' });
  }
  function stop() {
    haptic('light');
    watch.stop();
  }
</script>

{#if s?.reverted}
  <section class="watch warnc" aria-live="polite">
    <span class="ic warn"><Icon name="restart" size={18} stroke={2.2} /></span>
    <div class="txt">
      <b>Reverted to your previous curve</b>
      <small>{s.reverted.sensor} reached {s.reverted.temp}°, above the {s.reverted.limit}° the new curve was predicted to hold.</small>
    </div>
    <div class="btns">
      <Button size="sm" variant="gray" haptic="light" onclick={() => watch.stop()} disabled={watch.busy}>OK</Button>
      <Button size="sm" variant="tinted" onclick={again} loading={watch.busy}>Apply Again</Button>
    </div>
  </section>
{:else if s?.finished}
  <section class="watch" aria-live="polite">
    <span class="ic good"><Icon name="check-circle" size={18} stroke={2.2} /></span>
    <div class="txt">
      <b>The new curve held up</b>
      <small>Peaks over 10 minutes: {peaks || 'no readings'}</small>
    </div>
    <Button size="sm" variant="plain" haptic="light" onclick={() => watch.dismiss()}>Done</Button>
  </section>
{:else if s}
  <div class="pill-wrap" use:portal>
    <div class="pill" role="status" aria-live="polite" aria-label="Watching temperatures, {mmss(watch.left)} left">
      <span class="ring" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="24" height="24">
          <circle cx="12" cy="12" r={R} class="bg" />
          <circle cx="12" cy="12" r={R} class="fg" stroke-dasharray={C} stroke-dashoffset={C * watch.progress} />
        </svg>
        <i class="dot"></i>
      </span>
      <span class="p-txt">
        <b>Watching temps <span class="num">{mmss(watch.left)}</span></b>
        <small class="num">{live}</small>
      </span>
      <Pressable class="p-x" label="Stop watching" haptic={false} onclick={stop}><Icon name="close" size={13} stroke={2.6} /></Pressable>
    </div>
  </div>
{/if}

<style>
  .watch {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--sp-3);
    padding: 12px var(--sp-4);
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    animation: ao-rise-in 360ms var(--ease-out) both;
  }
  .watch.warnc {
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
    line-height: 1.35;
  }
  .btns {
    display: flex;
    gap: var(--sp-2);
    margin-left: auto;
  }
  @media (max-width: 480px) {
    .warnc .btns {
      flex-basis: 100%;
      padding-left: calc(34px + var(--sp-3));
    }
  }

  /* live-activity pill */
  .pill-wrap {
    position: fixed;
    left: 0;
    right: 0;
    bottom: var(--tabbar-space);
    z-index: 40;
    display: flex;
    justify-content: center;
    pointer-events: none;
  }
  .pill {
    pointer-events: auto;
    display: flex;
    align-items: center;
    gap: 10px;
    max-width: calc(100vw - 32px);
    padding: 7px 8px 7px 9px;
    border-radius: var(--r-pill);
    background: color-mix(in oklab, var(--surface) 82%, transparent);
    backdrop-filter: blur(20px) saturate(1.6);
    -webkit-backdrop-filter: blur(20px) saturate(1.6);
    box-shadow: 0 6px 24px rgb(0 0 0 / 0.18), inset 0 0 0 0.5px var(--separator);
    animation: pill-in 420ms var(--spring-snappy, var(--ease-out)) both;
  }
  @keyframes pill-in {
    from {
      opacity: 0;
      transform: translateY(12px) scale(0.94);
    }
  }
  .ring {
    position: relative;
    flex: none;
    width: 24px;
    height: 24px;
  }
  .ring svg {
    display: block;
    transform: rotate(-90deg);
  }
  .ring circle {
    fill: none;
    stroke-width: 2.5;
  }
  .ring .bg {
    stroke: var(--fill-2);
  }
  .ring .fg {
    stroke: var(--accent);
    stroke-linecap: round;
    transition: stroke-dashoffset 1s linear;
  }
  .dot {
    position: absolute;
    inset: 8px;
    border-radius: 50%;
    background: var(--accent);
    animation: breathe 2s ease-in-out infinite;
  }
  @keyframes breathe {
    50% {
      opacity: 0.35;
      transform: scale(0.7);
    }
  }
  .p-txt {
    display: flex;
    flex-direction: column;
    min-width: 0;
    line-height: 1.2;
  }
  .p-txt b {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label);
    white-space: nowrap;
  }
  .p-txt b .num {
    color: var(--label-3);
    font-weight: var(--w-medium);
    margin-left: 4px;
  }
  .p-txt small {
    font-size: var(--fs-caption2);
    color: var(--label-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pill :global(.p-x) {
    flex: none;
    width: 26px;
    height: 26px;
    display: grid !important;
    place-items: center;
    border-radius: 50%;
    background: var(--fill-2);
    color: var(--label-2);
  }
  :global([data-motion='reduce']) .dot,
  :global([data-motion='reduce']) .pill,
  :global([data-motion='reduce']) .watch {
    animation: none;
  }
</style>
