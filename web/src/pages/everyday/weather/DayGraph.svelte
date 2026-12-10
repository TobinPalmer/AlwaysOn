<!-- One day's hourly temperature line (coloured by temperature) over chance-of-rain bars, with a glyph every
     3 hours, the high/low marked and a "now" rule on today. Used at the top of the day sheet. -->
<script lang="ts" module>
  export interface DayPoint {
    /** wall ms of the hour */
    ms: number;
    temp: number;
    /** chance of rain (%), null for past hours */
    pop: number | null;
    code: number | null;
    day: boolean;
  }
</script>

<script lang="ts">
  import WeatherGlyph from '../WeatherGlyph.svelte';
  import { hourLabel } from '../wx';

  interface Props {
    points: DayPoint[];
    /** wall ms of the day's midnight */
    start: number;
    /** wall ms of "now" (marked when it falls on this day) */
    nowMs: number;
    /** temperature → CSS colour (the page's 10-day bar palette) */
    tone: (v: number) => string;
  }
  let { points, start, nowMs, tone }: Props = $props();

  const W = 330;
  const X0 = 10;
  const XW = W - 20;
  const T_TOP = 22;
  const T_H = 62;
  const BASE = 128; // rain bars' baseline
  const BAR_H = 26;
  const gid = `dg-${Math.random().toString(36).slice(2, 8)}`;

  const xOf = (ms: number) => X0 + ((ms - start) / 86400e3) * XW;
  const lo = $derived(points.length ? Math.min(...points.map((p) => p.temp)) : 0);
  const hi = $derived(points.length ? Math.max(...points.map((p) => p.temp)) : 1);
  const yOf = (t: number) => T_TOP + (1 - (t - lo) / Math.max(1, hi - lo)) * T_H;

  /** Catmull-Rom → cubic Bézier through the points */
  function curve(ps: { x: number; y: number }[]): string {
    if (!ps.length) return '';
    let d = `M${ps[0].x.toFixed(1)} ${ps[0].y.toFixed(1)}`;
    for (let i = 0; i < ps.length - 1; i++) {
      const p0 = ps[i - 1] ?? ps[i];
      const p1 = ps[i];
      const p2 = ps[i + 1];
      const p3 = ps[i + 2] ?? p2;
      const c1x = p1.x + (p2.x - p0.x) / 6;
      const c1y = p1.y + (p2.y - p0.y) / 6;
      const c2x = p2.x - (p3.x - p1.x) / 6;
      const c2y = p2.y - (p3.y - p1.y) / 6;
      d += `C${c1x.toFixed(1)} ${c1y.toFixed(1)} ${c2x.toFixed(1)} ${c2y.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
    }
    return d;
  }

  const xy = $derived(points.map((p) => ({ x: xOf(p.ms), y: yOf(p.temp) })));
  const line = $derived(curve(xy));
  const area = $derived(xy.length ? `${line}L${xy[xy.length - 1].x.toFixed(1)} ${BASE - BAR_H - 6}L${xy[0].x.toFixed(1)} ${BASE - BAR_H - 6}Z` : '');
  const showNow = $derived(nowMs >= start && nowMs < start + 86400e3);
  const nowX = $derived(xOf(nowMs));
  const maxP = $derived(points.reduce<DayPoint | null>((a, b) => (!a || b.temp > a.temp ? b : a), null));
  const minP = $derived(points.reduce<DayPoint | null>((a, b) => (!a || b.temp < a.temp ? b : a), null));
  const popMax = $derived(Math.max(0, ...points.map((p) => p.pop ?? 0)));
  const popTop = $derived(points.find((p) => p.pop === popMax && popMax >= 20) ?? null);
  const stops = $derived(points.length > 1 ? points.map((p) => ({ off: ((xOf(p.ms) - xy[0].x) / Math.max(1, xy[xy.length - 1].x - xy[0].x)) * 100, c: tone(p.temp) })) : []);
  const glyphs = $derived(points.filter((p) => p.code != null && Math.round((p.ms - start) / 3600e3) % 3 === 0));
  const ticks = [0, 6, 12, 18];
  const anchorX = (x: number) => Math.min(W - 16, Math.max(16, x));

  const aria = $derived.by(() => {
    if (!maxP || !minP) return '';
    return `Hourly temperature: low ${Math.round(minP.temp)} degrees at ${hourLabel(minP.ms)}, high ${Math.round(maxP.temp)} degrees at ${hourLabel(maxP.ms)}${popMax >= 20 ? `; chance of rain up to ${popMax}%` : ''}.`;
  });
</script>

{#if points.length >= 6}
  <figure class="dg" aria-label={aria}>
    <div class="gl" aria-hidden="true">
      {#each glyphs as g (g.ms)}
        <span class="g" style="left:{(xOf(g.ms + 1800e3) / W) * 100}%"><WeatherGlyph code={g.code ?? 2} day={g.day} size={22} /></span>
      {/each}
    </div>
    <svg viewBox="0 0 {W} 150" role="presentation" aria-hidden="true">
      <defs>
        <linearGradient id="{gid}-l" x1="0" x2="1" y1="0" y2="0">
          {#each stops as s, i (i)}<stop offset="{s.off}%" stop-color={s.c} />{/each}
        </linearGradient>
        <linearGradient id="{gid}-a" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stop-color="var(--warn)" stop-opacity="0.22" />
          <stop offset="100%" stop-color="var(--warn)" stop-opacity="0" />
        </linearGradient>
      </defs>
      {#each ticks as h (h)}
        <line class="grid" x1={xOf(start + h * 3600e3)} x2={xOf(start + h * 3600e3)} y1="10" y2={BASE} />
      {/each}
      <line class="grid base" x1={X0} x2={X0 + XW} y1={BASE} y2={BASE} />
      {#each points as p (p.ms)}
        {#if p.pop != null && p.pop > 0}
          {@const h = Math.max(1.5, (p.pop / 100) * BAR_H)}
          <rect class="bar" x={xOf(p.ms) + 1.5} y={BASE - h} width={XW / 24 - 3} height={h} rx="1.5" style="opacity:{0.35 + (p.pop / 100) * 0.65}" />
        {/if}
      {/each}
      {#if popTop}
        <text class="poplbl" x={anchorX(xOf(popTop.ms) + XW / 48)} y={BASE - Math.max(1.5, (popTop.pop! / 100) * BAR_H) - 4} text-anchor="middle">{popTop.pop}%</text>
      {/if}
      <path d={area} fill="url(#{gid}-a)" />
      <path d={line} class="tline" stroke="url(#{gid}-l)" />
      {#if showNow}
        <line class="now" x1={nowX} x2={nowX} y1="12" y2={BASE} />
        <rect class="past" x={X0} y="10" width={Math.max(0, nowX - X0)} height={BASE - 10} />
      {/if}
      {#if maxP}
        <circle class="pt" cx={xOf(maxP.ms)} cy={yOf(maxP.temp)} r="3.5" style="fill:{tone(maxP.temp)}" />
        <text class="tl" x={anchorX(xOf(maxP.ms))} y={yOf(maxP.temp) - 8} text-anchor="middle">{Math.round(maxP.temp)}°</text>
      {/if}
      {#if minP && minP !== maxP}
        <circle class="pt" cx={xOf(minP.ms)} cy={yOf(minP.temp)} r="3.5" style="fill:{tone(minP.temp)}" />
        <text class="tl lo" x={anchorX(xOf(minP.ms))} y={yOf(minP.temp) + 17} text-anchor="middle">{Math.round(minP.temp)}°</text>
      {/if}
      {#each ticks as h (h)}
        <text class="ax" x={xOf(start + h * 3600e3) + 3} y="146">{hourLabel(start + h * 3600e3)}</text>
      {/each}
    </svg>
    <figcaption class="lg" aria-hidden="true">
      <span><i class="sw t"></i>Temperature</span>
      <span><i class="sw r"></i>Chance of rain</span>
      {#if showNow}<span><i class="sw n"></i>Now</span>{/if}
    </figcaption>
  </figure>
{/if}

<style>
  .dg {
    margin: 0 0 var(--sp-5);
    padding: 12px 6px 10px;
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .gl {
    position: relative;
    height: 26px;
  }
  .g {
    position: absolute;
    top: 0;
    transform: translateX(-50%);
    display: grid;
  }
  svg {
    display: block;
    width: 100%;
    height: auto;
    overflow: visible;
  }
  .grid {
    stroke: var(--separator);
    stroke-width: 1;
    stroke-dasharray: 2 3;
  }
  .grid.base {
    stroke-dasharray: none;
  }
  .bar {
    fill: var(--cool);
  }
  .tline {
    fill: none;
    stroke-width: 3;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .now {
    stroke: var(--label-2);
    stroke-width: 1.2;
  }
  .past {
    fill: var(--surface);
    opacity: 0.45;
  }
  .pt {
    stroke: var(--surface);
    stroke-width: 2;
  }
  .tl {
    font-size: 12px;
    font-weight: 700;
    fill: var(--label);
  }
  .tl.lo {
    fill: var(--label-2);
  }
  .poplbl {
    font-size: 10px;
    font-weight: 700;
    fill: var(--cool);
  }
  .ax {
    font-size: 10.5px;
    font-weight: 600;
    fill: var(--label-3);
  }
  .lg {
    display: flex;
    justify-content: center;
    gap: 14px;
    margin-top: 6px;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-2);
  }
  .lg span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .sw {
    display: inline-block;
    width: 10px;
    height: 3px;
    border-radius: 2px;
  }
  .sw.t {
    background: linear-gradient(90deg, var(--good), var(--warn), var(--bad));
  }
  .sw.r {
    height: 8px;
    width: 6px;
    background: var(--cool);
  }
  .sw.n {
    width: 1.5px;
    height: 10px;
    background: var(--label-2);
  }
</style>
