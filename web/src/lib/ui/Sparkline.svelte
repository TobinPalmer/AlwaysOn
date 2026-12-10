<!--
  Live sparkline (canvas). New points glide in from the right; the scale eases.
  <Sparkline data={history} color="var(--accent)" height={36} max={100} />
-->
<script lang="ts">
  import { onFrame } from '$lib/core/motion';
  import { settings } from '$lib/core/settings.svelte.js';
  import { easeOut, fillUnder, fitCanvas, lerp, resolveColor, strokeCurve, type Pt } from './chart';

  interface Props {
    data: number[];
    color?: string;
    height?: number;
    min?: number;
    max?: number;
    fill?: boolean;
    width?: number;
    strokeWidth?: number;
    dot?: boolean;
    label?: string;
  }
  let { data, color = 'var(--accent)', height = 36, min, max, fill = true, strokeWidth = 2, dot = true, label }: Props = $props();

  let canvas = $state<HTMLCanvasElement>();
  let visible = true;

  // animation state
  let shown: number[] = [];
  let incoming: number[] | null = null;
  let progress = 1;
  let lo = 0;
  let hi = 1;
  let loT = 0;
  let hiT = 1;
  let stop: (() => void) | null = null;

  function targetRange(d: number[]) {
    let a = min ?? Math.min(...d);
    let b = max ?? Math.max(...d);
    if (min === undefined) a = a - (b - a) * 0.15;
    if (max === undefined) b = b + (b - a) * 0.15;
    if (b - a < 1e-6) {
      b = a + 1;
    }
    return [a, b];
  }

  function draw() {
    if (!canvas) return;
    const f = fitCanvas(canvas);
    if (!f) return;
    const { ctx, w, h } = f;
    const c = resolveColor(color, canvas);
    const pad = strokeWidth + (dot ? 3 : 0);
    const series = incoming ?? shown;
    if (series.length < 2) return;
    const n = shown.length;
    const step = (w - pad) / Math.max(1, n - 1);
    const shift = incoming ? easeOut(progress) : 0;
    const pts: Pt[] = series.map((v, i) => ({
      x: (i - shift) * step,
      y: pad + (1 - (v - lo) / (hi - lo)) * (h - pad * 2),
    }));
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();
    if (fill) fillUnder(ctx, pts, h, c, 0.22);
    strokeCurve(ctx, pts, c, strokeWidth);
    ctx.restore();
    if (dot) {
      const last = pts[pts.length - 1];
      const lx = Math.min(last.x, w - pad);
      ctx.beginPath();
      ctx.arc(lx, last.y, 3.25, 0, Math.PI * 2);
      ctx.fillStyle = c;
      ctx.fill();
    }
  }

  function step(_now: number, dt: number) {
    let moving = false;
    if (incoming) {
      progress = Math.min(1, progress + dt / 700);
      if (progress >= 1) {
        shown = incoming.slice(1);
        incoming = null;
      } else moving = true;
    }
    const k = 1 - Math.pow(0.0025, dt / 1000);
    lo = lerp(lo, loT, k);
    hi = lerp(hi, hiT, k);
    if (Math.abs(lo - loT) > (hiT - loT) * 0.002 || Math.abs(hi - hiT) > (hiT - loT) * 0.002) moving = true;
    else {
      lo = loT;
      hi = hiT;
    }
    if (visible) draw();
    if (!moving) {
      stop = null;
      return false;
    }
  }

  function kick() {
    if (!stop) stop = onFrame(step);
  }

  $effect(() => {
    const d = data.slice();
    if (d.length < 2) {
      shown = d;
      draw();
      return;
    }
    [loT, hiT] = targetRange(d);
    const reduce = settings.reducedMotion;
    // shifted window: old[1..] == new[..-1]
    const isShift =
      !reduce &&
      shown.length === d.length &&
      shown.length > 2 &&
      shown[shown.length - 1] === d[d.length - 2] &&
      shown[1] === d[0];
    if (isShift) {
      incoming = [...shown, d[d.length - 1]];
      progress = 0;
      kick();
    } else {
      if (incoming) incoming = null;
      const first = shown.length === 0;
      shown = d;
      if (first || reduce) {
        lo = loT;
        hi = hiT;
        draw();
      } else kick();
      draw();
    }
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

  // redraw on theme/accent change
  $effect(() => {
    void settings.theme;
    void settings.current.accent;
    requestAnimationFrame(() => draw());
  });
</script>

<!-- svelte-ignore a11y_no_interactive_element_to_noninteractive_role -->
<canvas bind:this={canvas} class="spark" style="height:{height}px" role="img" aria-label={label}></canvas>

<style>
  .spark {
    display: block;
    width: 100%;
  }
</style>
