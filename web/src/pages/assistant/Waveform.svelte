<!--
  Live voice waveform. New bars enter from the right edge and the row glides left; older bars fade out
  under a left-edge mask (no placeholder run, so it never reads as a progress bar). The amplitude
  follows `level()` through a spring, so bars swell and settle instead of jumping; per-bar texture is a
  smooth deterministic wave (no random jitter).
    <Waveform level={() => dictation.level} />
  Reduce motion: a still, centred bar pattern that only changes height (no scrolling, no easing).
-->
<script lang="ts">
  import { onFrame } from '$lib/core/motion';
  import { settings } from '$lib/core/settings.svelte.js';

  interface Props {
    level: () => number;
    active?: boolean;
    /** CSS px */
    height?: number;
    /** bar width + gap (CSS px) */
    pitch?: number;
    barWidth?: number;
    /** bars per second entering from the right */
    rate?: number;
    /** CSS color (defaults to the accent) */
    color?: string;
  }
  let { level, active = true, height = 32, pitch = 5, barWidth = 3, rate = 15, color }: Props = $props();

  let cv = $state<HTMLCanvasElement>();
  const reduced = $derived(settings.reducedMotion);

  $effect(() => {
    const canvas = cv;
    if (!canvas || !active) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const still = reduced;

    let w = 0;
    let h = 0;
    let dpr = 1;
    let fill = '#0a84ff';
    let fillAt = -1e9;
    const hist: number[] = [];
    let off = 0; // px scrolled since the newest bar entered
    let x = 0.06; // spring position (amplitude)
    let v = 0;
    let lastPush = 0;
    let tex = 1;
    let seq = 0;
    const speed = pitch * rate; // px per second

    const resize = () => {
      dpr = Math.min(3, devicePixelRatio || 1);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const bar = (cx: number, amp: number) => {
      const bh = Math.max(barWidth, amp * h);
      const r = barWidth / 2;
      const y = (h - bh) / 2;
      ctx.beginPath();
      ctx.roundRect(cx - r, y, barWidth, bh, r);
      ctx.fill();
    };

    const draw = (now: number, dt: number) => {
      if (now - fillAt > 800) {
        fill = color || getComputedStyle(canvas).color || fill;
        fillAt = now;
      }
      const target = Math.max(0.06, Math.min(1, level()));
      const n = Math.max(1, Math.floor(w / pitch));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = fill;

      if (still) {
        // a quiet, static silhouette scaled by the level (updated ~4×/s)
        if (now - lastPush < 250 && hist.length) {
          /* keep */
        } else {
          lastPush = now;
          hist.length = 0;
          for (let i = 0; i < n; i++) {
            const c = 1 - Math.abs(i - (n - 1) / 2) / (n / 2);
            hist.push(0.12 + target * (0.25 + 0.75 * c) * (0.6 + 0.4 * Math.abs(Math.sin(i * 1.7))));
          }
        }
        hist.forEach((a, i) => bar(i * pitch + pitch / 2 + (w - n * pitch) / 2, a));
        return;
      }

      // spring toward the live level: snappy rise, softer fall
      const s = Math.min(0.05, dt / 1000);
      const k = target > x ? 520 : 220;
      const c = target > x ? 34 : 26;
      for (let t = s; t > 0; t -= 1 / 240) {
        const step = Math.min(t, 1 / 240);
        v += (-k * (x - target) - c * v) * step;
        x += v * step;
      }
      x = Math.max(0.04, Math.min(1.05, x));

      off += speed * s;
      while (off >= pitch) {
        off -= pitch;
        hist.push(Math.max(0.06, x * tex));
        // a touch of smooth, deterministic texture so a steady voice still reads as speech
        // (slow interfering sines rather than random jitter: neighbouring bars flow into each other)
        seq++;
        tex = 0.8 + 0.2 * Math.sin(seq * 0.9) * Math.cos(seq * 0.37);
        if (hist.length > n + 2) hist.shift();
      }
      // the entering bar slides in past the right edge and tracks the spring live until it lands
      const right = w - pitch / 2;
      bar(right + pitch - off, Math.max(0.06, x * tex) * (0.4 + 0.6 * (off / pitch)));
      for (let i = hist.length - 1, j = 0; i >= 0; i--, j++) bar(right - off - j * pitch, hist[i]);
    };

    const stop = onFrame((now, dt) => {
      draw(now, dt);
    });
    return () => {
      stop();
      ro.disconnect();
    };
  });
</script>

<canvas bind:this={cv} class="wave" style="height:{height}px" aria-hidden="true"></canvas>

<style>
  .wave {
    display: block;
    width: 100%;
    min-width: 0;
    color: var(--accent);
    -webkit-mask-image: linear-gradient(to right, transparent 0, #000 38%);
    mask-image: linear-gradient(to right, transparent 0, #000 38%);
  }
</style>
