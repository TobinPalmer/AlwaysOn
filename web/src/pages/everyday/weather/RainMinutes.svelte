<!-- Next-hour precipitation (Apple's "Rain starting in 18 min" card). The intensity curve uses a square-root
     scale so a 0.2–1 mm/h drizzle reads clearly next to a 10 mm/h burst, with labelled Light / Moderate / Heavy
     guide lines and a Now·15·30·45·60 min axis. The SVG is drawn at its measured pixel width (no stretching),
     so strokes, text and the curve keep their true shape. Rendered only when some rain is due in the hour. -->
<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { wallMs, shortTime, type WeatherMinute } from '../wx';

  interface Props {
    minutes: WeatherMinute[];
    imperial: boolean;
    stale?: boolean;
  }
  let { minutes, imperial, stale = false }: Props = $props();

  // classification thresholds (AMS: light < 2.5 mm/h ≤ moderate < 7.6 mm/h ≤ heavy)
  const LIGHT = $derived(imperial ? 0.1 : 2.5);
  const HEAVY = $derived(imperial ? 0.3 : 7.6);
  // representative level of each band, drawn as the labelled guide lines
  const GUIDES = $derived(
    imperial
      ? ([['Light', 0.04], ['Moderate', 0.16], ['Heavy', 0.4]] as const)
      : ([['Light', 1], ['Moderate', 4], ['Heavy', 10]] as const),
  );
  const top = $derived(Math.max(imperial ? 0.48 : 12, ...minutes.map((m) => m.precip_rate)));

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
    const at = wallMs(minutes[peak]?.time);
    const k = kind(r);
    const unit = imperial ? 'in/h' : 'mm/h';
    if (wetNow && peak === 0) return `${k} rain easing off · ${r.toFixed(imperial ? 2 : 1)} ${unit} now`;
    return `${k} ${k === 'Light' ? 'rain' : 'bursts'}${at && peak > 0 ? ` around ${shortTime(Math.round(at / 300e3) * 300e3)}` : ''} · up to ${r.toFixed(imperial ? 2 : 1)} ${unit}`;
  });

  // ---------------------------------------------------------------- geometry (CSS px, measured)
  let w = $state(0);
  const H = 96; // plot height
  const AX = 18; // time-axis band under the plot
  const GUT = 62; // right gutter for the guide labels
  const PT = 6; // headroom above the top guide
  const plotW = $derived(Math.max(0, w - GUT));
  const base = H;
  /** sqrt scale: 0.2 mm/h is already ~13% of the height, 1 mm/h ~29% */
  const y = (v: number) => base - Math.sqrt(Math.max(0, Math.min(v, top)) / top) * (H - PT);
  const x = (i: number) => (i / 60) * plotW;

  // light 3-point smoothing so per-minute noise doesn't make the curve jagged (zeros stay zero)
  const smooth = $derived(
    minutes.map((m, i) => {
      if (m.precip_rate <= 0) return 0;
      const a = minutes[i - 1]?.precip_rate ?? m.precip_rate;
      const b = minutes[i + 1]?.precip_rate ?? m.precip_rate;
      return (a + 2 * m.precip_rate + b) / 4;
    }),
  );
  /** filled area + its top edge, one closed run per wet stretch */
  const runs = $derived.by(() => {
    if (!plotW) return [] as { area: string; line: string }[];
    const out: { area: string; line: string }[] = [];
    let pts: [number, number][] = [];
    const flush = () => {
      if (pts.length) {
        const line = pts.map(([px, py], k) => `${k ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`).join('');
        out.push({ area: `M${pts[0][0].toFixed(1)} ${base}${line.replace(/^M/, 'L')}L${pts[pts.length - 1][0].toFixed(1)} ${base}Z`, line });
      }
      pts = [];
    };
    smooth.forEach((v, i) => {
      if (v > 0) {
        // a lone wet minute still gets a visible 1-minute-wide sliver
        pts.push([x(i), y(v)], ...(i === minutes.length - 1 || smooth[i + 1] <= 0 ? [[x(i + 1), y(v)] as [number, number]] : []));
      } else flush();
    });
    flush();
    return out;
  });
  const TICKS = [0, 15, 30, 45, 60];
</script>

<Card padding="normal" {stale} label="Next-hour precipitation">
  <div class="head">
    <span class="ic"><Icon name="umbrella" size={16} stroke={2.1} /></span>
    <div>
      <p class="t">{title}</p>
      <p class="s">{sub}</p>
    </div>
  </div>
  <div class="plot" bind:clientWidth={w}>
    {#if w}
      <svg class="chart" width={w} height={H + AX} viewBox="0 0 {w} {H + AX}" role="img" aria-label="{title}. {sub}">
        <defs>
          <linearGradient id="rm-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" class="g0" />
            <stop offset="1" class="g1" />
          </linearGradient>
          <clipPath id="rm-reveal"><rect class="reveal" x="0" y="0" width={plotW} height={H + 1} /></clipPath>
        </defs>
        {#each GUIDES as [label, v] (label)}
          <line x1="0" x2={plotW} y1={Math.round(y(v)) + 0.5} y2={Math.round(y(v)) + 0.5} class="guide" />
          <text x={plotW + 8} y={y(v)} dominant-baseline="central" class="gl">{label}</text>
        {/each}
        {#each TICKS as m (m)}
          {#if m > 0 && m < 60}<line x1={Math.round(x(m)) + 0.5} x2={Math.round(x(m)) + 0.5} y1={base} y2={base + 4} class="tick" />{/if}
        {/each}
        <g clip-path="url(#rm-reveal)">
          {#each runs as r, k (k)}
            <path d={r.area} class="area" />
            <path d={r.line} class="edge" />
          {/each}
        </g>
        <line x1="0" x2={plotW} y1={base + 0.5} y2={base + 0.5} class="base" />
        {#each TICKS as m (m)}
          <text x={x(m)} y={H + AX - 3} text-anchor={m === 0 ? 'start' : m === 60 ? 'end' : 'middle'} class="tl" class:now={m === 0}>{m === 0 ? 'Now' : m === 60 ? '60 min' : m}</text>
        {/each}
      </svg>
    {/if}
  </div>
</Card>

<style>
  .head {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    margin-bottom: 12px;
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
  .plot {
    width: 100%;
    height: 114px;
  }
  .chart {
    display: block;
    overflow: visible;
  }
  .guide {
    stroke: var(--label-4);
    stroke-width: 1;
    stroke-dasharray: 1.5 3.5;
    stroke-linecap: round;
  }
  .gl {
    font-size: 11px;
    font-weight: 600;
    fill: var(--label-3);
  }
  .base {
    stroke: var(--label-3);
    stroke-width: 1;
  }
  .tick {
    stroke: var(--label-4);
    stroke-width: 1;
  }
  .tl {
    font-size: 11px;
    font-weight: 600;
    fill: var(--label-3);
    font-variant-numeric: tabular-nums;
  }
  .tl.now {
    fill: var(--label-2);
  }
  .g0 {
    stop-color: var(--cool);
    stop-opacity: 0.55;
  }
  .g1 {
    stop-color: var(--cool);
    stop-opacity: 0.12;
  }
  .area {
    fill: url(#rm-fill);
  }
  .edge {
    fill: none;
    stroke: var(--cool);
    stroke-width: 2;
    stroke-linejoin: round;
    stroke-linecap: round;
  }
  .reveal {
    transform-origin: 0 0;
    animation: reveal 900ms cubic-bezier(0.25, 0.8, 0.3, 1) both;
  }
  @keyframes reveal {
    from {
      transform: scaleX(0);
    }
  }
  :global([data-motion='reduce']) .reveal {
    animation: none;
  }
</style>
