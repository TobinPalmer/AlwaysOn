<!--
  Speed-test gauge: a 270° arc on a speedometer scale (0 · 5 · 10 · 25 · 50 · 100 · 250 · 500 · 1000
  Mbps, evenly spaced), the live value tweened in the middle and the phase underneath.
    <SpeedGauge value={state.down_mbps} phase="down" />
-->
<script lang="ts">
  import { Tween } from 'svelte/motion';
  import { cubicOut } from 'svelte/easing';
  import { settings } from '$lib/core/settings.svelte.js';

  interface Props {
    value: number | null;
    /** colour of the arc */
    color?: string;
    /** big label under the number (e.g. "Download") */
    caption?: string;
    /** dim the arc (idle) */
    idle?: boolean;
    size?: number;
  }
  let { value, color = 'var(--accent)', caption = '', idle = false, size = 260 }: Props = $props();

  const TICKS = [0, 5, 10, 25, 50, 100, 250, 500, 1000];
  const SWEEP = 270;
  const START = 135;

  /** Mbps → 0..1 on the piecewise scale */
  function frac(v: number): number {
    if (v <= 0) return 0;
    for (let i = 1; i < TICKS.length; i++) {
      if (v <= TICKS[i]) {
        const a = TICKS[i - 1];
        const b = TICKS[i];
        return (i - 1 + (v - a) / (b - a)) / (TICKS.length - 1);
      }
    }
    return 1;
  }

  const shown = new Tween(0, { duration: 450, easing: cubicOut });
  $effect(() => {
    shown.set(value ?? 0, { duration: settings.reducedMotion ? 0 : 450 });
  });

  const R = 104;
  const C = 130;
  const pt = (deg: number, r = R) => {
    const a = (deg * Math.PI) / 180;
    return [C + r * Math.cos(a), C + r * Math.sin(a)] as const;
  };
  const [x0, y0] = pt(START);
  const [x1, y1] = pt(START + SWEEP);
  const arc = `M ${x0} ${y0} A ${R} ${R} 0 1 1 ${x1} ${y1}`;
  const ticks = TICKS.map((t, i) => {
    const deg = START + (SWEEP * i) / (TICKS.length - 1);
    const [lx, ly] = pt(deg, R - 26);
    return { t, lx, ly, label: t >= 1000 ? '1G' : String(t) };
  });

  const f = $derived(frac(shown.current));
  const dot = $derived(pt(START + SWEEP * f));
  const display = $derived(shown.current >= 100 ? Math.round(shown.current).toString() : shown.current.toFixed(1));
</script>

<div class="gauge" style="--size:{size}px" role="img" aria-label="{caption} {value == null ? 'not measured' : `${Math.round(value)} megabits per second`}">
  <svg viewBox="0 0 260 236" width={size} height={size * (236 / 260)} aria-hidden="true">
    <path d={arc} fill="none" stroke="var(--track)" stroke-width="14" stroke-linecap="round" />
    <path
      d={arc}
      fill="none"
      stroke={color}
      stroke-width="14"
      stroke-linecap="round"
      pathLength="100"
      stroke-dasharray="{Math.max(0.001, f * 100)} 200"
      opacity={idle ? 0.35 : 1}
    />
    {#if f > 0.002 && !idle}
      <circle cx={dot[0]} cy={dot[1]} r="9" fill="var(--surface)" stroke={color} stroke-width="4" />
    {/if}
    {#each ticks as k (k.t)}
      <text x={k.lx} y={k.ly} class="tick" text-anchor="middle" dominant-baseline="middle">{k.label}</text>
    {/each}
  </svg>
  <div class="center">
    <span class="val metric" class:dim={idle}>{value == null && !shown.current ? '0' : display}</span>
    <span class="unit">Mbps</span>
    {#if caption}<span class="cap" style="color:{idle ? 'var(--label-3)' : color}">{caption}</span>{/if}
  </div>
</div>

<style>
  .gauge {
    position: relative;
    width: var(--size);
    margin: 0 auto;
  }
  svg {
    display: block;
    overflow: visible;
  }
  .tick {
    font-size: 11px;
    font-weight: 600;
    fill: var(--label-3);
    font-variant-numeric: tabular-nums;
  }
  .center {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding-top: 6px;
    pointer-events: none;
  }
  .val {
    font-size: 3rem;
    line-height: 1;
  }
  .val.dim {
    color: var(--label-3);
  }
  .unit {
    margin-top: 2px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-3);
  }
  .cap {
    margin-top: 6px;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    letter-spacing: 0.03em;
    text-transform: uppercase;
  }
</style>
