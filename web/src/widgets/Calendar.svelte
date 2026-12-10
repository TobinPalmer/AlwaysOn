<!--
  Up Next (half): the next timed event with a live countdown.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { topic } from '$lib/core/live.svelte';
  import { timeOfDay } from '$lib/core/format';
  import type { CalendarTopic } from '$lib/types/extras';

  const t = topic<CalendarTopic>('calendar');
  const c = $derived(t.value);
  const next = $derived(c?.next ?? null);
  const later = $derived(c ? c.events.filter((e) => !e.all_day && e.start_ms > (next?.start_ms ?? 0)).length : 0);

  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 20_000);
    return () => clearInterval(id);
  });

  const when = $derived.by(() => {
    if (!next) return '';
    if (next.start_ms <= now) return 'Now';
    const min = Math.round((next.start_ms - now) / 60e3);
    if (min < 60) return `in ${min} min`;
    const d = new Date(next.start_ms);
    const today = new Date(now);
    if (d.toDateString() === today.toDateString()) return timeOfDay(next.start_ms);
    return d.toLocaleDateString([], { weekday: 'short' }) + ' ' + timeOfDay(next.start_ms);
  });
  const soon = $derived(!!next && next.start_ms - now < 15 * 60e3);
</script>

<Card title="Up Next" icon="calendar" tint="bad" to="calendar" stale={t.stale} class="half">
  {#if c}
    {#if next}
      <span class="when num" class:soon>{when}</span>
      <span class="title" style:--dot={next.color ?? 'var(--bad)'}>{next.title}</span>
      <span class="sub num">{timeOfDay(next.start_ms)} – {timeOfDay(next.end_ms)}{later ? ` · ${later} more` : ''}</span>
    {:else}
      <span class="when">Clear</span>
      <span class="sub">Nothing else today</span>
    {/if}
  {:else}
    <Skeleton lines={2} />
  {/if}
</Card>

<style>
  .when {
    margin-top: auto;
    font-size: var(--fs-title2);
    font-weight: var(--w-bold);
    letter-spacing: -0.024em;
    line-height: 1.1;
  }
  .when.soon {
    color: var(--bad);
  }
  .title {
    margin-top: var(--sp-2);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    line-height: 1.25;
  }
  .sub {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
