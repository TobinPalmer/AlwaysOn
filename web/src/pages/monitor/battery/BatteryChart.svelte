<!--
  Battery history chart (SVG). Level (0–100 %) or power (W) over a fixed time window, with:
    - charging / on-battery periods shaded behind the line and a colour ribbon under the plot,
    - the charge limit drawn as the lower edge of a shaded "above limit" band, marked with a
      pill in the right-hand gutter (outside the plot, so it never covers the line or the shading),
    - clock / weekday ticks and touch scrubbing (time, value, state).
  <BatteryChart {pts} {states} {segs} metric="level" limit={80} from={t0} to={now} range="24h" />
-->
<script lang="ts">
  import { fade } from 'svelte/transition';
  import { haptic } from '$lib/core/haptics';
  import { settings } from '$lib/core/settings.svelte.js';
  import { niceMax } from '$lib/ui/chart';
  import type { HistPointX } from '../history.svelte.js';
  import type { BState, Seg } from './analysis';

  interface Props {
    pts: HistPointX[];
    states: BState[];
    segs: Seg[];
    metric: 'level' | 'power';
    limit: number | null;
    from: number;
    to: number;
    range: '24h' | '7d';
    height?: number;
  }
  let { pts, states, segs, metric, limit, from, to, range, height = 176 }: Props = $props();

  const uid = `bc${Math.random().toString(36).slice(2, 8)}`;
  const PAD_R = 38;
  const TOP = 8;
  const RIBBON = 5;
  const PAD_B = 26; // ribbon + x labels

  let w = $state(0);
  const plotW = $derived(Math.max(0, w - PAD_R));
  const plotH = $derived(height - PAD_B - TOP);
  const base = $derived(TOP + plotH);

  const val = (p: HistPointX) => (metric === 'level' ? (p.battery ?? 0) : Math.abs(p.battery_w ?? 0));
  const yMax = $derived(metric === 'level' ? 100 : niceMax(Math.max(10, ...pts.map(val)) * 1.1));
  const x = (ts: number) => ((ts - from) / Math.max(1, to - from)) * plotW;
  const y = (v: number) => TOP + plotH - (Math.min(v, yMax) / yMax) * plotH;
  const fmt = (v: number) => (metric === 'level' ? `${Math.round(v)}%` : `${v < 10 && v > 0 ? v.toFixed(1) : Math.round(v)} W`);

  const line = $derived(pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.ts).toFixed(1)},${y(val(p)).toFixed(1)}`).join(''));
  const area = $derived(pts.length > 1 ? `${line}L${x(pts.at(-1)!.ts).toFixed(1)},${base}L${x(pts[0].ts).toFixed(1)},${base}Z` : '');
  const color = $derived(metric === 'level' ? 'var(--good)' : 'var(--warn)');

  const grid = $derived([0, yMax / 2, yMax]);

  const STATE_COLOR: Record<BState, string> = { charging: 'var(--good)', battery: 'var(--warn)', ac: 'var(--label-3)' };
  const STATE_LABEL: Record<BState, string> = { charging: 'Charging', battery: 'On battery', ac: 'On AC' };

  // clock ticks: every 6 h for a day, every local midnight for a week
  const tickFmt24 = new Intl.DateTimeFormat(undefined, { hour: 'numeric' });
  const tickFmt7 = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
  const ticks = $derived.by(() => {
    const out: { x: number; label: string }[] = [];
    const d = new Date(from);
    d.setMinutes(0, 0, 0);
    if (range === '24h') {
      d.setHours(Math.ceil((d.getHours() + (from > d.getTime() ? 1 : 0)) / 6) * 6);
      for (let t = d.getTime(); t < to; t += 6 * 3600e3) out.push({ x: x(t), label: tickFmt24.format(t) });
    } else {
      d.setHours(24, 0, 0, 0);
      for (let t = d.getTime(); t < to; ) {
        out.push({ x: x(t), label: tickFmt7.format(t) });
        const n = new Date(t);
        n.setDate(n.getDate() + 1);
        t = n.getTime();
      }
    }
    // keep labels clear of each edge and of the "Now" label
    return out.filter((t) => t.x > 18 && t.x < plotW - 52);
  });

  const limitShown = $derived(metric === 'level' && limit != null && limit < 100);
  /** axis labels that would sit under the limit pill are dropped */
  const gridLabel = (g: number) => !(limitShown && limit != null && Math.abs(y(g) - y(limit)) < 17);
  const PILL_W = PAD_R - 4;

  // ------------------------------------------------------------------ scrubbing
  let scrub = $state<number | null>(null);
  let svgEl = $state<SVGSVGElement>();

  function pick(e: PointerEvent) {
    if (!svgEl || pts.length < 2) return;
    const r = svgEl.getBoundingClientRect();
    const px = Math.max(0, Math.min(plotW, e.clientX - r.left));
    const ts = from + (px / Math.max(1, plotW)) * (to - from);
    let best = 0;
    let bd = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const d = Math.abs(pts[i].ts - ts);
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    if (best !== scrub) {
      if (scrub !== null && states[best] !== states[scrub]) haptic('tick');
      scrub = best;
    }
  }
  function down(e: PointerEvent) {
    haptic('light');
    pick(e);
  }
  function end() {
    scrub = null;
  }

  const tipFmt = $derived(new Intl.DateTimeFormat(undefined, range === '24h' ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', hour: 'numeric', minute: '2-digit' }));
  const tip = $derived.by(() => {
    if (scrub === null) return null;
    const p = pts[scrub];
    if (!p) return null;
    const px = x(p.ts);
    return { px, py: y(val(p)), time: tipFmt.format(p.ts), value: fmt(val(p)), state: states[scrub] ?? 'ac', left: Math.max(0, Math.min(w - 132, px - 66)) };
  });

  const segShade = $derived(segs.filter((s) => s.state !== 'ac' && s.to > from));
  const dur = $derived(settings.reducedMotion ? 0 : 220);
</script>

<div class="bc" bind:clientWidth={w} style="height:{height}px">
  {#if w > 0}
    {#key `${range}-${metric}`}
      <svg
        bind:this={svgEl}
        width={w}
        {height}
        role="img"
        aria-label="Battery {metric === 'level' ? 'level' : 'power'} history"
        in:fade={{ duration: dur }}
        onpointerdown={down}
        onpointermove={(e) => (scrub !== null || e.pointerType === 'mouse') && pick(e)}
        onpointerup={end}
        onpointercancel={end}
        onpointerleave={end}
      >
        <defs>
          <linearGradient id="{uid}-g" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" style="stop-color:{color};stop-opacity:0.32" />
            <stop offset="1" style="stop-color:{color};stop-opacity:0.02" />
          </linearGradient>
          <clipPath id="{uid}-c"><rect x="0" y="0" width={plotW} height={base + 1} /></clipPath>
        </defs>

        <!-- state shading -->
        <g clip-path="url(#{uid}-c)">
          {#each segShade as s (s.from)}
            <rect x={x(s.from)} y={TOP} width={Math.max(1, x(s.to) - x(s.from))} height={plotH} style="fill:{STATE_COLOR[s.state]}" opacity={s.state === 'battery' ? 0.13 : 0.1} />
          {/each}
        </g>

        <!-- limit band: everything above the limit, with the edge at the limit -->
        {#if limitShown && limit != null}
          <rect x="0" y={y(100)} width={plotW} height={y(limit) - y(100)} class="lband" />
          <line x1="0" x2={plotW} y1={Math.round(y(limit)) + 0.5} y2={Math.round(y(limit)) + 0.5} class="ledge" />
        {/if}

        <!-- grid -->
        {#each grid as g (g)}
          <line x1="0" x2={plotW} y1={Math.round(y(g)) + 0.5} y2={Math.round(y(g)) + 0.5} class="grid" />
          {#if gridLabel(g)}<text x={plotW + 6} y={y(g)} class="ylab" dominant-baseline="middle">{fmt(g)}</text>{/if}
        {/each}

        <!-- series -->
        {#if pts.length > 1}
          <path d={area} fill="url(#{uid}-g)" clip-path="url(#{uid}-c)" />
          <path d={line} class="line" style="stroke:{color}" clip-path="url(#{uid}-c)" />
          {@const last = pts.at(-1)!}
          <circle cx={x(last.ts)} cy={y(val(last))} r="3.5" class="dot" style="fill:{color}" />
        {/if}

        <!-- limit marker: a pill in the gutter, level with the edge -->
        {#if limitShown && limit != null}
          <g class="lmark" transform="translate({plotW + 4},{Math.round(y(limit)) + 0.5})">
            <title>Charge limit {limit}%</title>
            <rect x="0" y="-9" width={PILL_W} height="18" rx="9" class="lpill" />
            <text x={PILL_W / 2} y="0.5" class="llab" text-anchor="middle" dominant-baseline="middle">{limit}%</text>
          </g>
        {/if}

        <!-- state ribbon -->
        <g>
          <rect x="0" y={base + 4} width={plotW} height={RIBBON} rx={RIBBON / 2} class="rtrack" />
          {#each segs as s (s.from)}
            {#if s.to > from}
              <rect x={Math.max(0, x(s.from))} y={base + 4} width={Math.max(1.5, x(s.to) - Math.max(0, x(s.from)))} height={RIBBON} style="fill:{STATE_COLOR[s.state]}" opacity={s.state === 'ac' ? 0.35 : 0.9} />
            {/if}
          {/each}
        </g>

        <!-- x ticks -->
        {#each ticks as t (t.x)}
          <text x={t.x} y={height - 2} class="xlab" text-anchor="middle">{t.label}</text>
        {/each}
        <text x={plotW} y={height - 2} class="xlab" text-anchor="end">Now</text>

        <!-- scrub -->
        {#if tip}
          <line x1={tip.px} x2={tip.px} y1={TOP} y2={base} class="scrub" />
          <circle cx={tip.px} cy={tip.py} r="5" class="sdot" style="stroke:{color}" />
        {/if}
      </svg>
    {/key}
    {#if tip}
      <div class="tip" style="transform:translateX({tip.left}px)">
        <span class="tt">{tip.time}</span>
        <b class="num">{tip.value}</b>
        <span class="ts"><i style="background:{STATE_COLOR[tip.state]}"></i>{STATE_LABEL[tip.state]}</span>
      </div>
    {/if}
  {/if}
</div>

<style>
  .bc {
    position: relative;
    width: 100%;
    touch-action: pan-y;
    user-select: none;
    -webkit-user-select: none;
  }
  svg {
    display: block;
    overflow: visible;
  }
  .grid {
    stroke: var(--separator);
    stroke-width: 1;
    stroke-dasharray: 2 3;
  }
  .ylab,
  .xlab {
    fill: var(--label-3);
    font-size: 11px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
  }
  .lband {
    fill: var(--label-3);
    opacity: 0.09;
  }
  .ledge {
    stroke: var(--label-2);
    stroke-width: 1;
    opacity: 0.55;
  }
  .lpill {
    fill: var(--label-2);
  }
  .llab {
    fill: var(--surface);
    font-size: 11px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .line {
    fill: none;
    stroke-width: 2.25;
    stroke-linejoin: round;
    stroke-linecap: round;
  }
  .dot {
    stroke: var(--surface);
    stroke-width: 2;
  }
  .rtrack {
    fill: var(--fill-2);
  }
  .scrub {
    stroke: var(--label-3);
    stroke-width: 1;
  }
  .sdot {
    fill: var(--surface);
    stroke-width: 2.5;
  }
  .tip {
    position: absolute;
    top: -6px;
    left: 0;
    width: 132px;
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding: 6px 10px;
    border-radius: 10px;
    background: var(--surface-2);
    box-shadow: var(--shadow-float);
    pointer-events: none;
    font-size: var(--fs-caption1);
    z-index: 2;
  }
  .tt {
    color: var(--label-3);
  }
  .tip b {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
  }
  .ts {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--label-2);
  }
  .ts i {
    width: 7px;
    height: 7px;
    border-radius: 50%;
  }
</style>
