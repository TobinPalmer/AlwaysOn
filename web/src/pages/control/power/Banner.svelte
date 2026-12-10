<!--
  On-page Live Activity for a scheduled power action: a countdown ring (progress from the
  original `delay_s`), the big clock, what happens after (idle guard / wake timer / WOL), and
  +15 min / Cancel. Exposes its element so the page can show the compact nav pill once it
  scrolls away.
-->
<script lang="ts">
  import Ring from '$lib/ui/Ring.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { timeOfDay } from '$lib/core/format';
  import { OPS, bigClock, dayWord, relParts, type PowerScheduledX, type WakeInfo } from '../power';

  interface Props {
    sched: PowerScheduledX;
    now: number;
    wake?: WakeInfo | null;
    cancelling?: boolean;
    extending?: boolean;
    onextend: () => void;
    oncancel: () => void;
    el?: HTMLElement | null;
  }
  let { sched, now, wake = null, cancelling = false, extending = false, onextend, oncancel, el = $bindable(null) }: Props = $props();

  const meta = $derived(OPS[sched.action]);
  const remain = $derived(Math.max(0, Math.round((sched.at_ms - now) / 1000)));
  // real agents report the original delay (`delay_s`); older ones only `in_s` (time left when published)
  const total = $derived(Math.max(1, sched.delay_s ?? sched.in_s, remain));
  const tone = $derived(meta.danger ? 'var(--bad)' : meta.tone === 'cool' ? 'var(--cool)' : 'var(--accent)');
  /** the countdown carries the relative part, so the headline is just the clock time — "tomorrow" only past a night / beyond 6 h */
  const headline = $derived.by(() => {
    const p = relParts(sched.at_ms, now);
    return p.sep === ' · ' ? `${meta.label} at ${p.time}`.replace(' at tomorrow ', ' tomorrow at ') : `${meta.label} ${p.lead} at ${p.time}`;
  });
  const after = $derived.by(() => {
    const bits: string[] = [];
    if (sched.require_idle_s) bits.push('waits until you’re away');
    if (sched.wake_at_ms) bits.push(`wakes ${dayWord(sched.wake_at_ms, now)} at ${timeOfDay(sched.wake_at_ms)}`);
    else if (sched.action === 'shutdown' && wake?.wol.armed) bits.push('Wake-on-LAN ready');
    return bits.join(' · ');
  });
</script>

<section class="banner surface" bind:this={el} style="--c:{tone}" aria-label="{meta.label} scheduled">
  <Ring value={remain / total} size={76} stroke={7} color={tone} label="Time remaining">
    <span class="ic"><Icon name={meta.icon} size={24} stroke={2.1} /></span>
  </Ring>
  <div class="body" aria-live="off">
    <span class="k">{headline}</span>
    <span class="t metric" role="timer" aria-label="{bigClock(remain)} left">{bigClock(remain)}</span>
    {#if after}<span class="a">{after}</span>{/if}
  </div>
  <div class="acts">
    <Button variant="gray" size="sm" icon="plus" loading={extending} onclick={onextend}>15 min</Button>
    <Button variant="tinted" size="sm" icon="close" loading={cancelling} onclick={oncancel}>Cancel</Button>
  </div>
</section>

<style>
  .banner {
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: center;
    gap: var(--sp-3) var(--sp-4);
    padding: var(--sp-4);
    border-radius: var(--r-card);
    box-shadow: var(--shadow-card);
    animation: ao-rise-in 420ms var(--ease-out) backwards;
    scroll-margin-top: 120px;
  }
  .ic {
    display: grid;
    place-items: center;
    color: var(--c);
  }
  .body {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .k {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .t {
    font-size: 40px;
    line-height: 1.05;
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.02em;
    color: var(--label);
  }
  .a {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .acts {
    grid-column: 1 / -1;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-2);
  }
</style>
