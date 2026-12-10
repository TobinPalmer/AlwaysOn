<!-- Next-hour precipitation (Apple's "Rain starting in 18 min" card): 60 one-minute bars with light /
     moderate / heavy guide lines. Rendered only when some rain is due in the next hour. -->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { localMs, shortTime, type WeatherMinute } from '../wx';

  interface Props {
    minutes: WeatherMinute[];
    imperial: boolean;
    stale?: boolean;
  }
  let { minutes, imperial, stale = false }: Props = $props();

  // intensity thresholds (mm/h or in/h)
  const LIGHT = $derived(imperial ? 0.1 : 2.5);
  const HEAVY = $derived(imperial ? 0.3 : 7.6);
  const max = $derived(Math.max(HEAVY * 1.12, ...minutes.map((m) => m.precip_rate)));
  const wetNow = $derived((minutes[0]?.precip_rate ?? 0) > 0);
  const startIdx = $derived(minutes.findIndex((m) => m.precip_rate > 0));
  const stopIdx = $derived.by(() => {
    if (!wetNow) return -1;
    for (let i = 1; i < minutes.length - 4; i++) if (minutes.slice(i, i + 5).every((m) => m.precip_rate <= 0)) return i;
    return -1;
  });
  const peak = $derived(minutes.reduce((a, b, i) => (b.precip_rate > minutes[a].precip_rate ? i : a), 0));
  const kind = (r: number) => (r >= HEAVY ? 'Heavy' : r >= LIGHT ? 'Moderate' : 'Light');
  const title = $derived(
    wetNow ? (stopIdx > 0 ? `Rain stopping in ${stopIdx} min` : 'Rain for the next hour') : startIdx > 0 ? `Rain starting in ${startIdx} min` : 'Rain this hour',
  );
  const sub = $derived.by(() => {
    const r = minutes[peak]?.precip_rate ?? 0;
    const at = localMs(minutes[peak]?.time);
    const k = kind(r);
    return `${k} ${k === 'Light' ? 'rain' : 'bursts'}${at && peak > 0 ? ` around ${shortTime(Math.round(at / 300e3) * 300e3)}` : ''} · up to ${r.toFixed(imperial ? 2 : 1)} ${imperial ? 'in' : 'mm'}/h`;
  });
  const y = (v: number) => 64 - (Math.min(v, max) / max) * 60;
</script>

<Card padding="normal" {stale} label="Next-hour precipitation">
  <div class="head">
    <span class="ic"><Icon name="umbrella" size={16} stroke={2.1} /></span>
    <div>
      <p class="t">{title}</p>
      <p class="s">{sub}</p>
    </div>
  </div>
  <svg class="chart" viewBox="0 0 300 76" preserveAspectRatio="none" role="img" aria-label="{title}. {sub}">
    {#each [[HEAVY, 'Heavy'], [LIGHT, 'Light']] as const as [v, l] (l)}
      <line x1="0" x2="300" y1={y(v)} y2={y(v)} class="guide" />
    {/each}
    <line x1="0" x2="300" y1="64.5" y2="64.5" class="base" />
    {#each minutes as m, i (i)}
      {#if m.precip_rate > 0}
        <rect class="bar" class:hv={m.precip_rate >= HEAVY} x={i * 5 + 0.8} y={y(m.precip_rate)} width="3.4" height={64 - y(m.precip_rate)} rx="1.4" style="animation-delay:{i * 8}ms" />
      {/if}
    {/each}
  </svg>
  <div class="ax" aria-hidden="true">
    <span>Now</span><span>10</span><span>20</span><span>30</span><span>40</span><span>50 min</span>
  </div>
</Card>

<style>
  .head {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    margin-bottom: 10px;
  }
  .ic {
    flex: none;
    width: 28px;
    height: 28px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: var(--cool);
    background: color-mix(in oklch, var(--cool) 16%, transparent);
  }
  .t {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
  }
  .s {
    font-size: var(--fs-footnote);
    color: var(--label-2);
  }
  .chart {
    position: relative;
    display: block;
    width: 100%;
    height: 84px;
    overflow: visible;
  }
  .guide {
    stroke: var(--separator);
    stroke-width: 1;
    stroke-dasharray: 2 3;
    vector-effect: non-scaling-stroke;
  }
  .base {
    stroke: var(--label-4);
    stroke-width: 1;
    vector-effect: non-scaling-stroke;
  }
  .bar {
    fill: var(--cool);
    transform-box: fill-box;
    transform-origin: bottom;
    animation: grow 520ms cubic-bezier(0.2, 0.9, 0.3, 1.15) both;
  }
  .bar.hv {
    fill: color-mix(in oklch, var(--cool) 70%, var(--accent));
  }
  @keyframes grow {
    from {
      transform: scaleY(0);
      opacity: 0;
    }
  }
  :global([data-motion='reduce']) .bar {
    animation: none;
  }
  .ax {
    display: flex;
    justify-content: space-between;
    margin-top: 4px;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
  }
</style>
