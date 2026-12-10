<!--
  A full-bleed SVG sparkline for one throughput series, scaled to its own peak (so a quiet Write line
  isn't drawn flat under a busy Read one). Spans the full width: no axis gutter (AreaChart always
  reserves one, see the shared-issue note in the report). Purely decorative; the caller labels it.
-->
<script lang="ts">
  interface Props {
    values: number[];
    color: string;
    height?: number;
    /** Accessible description, e.g. "Read throughput, last 5 minutes, peak 180 MB/s". */
    label: string;
  }
  let { values, color, height = 34, label }: Props = $props();

  const W = 100;
  const H = 100;
  const peak = $derived(Math.max(1, ...values));
  const pts = $derived(
    values.map((v, i) => [values.length > 1 ? (i / (values.length - 1)) * W : W, H - 4 - (Math.max(0, v) / peak) * (H - 8)] as const),
  );
  const line = $derived(pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`).join(''));
  const area = $derived(pts.length ? `${line}L${W} ${H}L0 ${H}Z` : '');
</script>

<svg class="spark" viewBox="0 0 {W} {H}" preserveAspectRatio="none" style="height:{height}px;--c:{color}" role="img" aria-label={label}>
  {#if pts.length > 1}
    <path class="a" d={area} />
    <path class="l" d={line} />
  {/if}
</svg>

<style>
  .spark {
    display: block;
    width: 100%;
    overflow: visible;
  }
  .a {
    fill: var(--c);
    opacity: 0.16;
  }
  .l {
    fill: none;
    stroke: var(--c);
    stroke-width: 1.75;
    stroke-linejoin: round;
    stroke-linecap: round;
    vector-effect: non-scaling-stroke;
  }
</style>
