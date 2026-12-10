<!--
  Weather: place, big temperature, condition and today's high/low (topic `weather`).
  small  — the square, top-anchored under the title: temperature, glyph, condition, H/L.
  medium — the same on one row, plus an hourly strip for the next six hours (rain chance when ≥ 30 %).
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { topic } from '$lib/core/live.svelte.js';
  import type { WeatherDay, WeatherTopic } from '$lib/types/extras';
  import type { WidgetProps } from './index';
  import { weatherIcon } from './weather-icon';

  let { size = 'small' }: WidgetProps = $props();
  const small = $derived(size === 'small');

  const t = topic<WeatherTopic>('weather');
  const w = $derived(t.value);
  const today = $derived(w?.today ?? w?.daily[0]);

  // Open-Meteo times are local wall-clock ISO strings without an offset ("2026-12-10T14:00"), in the
  // PC's timezone — compare them as strings, format them from their components.
  const hourFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric' });
  const hourLabel = (iso: string) => {
    const [d, tm] = iso.split('T');
    const [y, m, day] = d.split('-').map(Number);
    return hourFmt.format(new Date(y, m - 1, day, Number(tm?.slice(0, 2) ?? 0))).replace(/\s/g, '');
  };
  const isDay = (iso: string, days: WeatherDay[]) => {
    const d = days.find((x) => x.date === iso.slice(0, 10));
    return d ? iso >= d.sunrise && iso < d.sunset : true;
  };
  const hours = $derived.by(() => {
    if (!w || small) return [];
    const cur = w.current.time.slice(0, 13);
    return w.hourly
      .filter((h) => h.time.slice(0, 13) >= cur)
      .slice(0, 6)
      .map((h, i) => ({ ...h, label: i === 0 ? 'Now' : hourLabel(h.time), day: i === 0 ? w.current.is_day : isDay(h.time, w.daily) }));
  });
  const rainy = $derived(hours.some((h) => h.precip_prob >= 30));
</script>

<Card title={w?.location.name ?? 'Weather'} icon="cloud-sun" tint="cool" to="weather" stale={t.stale} class={small ? 'half' : ''}>
  {#if w}
    {#if small}
      <div class="big">
        <span class="metric deg">{Math.round(w.current.temp)}°</span>
        <span class="glyph" class:night={!w.current.is_day}><Icon name={weatherIcon(w.current.icon, w.current.is_day)} size={30} stroke={1.75} /></span>
      </div>
      <span class="cond">{w.current.condition}</span>
      {#if today}<span class="hl num">H {Math.round(today.max)}°  L {Math.round(today.min)}°</span>{/if}
    {:else}
      <div class="top">
        <span class="metric deg">{Math.round(w.current.temp)}°</span>
        <div class="right">
          <span class="glyph" class:night={!w.current.is_day}><Icon name={weatherIcon(w.current.icon, w.current.is_day)} size={24} stroke={1.75} /></span>
          <span class="cond">{w.current.condition}</span>
          {#if today}<span class="hl num">H {Math.round(today.max)}°  L {Math.round(today.min)}°</span>{/if}
        </div>
      </div>
      {#if hours.length}
        <ol class="hours" aria-label="Next hours">
          {#each hours as h (h.time)}
            <li class="hr">
              <span class="hl-t num">{h.label}</span>
              <span class="hi" class:night={!h.day}><Icon name={weatherIcon(h.icon, h.day)} size={20} stroke={1.75} /></span>
              {#if rainy}<span class="pp num">{h.precip_prob >= 30 ? `${Math.round(h.precip_prob / 10) * 10}%` : ''}</span>{/if}
              <span class="ht num">{Math.round(h.temp)}°</span>
            </li>
          {/each}
        </ol>
      {/if}
    {/if}
  {:else if small}
    <Skeleton lines={2} />
  {:else}
    <Skeleton w="40%" h={40} />
    <div class="hours sk">{#each [0, 1, 2, 3, 4, 5] as i (i)}<Skeleton w={28} h={52} r="8px" />{/each}</div>
  {/if}
</Card>

<style>
  .big {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .deg {
    font-size: 40px;
    line-height: 1;
    font-weight: var(--w-regular);
    letter-spacing: -0.04em;
  }
  .glyph,
  .hi {
    color: var(--warn);
  }
  .glyph.night,
  .hi.night {
    color: var(--label-2);
  }
  .cond {
    margin-top: var(--sp-2);
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .hl {
    font-size: var(--fs-footnote);
    color: var(--label-2);
    white-space: pre;
  }

  /* medium */
  .top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
  }
  .top .deg {
    font-size: 48px;
  }
  .right {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    min-width: 0;
    text-align: right;
  }
  .right .cond {
    margin-top: 2px;
    max-width: 100%;
  }
  .hours {
    list-style: none;
    margin: var(--sp-3) 0 0;
    padding: var(--sp-3) 0 0;
    border-top: 0.5px solid var(--separator);
    display: grid;
    grid-template-columns: repeat(6, 1fr);
  }
  .hours.sk {
    display: flex;
    justify-content: space-between;
    border-top: none;
  }
  .hr {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
  }
  .hl-t {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .hi {
    display: grid;
    place-items: center;
    height: 22px;
  }
  .pp {
    height: 13px;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--cool);
    line-height: 13px;
  }
  .ht {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
</style>
