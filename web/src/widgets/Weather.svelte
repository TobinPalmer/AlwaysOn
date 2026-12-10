<!--
  Weather (half): place, big temperature, condition and today's high/low.
-->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import { topic } from '$lib/core/live.svelte';
  import type { WeatherTopic } from '$lib/types/extras';
  import { weatherIcon } from './weather-icon';

  const t = topic<WeatherTopic>('weather');
  const w = $derived(t.value);
  const today = $derived(w?.today ?? w?.daily[0]);
</script>

<Card title={w?.location.name ?? 'Weather'} icon="cloud-sun" tint="cool" to="weather" stale={t.stale} class="half">
  {#if w}
    <div class="big">
      <span class="metric deg">{Math.round(w.current.temp)}°</span>
      <span class="glyph" class:night={!w.current.is_day}><Icon name={weatherIcon(w.current.icon, w.current.is_day)} size={30} stroke={1.75} /></span>
    </div>
    <span class="cond">{w.current.condition}</span>
    {#if today}<span class="hl num">H {Math.round(today.max)}°  L {Math.round(today.min)}°</span>{/if}
  {:else}
    <Skeleton lines={2} />
  {/if}
</Card>

<style>
  .big {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-top: auto;
  }
  .deg {
    font-size: 40px;
    line-height: 1;
    font-weight: var(--w-regular);
    letter-spacing: -0.04em;
  }
  .glyph {
    color: var(--warn);
  }
  .glyph.night {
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
</style>
