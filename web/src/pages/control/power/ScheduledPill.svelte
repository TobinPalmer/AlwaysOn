<!--
  Live-Activity–style countdown pill for a scheduled shutdown / restart / sleep. Self-contained:
  subscribes to the `power` topic and renders nothing while nothing is scheduled.

    <ScheduledPill />                          (nav bar of every page; hides itself on Power)
    <ScheduledPill onPower show={!bannerOnScreen} onclick={scrollToBanner} />   (Power's compact bar)

  Tap opens Power (or runs `onclick`). Ticks once a second only while a schedule exists and the
  page is visible.
-->
<script lang="ts">
  import { topic } from '$lib/core/live.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { timeOfDay } from '$lib/core/format';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Ring from '$lib/ui/Ring.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { OPS, bigClock, type PowerX } from '../power';
  import { ticker } from './clock.svelte.js';

  interface Props {
    /** set when rendered by the Power page itself (otherwise the pill hides on Power) */
    onPower?: boolean;
    /** extra visibility gate (e.g. only once the on-page banner scrolls away) */
    show?: boolean;
    onclick?: () => void;
  }
  let { onPower = false, show = true, onclick }: Props = $props();

  const power = topic<PowerX>('power');
  const sched = $derived(power.value?.scheduled ?? null);
  const clock = ticker(() => !!sched);
  const remain = $derived(sched ? Math.max(0, Math.round((sched.at_ms - clock.now) / 1000)) : 0);
  const total = $derived(sched ? Math.max(1, sched.delay_s ?? sched.in_s, remain) : 1);
  const here = $derived(nav.current?.route.path === 'power');
  const visible = $derived(!!sched && remain > 0 && show && (onPower || !here));
  const meta = $derived(sched ? OPS[sched.action] : null);
  const tone = $derived(meta?.danger ? 'var(--bad)' : meta?.tone === 'cool' ? 'var(--cool)' : 'var(--accent)');

  function open() {
    haptic('light');
    if (onclick) onclick();
    else nav.push('power');
  }
</script>

{#if visible && sched && meta}
  <Pressable
    class="ao-sched-pill"
    label="{meta.label} in {bigClock(remain)}, at {timeOfDay(sched.at_ms)}. Open Power"
    haptic={false}
    onclick={open}
    style="--c:{tone}"
  >
    <Ring value={remain / total} size={22} stroke={2.5} color={tone}>
      <span class="ic"><Icon name={meta.icon} size={11} stroke={2.6} /></span>
    </Ring>
    <span class="t metric">{bigClock(remain)}</span>
  </Pressable>
{/if}

<style>
  :global(.ao-sched-pill) {
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 11px 0 4px;
    border-radius: var(--r-pill);
    background: color-mix(in srgb, var(--c) 16%, transparent);
    color: var(--c);
    animation: pill-in 420ms var(--ease-out) backwards;
    flex: none;
  }
  .ic {
    display: grid;
    place-items: center;
  }
  .t {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.01em;
  }
  @keyframes pill-in {
    from {
      opacity: 0;
      transform: scale(0.6);
    }
  }
  :global([data-motion='reduce']) :global(.ao-sched-pill) {
    animation: none;
  }
</style>
