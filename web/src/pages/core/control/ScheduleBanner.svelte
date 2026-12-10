<!--
  Scheduled power action banner: "Restart at 3:00 AM · in 5 h 12 min", a progress bar that fills
  toward the deadline (from power.scheduled.delay_s/scheduled_ms, or the delay we sent when the
  agent omits them), and Cancel → POST /power/cancel.
-->
<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import Button from '$lib/ui/Button.svelte';
  import { duration, timeOfDay } from '$lib/core/format';
  import type { IconName } from '$lib/ui/icons';
  import type { PowerScheduled } from '$lib/types/system';
  import { recalled } from './schedule';

  interface Props {
    sched: PowerScheduled;
    busy?: boolean;
    oncancel: () => void;
  }
  let { sched, busy = false, oncancel }: Props = $props();

  const LABEL: Record<string, { t: string; icon: IconName }> = {
    restart: { t: 'Restart', icon: 'restart' },
    shutdown: { t: 'Shut down', icon: 'power' },
    sleep: { t: 'Sleep', icon: 'sleep' },
    hibernate: { t: 'Hibernate', icon: 'moon' },
    display_off: { t: 'Display off', icon: 'display-off' },
    lock: { t: 'Lock', icon: 'lock' },
    logout: { t: 'Sign out', icon: 'sign-out' },
  };
  const l = $derived(LABEL[sched.action] ?? { t: 'Scheduled', icon: 'clock' as IconName });

  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(id);
  });

  const total = $derived.by(() => {
    if (sched.delay_s) return sched.delay_s * 1000;
    if (sched.scheduled_ms) return Math.max(1, sched.at_ms - sched.scheduled_ms);
    const r = recalled(sched.at_ms);
    return r ? Math.max(1, sched.at_ms - r.scheduled_ms) : Math.max(1, sched.in_s * 1000);
  });
  const left = $derived(Math.max(0, sched.at_ms - now));
  const progress = $derived(Math.min(1, Math.max(0, 1 - left / total)));
  const soon = $derived(left < 5 * 60_000);
</script>

<div class="banner surface" class:soon role="status">
  <span class="bi"><Icon name={l.icon} size={18} stroke={2} /></span>
  <span class="bt">
    <b>{l.t} at {timeOfDay(sched.at_ms)}</b>
    <span class="num">in {left < 60_000 ? `${Math.ceil(left / 1000)} s` : duration(left / 1000)}</span>
  </span>
  <Button size="sm" variant="tinted" disabled={busy} onclick={oncancel}>Cancel</Button>
  <span class="bar" aria-hidden="true"><span class="fill" style="transform: scaleX({progress})"></span></span>
</div>

<style>
  .banner {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 12px 12px 15px 14px;
    border-radius: var(--r-card);
    overflow: hidden;
  }
  .bi {
    width: 34px;
    height: 34px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--warn-bg);
    color: var(--warn);
    flex-shrink: 0;
  }
  .soon .bi {
    background: var(--bad-bg);
    color: var(--bad);
  }
  .bt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .bt b {
    font-size: var(--fs-subhead);
    color: var(--label);
    font-weight: var(--w-semibold);
  }
  .bar {
    position: absolute;
    left: 14px;
    right: 14px;
    bottom: 6px;
    height: 3px;
    border-radius: 2px;
    background: var(--track);
    overflow: hidden;
  }
  .fill {
    position: absolute;
    inset: 0;
    background: var(--warn);
    transform-origin: left;
    transition: transform 1s linear;
  }
  .soon .fill {
    background: var(--bad);
  }
</style>
