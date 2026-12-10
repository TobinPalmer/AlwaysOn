<!--
  Area/line chart (canvas) with gridlines, axis labels and touch scrubbing.
    <AreaChart series={[{ values: cpuHist, color: 'var(--accent)', label: 'CPU' }]} max={100}
               format={(v) => `${Math.round(v)}%`} height={140} xLabel={(i, n) => ...} />
  Live data that shifts by one point glides in like the Sparkline. Drag across it to scrub.
  Annotation bands shade a value range (axis 'y', e.g. a "hot" zone) or a point-index range
  (axis 'x', e.g. "mining paused"):
    <AreaChart ... bands={[{ from: 85, to: 100, color: 'var(--bad)', label: 'Hot' },
                          { axis: 'x', from: 40, to: 52, label: 'Paused' }]} />
  The right-hand axis gutter sizes itself to the widest label. `axis="inside"` draws the y labels
  inside the plot (above each gridline) so the chart spans the full width; `axis="none"` or
  `grid={false}` drops the labels and the gutter entirely.
-->
<script lang="ts" module>
  export interface Series {
    values: number[];
    color: string;
    label: string;
    /** draw the gradient fill (default true for the first series) */
    fill?: boolean;
    dashed?: boolean;
  }
  export interface Band {
    /** 'y' (default): value range; 'x': point-index range (0..n-1, counted on the longest series) */
    axis?: 'x' | 'y';
    from: number;
    to: number;
    /** CSS colour, default var(--label-3) */
    color?: string;
    /** small caption drawn in the band's top-left corner */
    label?: string;
  }
</script>

<script lang="ts">
  import { onFrame } from '$lib/core/motion';
  import { settings } from '$lib/core/settings.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { easeOut, fillUnder, fitCanvas, lerp, niceMax, resolveColor, strokeCurve, type Pt } from './chart';


  interface Props {
    series: Series[];
    height?: number;
    /** fixed max (e.g. 100 for %); default: nice max of the data */
    max?: number;
    min?: number;
    format?: (v: number) => string;
    /** label for point i of n (scrub tooltip + first/last x labels) */
    xLabel?: (i: number, n: number) => string;
    grid?: boolean;
    /** y-axis labels: 'right' gutter (default), 'inside' the plot (no gutter), or 'none' */
    axis?: 'right' | 'inside' | 'none';
    label?: string;
    /** shaded annotation ranges drawn behind the series */
    bands?: Band[];
  }

  let { series, height = 140, max, min = 0, format = (v: number) => String(Math.round(v)), xLabel, grid = true, axis = 'right', label = 'Chart', bands = [] }: Props = $props();

  let canvas = $state<HTMLCanvasElement>();
  let wrap = $state<HTMLDivElement>();
  let scrub = $state<number | null>(null);
  let visible = true;
  let stop: (() => void) | null = null;
  let progress = 1; // shift-in progress 0..1
  let shifting = false;
  let hiShown = 1;
  let hiTarget = 1;
  let prevLen = 0;
  let prevLast: number | undefined;

  const n = $derived(Math.max(0, ...series.map((s) => s.values.length)));
  // right gutter for the y labels: measured each draw from the widest label (min 24, max 72)
  let padR = 34;
  const PAD_B = $derived(xLabel ? 18 : 4);

  function targetMax() {
    if (max !== undefined) return max;
    let m = 0;
    for (const s of series) for (const v of s.values) if (v > m) m = v;
    return niceMax(m * 1.08 || 1);
  }

  function draw() {
    if (!canvas || !visible) return;
    const f = fitCanvas(canvas);
    if (!f) return;
    const { ctx, w, h } = f;
    const lo = min;
    const hi = hiShown;
    const font = `500 11px ${getComputedStyle(document.body).fontFamily}`;
    if (!grid || axis !== 'right') padR = 0;
    else {
      // size the gutter to the widest of the (nice-target) labels so it doesn't wobble mid-animation
      ctx.save();
      ctx.font = font;
      let lw = 0;
      for (const v of [lo, (lo + hiTarget) / 2, hiTarget, hi]) lw = Math.max(lw, ctx.measureText(format(v)).width);
      ctx.restore();
      padR = Math.max(24, Math.min(72, Math.ceil(lw) + 10));
    }
    const plotW = w - padR;
    const plotH = h - PAD_B - 6;
    const top = 6;
    const y = (v: number) => top + plotH - ((v - lo) / (hi - lo || 1)) * plotH;
    const labelColor = resolveColor('var(--label-3)');

    if (bands.length) {
      const step = n > 1 ? plotW / (n - 1) : plotW;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, top, plotW, plotH);
      ctx.clip();
      ctx.font = `600 10px ${getComputedStyle(document.body).fontFamily}`;
      ctx.textBaseline = 'top';
      for (const b of bands) {
        const c = resolveColor(b.color ?? 'var(--label-3)');
        let x0 = 0, x1 = plotW, y0 = top, y1 = top + plotH;
        if (b.axis === 'x') {
          x0 = Math.min(b.from, b.to) * step;
          x1 = Math.max(b.from, b.to) * step;
        } else {
          y0 = y(Math.max(b.from, b.to));
          y1 = y(Math.min(b.from, b.to));
        }
        if (x1 - x0 < 1 || y1 - y0 < 0.5) continue;
        ctx.fillStyle = c;
        ctx.globalAlpha = 0.12;
        ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
        // a crisp edge on the inner boundary
        ctx.globalAlpha = 0.45;
        ctx.fillRect(x0, b.axis === 'x' ? y0 : Math.round(y0), b.axis === 'x' ? 1 : x1 - x0, b.axis === 'x' ? y1 - y0 : 1);
        if (b.label) {
          ctx.globalAlpha = 0.9;
          ctx.fillText(b.label, x0 + 4, Math.max(top, y0) + 3);
        }
      }
      ctx.restore();
    }

    if (grid) {
      ctx.save();
      ctx.strokeStyle = resolveColor('var(--separator)');
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.font = font;
      ctx.fillStyle = labelColor;
      ctx.textAlign = 'right';
      for (let i = 0; i <= 2; i++) {
        const v = lo + ((hi - lo) * i) / 2;
        const yy = Math.round(y(v)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, yy);
        ctx.lineTo(plotW, yy);
        ctx.stroke();
        if (axis === 'right') {
          // right-aligned to the canvas edge so labels never spill past the container
          ctx.textBaseline = 'middle';
          ctx.fillText(format(v), w, yy);
        } else if (axis === 'inside') {
          // above the line; the top line's label sits just below it
          ctx.textBaseline = i === 2 ? 'top' : 'bottom';
          ctx.fillText(format(v), plotW, i === 2 ? yy + 3 : yy - 3);
        }
      }
      ctx.restore();
    }
    if (xLabel && n > 1) {
      ctx.save();
      ctx.font = font;
      ctx.fillStyle = labelColor;
      ctx.textBaseline = 'bottom';
      ctx.textAlign = 'left';
      ctx.fillText(xLabel(0, n), 0, h);
      ctx.textAlign = 'right';
      ctx.fillText(xLabel(n - 1, n), plotW, h);
      ctx.restore();
    }

    const step = n > 1 ? plotW / (n - 1) : plotW;
    // while shifting, everything slides left by one step
    const offset = shifting ? (1 - easeOut(progress)) * step : 0;
    series.forEach((s, si) => {
      const vals = s.values;
      if (vals.length < 2) return;
      const start = n - vals.length;
      const pts: Pt[] = vals.map((v, i) => ({ x: (start + i) * step + offset, y: y(v) }));
      if (shifting && prevLast !== undefined && si === 0) {
        // the incoming point grows from the previous last value
        const last = pts[pts.length - 1];
        last.y = lerp(y(vals[vals.length - 2]), last.y, easeOut(progress));
      }
      const color = resolveColor(s.color);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, plotW, h);
      ctx.clip();
      if (s.fill ?? si === 0) fillUnder(ctx, pts, top + plotH, color, 0.26, top);
      if (s.dashed) ctx.setLineDash([4, 4]);
      strokeCurve(ctx, pts, color, 2);
      ctx.restore();
    });

    if (scrub !== null && n > 1) {
      const x = scrub * step;
      ctx.save();
      ctx.strokeStyle = resolveColor('var(--label-3)');
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, top);
      ctx.lineTo(Math.round(x) + 0.5, top + plotH);
      ctx.stroke();
      for (const s of series) {
        const i = scrub - (n - s.values.length);
        if (i < 0 || i >= s.values.length) continue;
        ctx.beginPath();
        ctx.arc(x, y(s.values[i]), 4.5, 0, Math.PI * 2);
        ctx.fillStyle = resolveColor('var(--surface)');
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = resolveColor(s.color);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  function frame(_t: number, dt: number) {
    let moving = false;
    if (shifting) {
      progress = Math.min(1, progress + dt / 700);
      if (progress >= 1) shifting = false;
      else moving = true;
    }
    const k = 1 - Math.pow(0.003, dt / 1000);
    hiShown = lerp(hiShown, hiTarget, k);
    if (Math.abs(hiShown - hiTarget) > hiTarget * 0.002) moving = true;
    else hiShown = hiTarget;
    draw();
    if (!moving) {
      stop = null;
      return false;
    }
  }
  const kick = () => {
    if (!stop) stop = onFrame(frame);
  };

  $effect(() => {
    // track data
    const first = series[0]?.values ?? [];
    const len = first.length;
    const last = first[len - 1];
    hiTarget = targetMax();
    const reduce = settings.reducedMotion;
    if (!reduce && prevLen && len === prevLen && last !== prevLast && scrub === null) {
      shifting = true;
      progress = 0;
    }
    if (!prevLen || reduce) hiShown = hiTarget;
    prevLen = len;
    prevLast = last;
    kick();
    draw();
  });

  $effect(() => {
    void settings.theme;
    void settings.current.accent;
    requestAnimationFrame(draw);
  });

  $effect(() => {
    if (!canvas) return;
    const ro = new ResizeObserver(() => draw());
    ro.observe(canvas);
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (visible) draw();
    });
    io.observe(canvas);
    return () => {
      ro.disconnect();
      io.disconnect();
      stop?.();
    };
  });

  // ----- scrubbing -----
  let pid = -1;
  let startX = 0;
  let startY = 0;
  let decided = false;
  function idxAt(clientX: number) {
    const r = canvas!.getBoundingClientRect();
    const plotW = r.width - padR;
    const i = Math.round(((clientX - r.left) / plotW) * (n - 1));
    return Math.max(0, Math.min(n - 1, i));
  }
  function pdown(e: PointerEvent) {
    if (n < 2) return;
    pid = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    decided = e.pointerType === 'mouse';
    if (decided) setScrub(idxAt(e.clientX));
  }
  function pmove(e: PointerEvent) {
    if (e.pointerId !== pid) return;
    if (!decided) {
      const dx = Math.abs(e.clientX - startX);
      const dy = Math.abs(e.clientY - startY);
      if (dy > 8 && dy > dx) {
        pid = -1; // vertical: let the page scroll
        return;
      }
      if (dx > 6) {
        decided = true;
        canvas!.setPointerCapture(pid);
      } else return;
    }
    setScrub(idxAt(e.clientX));
  }
  function pup(e: PointerEvent) {
    if (e.pointerId !== pid) return;
    pid = -1;
    scrub = null;
    draw();
  }
  function setScrub(i: number) {
    if (i !== scrub) {
      if (scrub !== null) haptic('tick');
      scrub = i;
      draw();
    }
  }

  const tip = $derived.by(() => {
    if (scrub === null || !wrap) return null;
    const rows = series
      .map((s) => {
        const i = scrub! - (n - s.values.length);
        return i >= 0 && i < s.values.length ? { label: s.label, color: s.color, v: format(s.values[i]) } : null;
      })
      .filter((r) => r !== null);
    const w = wrap.clientWidth - padR;
    const x = (scrub / Math.max(1, n - 1)) * w;
    return { rows, x, left: x > w / 2, when: xLabel?.(scrub, n) };
  });
</script>

<div class="chart" bind:this={wrap} style="height:{height}px">
  <!-- svelte-ignore a11y_no_interactive_element_to_noninteractive_role -->
  <canvas
    bind:this={canvas}
    data-scrub
    role="img"
    aria-label={label}
    onpointerdown={pdown}
    onpointermove={pmove}
    onpointerup={pup}
    onpointercancel={pup}
  ></canvas>
  {#if tip}
    <div class="tip material" style="left:{tip.x}px" class:flip={tip.left}>
      {#if tip.when}<div class="when num">{tip.when}</div>{/if}
      {#each tip.rows as r}
        <div class="row"><i style="background:{r.color}"></i><span>{r.label}</span><b class="num">{r.v}</b></div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .chart {
    position: relative;
    width: 100%;
  }
  canvas {
    display: block;
    width: 100%;
    height: 100%;
    touch-action: pan-y;
  }
  .tip {
    position: absolute;
    top: 0;
    transform: translateX(10px);
    pointer-events: none;
    padding: 6px 10px;
    border-radius: 10px;
    box-shadow: var(--shadow-pop);
    font-size: var(--fs-caption1);
    min-width: 96px;
    animation: ao-fade-in 120ms var(--ease-out);
  }
  .tip.flip {
    transform: translateX(calc(-100% - 10px));
  }
  .when {
    color: var(--label-3);
    margin-bottom: 2px;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
  }
  .row i {
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }
  .row span {
    color: var(--label-2);
    flex: 1;
  }
  .row b {
    font-weight: var(--w-semibold);
  }
</style>
