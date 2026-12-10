<!--
  Up Next: the next timed event with a live countdown (topic `calendar`).
  small  — top-anchored: relative time while it's close ("in 12 min", "in 3 h"), or — more than 6 h out —
           the absolute start ("Tomorrow" eyebrow over "9:00 AM"); then title, a sub line, and "+2 more".
  medium — while an event runs: "Now · 18 min left" with a progress bar; plus the following event.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import { timeOfDay } from '$lib/core/format';
  import type { CalendarEvent, CalendarTopic } from '$lib/types/extras';
  import type { WidgetProps } from './index';

  let { size = 'small' }: WidgetProps = $props();
  const small = $derived(size === 'small');

  const t = topic<CalendarTopic>('calendar');
  const c = $derived(t.value);
  const next = $derived(c?.next ?? null);
  // "+N more" = the rest of that same day, not the whole window
  const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();
  const later = $derived(c && next ? c.events.filter((e) => !e.all_day && e.start_ms > next.start_ms && sameDay(e.start_ms, next.start_ms)).length : 0);
  const after = $derived.by((): CalendarEvent | null => {
    if (!c || !next) return null;
    const pool = c.upcoming?.length ? c.upcoming : c.events;
    return pool.filter((e) => !e.all_day && e.id !== next.id && e.start_ms >= next.start_ms).sort((a, b) => a.start_ms - b.start_ms)[0] ?? null;
  });

  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 20_000);
    return () => clearInterval(id);
  });

  const dayLabel = (ms: number) => {
    const d = new Date(ms);
    const today = new Date(now);
    if (d.toDateString() === today.toDateString()) return timeOfDay(ms);
    const tmr = new Date(now + 86_400_000);
    if (d.toDateString() === tmr.toDateString()) return `Tomorrow ${timeOfDay(ms)}`;
    return d.toLocaleDateString([], { weekday: 'short' }) + ' ' + timeOfDay(ms);
  };
  const mins = (ms: number) => {
    const m = Math.max(1, Math.round(ms / 60e3));
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
  };

  const running = $derived(!!next && next.start_ms <= now && now < next.end_ms);
  const progress = $derived(running && next ? (now - next.start_ms) / Math.max(1, next.end_ms - next.start_ms) : 0);
  const when = $derived.by(() => {
    if (!next) return '';
    if (next.start_ms <= now) return small ? 'Now' : `Now · ${mins(next.end_ms - now)} left`;
    const min = Math.round((next.start_ms - now) / 60e3);
    if (min < 60) return `in ${Math.max(1, min)} min`;
    // the day only — the clock time is on the line below in every size, so don't repeat it
    return dayWord(next.start_ms);
  });
  /** small: the headline is the day ("Today", "Tomorrow", "Fri"), so the sub line carries only the clock time */
  const dayWord = (ms: number) => {
    const d = new Date(ms);
    // later today: "in 2 h" reads faster than repeating the clock time
    if (d.toDateString() === new Date(now).toDateString()) return ms - now > 6 * 3600e3 ? 'Later today' : `in ${Math.round((ms - now) / 3600e3)} h`;
    if (d.toDateString() === new Date(now + 86_400_000).toDateString()) return 'Tomorrow';
    return d.toLocaleDateString([], { weekday: 'long' });
  };
  /** small sub line: start time, or "until 9:15 AM" while it runs */
  const smallSub = $derived(!next ? '' : running ? `until ${timeOfDay(next.end_ms)}` : timeOfDay(next.start_ms));
  /** more than 6 h away, a countdown ("in 8 h") is noise — show when it actually starts */
  const far = $derived(!!next && !running && next.start_ms - now > 6 * 3600e3);
  const farDay = (ms: number) => {
    const d = new Date(ms);
    if (d.toDateString() === new Date(now).toDateString()) return 'Today';
    if (d.toDateString() === new Date(now + 86_400_000).toDateString()) return 'Tomorrow';
    return d.toLocaleDateString([], { weekday: 'long' });
  };
  /** far: the hero already carries the start time, so the sub line gives the place or the end */
  const farSub = $derived(!next ? '' : next.location || `until ${timeOfDay(next.end_ms)}`);
  const soon = $derived(!!next && next.start_ms - now < 15 * 60e3);
</script>

<Card title="Up Next" icon="calendar" tint="bad" to="calendar" stale={t.stale} class={small ? 'half' : ''}>
  {#if c}
    {#if next}
      {#if small}
        {#if far}
          <span class="day">{farDay(next.start_ms)}</span>
          <span class="when num">{timeOfDay(next.start_ms)}</span>
        {:else}
          <span class="when num" class:soon>{when}</span>
        {/if}
        <span class="title" class:one={!!later}>{next.title}</span>
        <span class="sub num">{far ? farSub : smallSub}</span>
        {#if later}<span class="more num">+{later} more</span>{/if}
      {:else}
        <div class="ev" style:--ev={next.color ?? 'var(--bad)'}>
          <span class="when num" class:soon>{when}</span>
          <span class="title">{next.title}</span>
          <span class="sub num">{timeOfDay(next.start_ms)} – {timeOfDay(next.end_ms)}{next.location ? ` · ${next.location}` : ''}</span>
          {#if running}
            <div class="prog" role="progressbar" aria-label="{Math.round(progress * 100)}% through" aria-valuenow={Math.round(progress * 100)} aria-valuemin={0} aria-valuemax={100}>
              <span style="transform: scaleX({progress})"></span>
            </div>
          {/if}
        </div>
        <div class="then">
          <span class="tlab">Then</span>
          {#if after}
            <span class="tdot" style:background={after.color ?? 'var(--label-3)'} aria-hidden="true"></span>
            <span class="ttitle">{after.title}</span>
            <span class="ttime num">{sameDay(after.start_ms, next.start_ms) ? timeOfDay(after.start_ms) : dayLabel(after.start_ms)}</span>
          {:else}
            <span class="ttitle muted">Nothing else scheduled</span>
          {/if}
        </div>
      {/if}
    {:else if small}
      <span class="when">Clear</span>
      <span class="sub">Nothing else today</span>
    {:else}
      <div class="clear">
        <span class="cico"><Icon name="check-circle" size={20} /></span>
        <span class="ctxt"><span class="title">You’re free</span><span class="sub">Nothing else on your calendar today</span></span>
      </div>
    {/if}
  {:else}
    <Skeleton lines={small ? 2 : 3} />
  {/if}
</Card>

<style>
  .day {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--bad);
    line-height: 1.25;
  }
  .when {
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
  .title.one {
    -webkit-line-clamp: 1;
    line-clamp: 1;
  }
  .sub {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .more {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-3);
  }

  /* medium */
  .ev {
    position: relative;
    display: flex;
    flex-direction: column;
    padding-left: 12px;
  }
  .ev::before {
    content: '';
    position: absolute;
    left: 0;
    top: 2px;
    bottom: 2px;
    width: 4px;
    border-radius: 2px;
    background: var(--ev);
  }
  .ev .when {
    margin-top: 0;
  }
  .ev .title {
    margin-top: 4px;
    font-size: var(--fs-headline);
    -webkit-line-clamp: 1;
    line-clamp: 1;
  }
  .ev .sub {
    margin-top: 2px;
  }
  .prog {
    position: relative;
    height: 4px;
    margin-top: var(--sp-3);
    border-radius: 2px;
    background: var(--track);
    overflow: hidden;
  }
  .prog span {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: var(--ev);
    transform-origin: left;
    transition: transform 900ms var(--ease-out);
  }
  .then {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: var(--sp-3);
    padding-top: var(--sp-3);
    border-top: 0.5px solid var(--separator);
    font-size: var(--fs-footnote);
    min-width: 0;
  }
  .tlab {
    font-weight: var(--w-semibold);
    color: var(--label-3);
    flex-shrink: 0;
  }
  .tdot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
  }
  .ttitle {
    flex: 1;
    min-width: 0;
    font-weight: var(--w-semibold);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ttitle.muted {
    font-weight: var(--w-regular);
    color: var(--label-2);
  }
  .ttime {
    flex-shrink: 0;
    color: var(--label-2);
  }
  .clear {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
  }
  .cico {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    flex-shrink: 0;
    color: var(--good);
    background: color-mix(in oklch, var(--good) 16%, transparent);
  }
  .ctxt {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .ctxt .title {
    margin-top: 0;
  }
</style>
