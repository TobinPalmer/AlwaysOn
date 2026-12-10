<!--
  Miner chart (canvas): time-series lines/areas with the things the shared AreaChart can't do —
    · y ticks with one precision for every tick and the unit on the top one ("0 · 20 · 40 MH/s")
    · 4–5 x ticks with day context ("Yesterday 8 PM · 2 AM · 8 AM · 2 PM · Now")
    · gaps (null values) instead of cliffs, plus grey hatched x-regions ("Paused")
    · tappable highlight bands (≥ 44 px hit area, keyboard focusable) → onband(band, i)
    · an external, bindable scrub fraction so stacked charts share one crosshair (Health/Stocks)
    · several series, dashed reference lines (average, thresholds), reveal animation (reduce-motion aware)
    · y labels in a right gutter (sized to the widest tick, unit-bearing top tick above its line), so
      they never sit on the data; the gutter is inside the card's content inset. Stacked charts can
      share one gutter (bind:gutter to the same $state) so their x grids and crosshair line up
    · accessible like iOS Health: the canvas is role="img" with a one-line summary; an invisible native
      range over it is the adjustable slider (arrow keys / VoiceOver swipe up-down) with aria-valuetext;
      while the chart is scrubbed by touch / mouse, a visually hidden polite live region reads the
      value under the finger (throttled). `readout` overrides both (e.g. History's combined values)

    <MinerChart series={[{ values, color: 'var(--good)', label: 'Hashrate' }]} {times} unit="MH/s"
                format={(v) => `${v.toFixed(1)} MH/s`} paused={regions} bands={drops}
                onband={(b, i) => open(i)} bind:scrub />

  All x positions are fractions of [times[0], times[last]] (samples are assumed evenly spaced).
-->
<script lang="ts" module>
  import type { Tone } from './shared';

  export interface ChartSeries {
    /** display units; null = no data (draws a gap) */
    values: (number | null)[];
    color: string;
    label: string;
    /** gradient fill under the line (default: first series only) */
    fill?: boolean;
    dashed?: boolean;
    width?: number;
    /** include in the scrub tooltip (default true) */
    tip?: boolean;
  }
  export interface RefLine {
    value: number;
    color: string;
    label?: string;
    dashed?: boolean;
  }
  export interface ChartBand {
    f0: number;
    f1: number;
    tone?: Tone;
    /** tooltip + aria label ("Thermal dip, 4:09 PM, 13 min, −36%") */
    label?: string;
  }
  export type { XRegion } from './chartdata';

  const DAY = 86400e3;
  const startOfDay = (t: number) => {
    const d = new Date(t);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const hourFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric' });
  const hmFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
  const wdFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
  const mdFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
  const wdmdFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  /** "7:15" — hour:minute without the day period (for dense 15-min ticks) */
  const hmBare = (t: number) =>
    hmFmt
      .formatToParts(t)
      .filter((p) => p.type !== 'dayPeriod')
      .map((p) => p.value)
      .join('')
      .trim();

  /** Day context relative to now: '' (today), 'Yesterday', 'Tue', 'Nov 12'. */
  export function dayWord(t: number, now = Date.now()): string {
    const d = Math.round((startOfDay(now) - startOfDay(t)) / DAY);
    if (d <= 0) return '';
    if (d === 1) return 'Yesterday';
    if (d < 7) return wdFmt.format(t);
    return mdFmt.format(t);
  }

  /** Full timestamp for tooltips: "7:42 PM" · "Yesterday 7:42 PM" · "Tue, Nov 12" (+ time for ≤ 10 days). */
  export function whenText(t: number, spanMs: number, now = Date.now()): string {
    if (spanMs > 10 * DAY) return `${wdmdFmt.format(t)}, ${hourFmt.format(t)}`;
    const w = dayWord(t, now);
    return w ? `${w} ${hmFmt.format(t)}` : hmFmt.format(t);
  }

  export interface Tick {
    t: number;
    text: string;
  }
  /** Calendar-aligned x ticks for a span, first one with day context. The caller adds "Now". */
  export function timeTicks(t0: number, t1: number, now = Date.now()): Tick[] {
    const span = t1 - t0;
    if (span <= 0) return [];
    const out: Tick[] = [];
    if (span <= 2 * 3600e3) {
      const step = span <= 75 * 60e3 ? 15 * 60e3 : 30 * 60e3;
      for (let t = Math.ceil(t0 / step) * step; t < t1; t += step) out.push({ t, text: out.length ? hmBare(t) : hmFmt.format(t) });
    } else if (span <= 40 * 3600e3) {
      const step = span <= 8 * 3600e3 ? 2 * 3600e3 : 6 * 3600e3;
      const d = new Date(t0);
      d.setMinutes(0, 0, 0);
      let t = d.getTime();
      if (t < t0) t += 3600e3;
      for (; t < t1; t += step) {
        const w = out.length ? '' : dayWord(t, now);
        out.push({ t, text: w ? `${w} ${hourFmt.format(t)}` : hourFmt.format(t) });
      }
    } else {
      const days = span <= 10 * DAY ? 1 : 7;
      let t = startOfDay(t0);
      if (t < t0) t = startOfDay(t + DAY + 3600e3);
      for (; t < t1; t = startOfDay(t + days * DAY + 3600e3)) {
        const today = startOfDay(now) === t;
        out.push({ t, text: days === 1 ? (today ? 'Today' : wdFmt.format(t)) : mdFmt.format(t) });
      }
    }
    return out;
  }

  /** Axis with nice, evenly spaced ticks. `min`/`max` pin an end. */
  export function niceAxis(dmin: number, dmax: number, maxInt: number, min?: number, max?: number): { lo: number; hi: number; step: number; dec: number } {
    if (!Number.isFinite(dmin) || !Number.isFinite(dmax)) {
      dmin = min ?? 0;
      dmax = max ?? 1;
    }
    if (dmax <= dmin) dmax = dmin + (Math.abs(dmin) || 1);
    const bases = [1, 2, 2.5, 5];
    let best: { lo: number; hi: number; step: number; score: number } | null = null;
    const k0 = Math.floor(Math.log10((dmax - (min ?? dmin)) / maxInt));
    for (let k = k0 - 1; k <= k0 + 2; k++) {
      for (const b of bases) {
        const s = b * 10 ** k;
        const lo = min ?? Math.floor(dmin / s) * s;
        let hi: number;
        if (max != null) {
          hi = max;
          const r = (hi - lo) / s;
          if (Math.abs(r - Math.round(r)) > 1e-6) continue;
        } else hi = lo + Math.ceil((dmax + (dmax - lo) * 0.04 - lo) / s - 1e-9) * s;
        const ints = Math.round((hi - lo) / s);
        if (ints < 2 || ints > maxInt) continue;
        const score = (hi - lo) / (dmax - lo || 1) + (s % 1 && dmax >= 10 ? 0.35 : 0) + (ints === 2 ? 0.12 : 0) + (b === 2.5 ? 0.05 : 0);
        if (!best || score < best.score) best = { lo, hi, step: s, score };
      }
    }
    const r = best ?? { lo: min ?? dmin, hi: max ?? dmax, step: ((max ?? dmax) - (min ?? dmin)) / 2 };
    let dec = 0;
    while (dec < 3 && Math.abs(r.step * 10 ** dec - Math.round(r.step * 10 ** dec)) > 1e-6) dec++;
    if (r.lo % 1 || r.hi % 1) dec = Math.max(dec, 1);
    return { lo: r.lo, hi: r.hi, step: r.step, dec: Math.min(dec, 2) };
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import { onFrame } from '$lib/core/motion';
  import { settings } from '$lib/core/settings.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { easeOut, fillUnder, fitCanvas, lerp, resolveColor, strokeCurve, type Pt } from '$lib/ui/chart';
  import type { XRegion } from './chartdata';
  import { toneVar } from './shared';

  interface Props {
    series: ChartSeries[];
    /** unix ms per point (same length as the series) */
    times: number[];
    height?: number;
    /** pin the axis ends (e.g. min 0); default: nice bounds around the data */
    min?: number;
    max?: number;
    /** unit appended to the top y tick ("MH/s", "W", "°C") */
    unit?: string;
    /** tooltip value text (include the unit); default: tick precision + unit */
    format?: (v: number) => string;
    refs?: RefLine[];
    /** grey hatched "not mining" regions */
    paused?: XRegion[];
    /** draw the region caption ("Paused") in wide regions */
    pausedCaption?: boolean;
    bands?: ChartBand[];
    onband?: (b: ChartBand, i: number) => void;
    /** event ticks rising from the baseline (crash times …), f = 0..1 of the time domain */
    marks?: { f: number; color?: string }[];
    /** shared crosshair position, 0..1 of the time domain (null = none) */
    scrub?: number | null;
    /** accessible name */
    label?: string;
    /** max number of y intervals (default 4, 3 for short charts) */
    yTicks?: number;
    /** prepended to every y tick ("$") */
    prefix?: string;
    /** bindable y-label gutter in px: charts bound to one $state all use the widest one (aligned x grids) */
    gutter?: number;
    /** spoken value while scrubbed (aria-valuetext + live region); default: this chart's own values */
    readout?: string | null;
  }

  let {
    series,
    times,
    height = 160,
    min,
    max,
    unit = '',
    format,
    refs = [],
    paused = [],
    pausedCaption = true,
    bands = [],
    onband,
    marks = [],
    scrub = $bindable(null),
    label = 'Chart',
    yTicks,
    prefix = '',
    gutter = $bindable(),
    readout = null,
  }: Props = $props();

  let canvas = $state<HTMLCanvasElement>();
  let wrap = $state<HTMLDivElement>();
  let wrapW = $state(0);
  let active = $state(false);
  // y labels sit in a right gutter, just above their grid line; the top padding leaves room for the
  // top one (which carries the unit and may reach left over the plot's top padding, never the data)
  const PAD_T = 16;
  const PAD_B = 20;
  const GAP = 6;
  /** default gutter floor: wide enough for "100" / "$2.5", so stacked charts line up even unbound */
  const MIN_GUTTER = 30;
  const plotH = $derived(height - PAD_T - PAD_B);

  const n = $derived(times.length);
  const t0 = $derived(times[0] ?? 0);
  const t1 = $derived(times[n - 1] ?? 0);
  const span = $derived(t1 - t0);

  // ----- y axis -----
  const axis = $derived.by(() => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const s of series)
      for (const v of s.values)
        if (v != null && Number.isFinite(v)) {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
    for (const r of refs) {
      if (r.value < lo) lo = r.value;
      if (r.value > hi) hi = r.value;
    }
    if (!Number.isFinite(lo)) {
      lo = min ?? 0;
      hi = max ?? 1;
    }
    return niceAxis(lo, hi, yTicks ?? (height < 140 ? 3 : 4), min, max);
  });
  const tickText = (v: number) => prefix + (Math.abs(v) < 1e-9 ? 0 : v).toFixed(axis.dec);
  const withUnit = (s: string) => (!unit ? s : /^[°/%]/.test(unit) ? `${s}${unit}` : `${s} ${unit}`);
  const fmt = $derived(format ?? ((v: number) => withUnit(v.toFixed(Math.max(axis.dec, Math.abs(v) < 10 ? 1 : 0)))));

  // ----- y-label gutter: the widest tick below the top one (+ a gap to the data) -----
  let measureCtx: CanvasRenderingContext2D | null = null;
  const need = $derived.by(() => {
    measureCtx ??= document.createElement('canvas').getContext('2d');
    if (!measureCtx) return 28;
    measureCtx.font = `500 11px ${getComputedStyle(document.body).fontFamily}`;
    let wMax = 0;
    for (let v = axis.lo; v < axis.hi - axis.step / 2; v += axis.step) wMax = Math.max(wMax, measureCtx.measureText(tickText(v)).width);
    return Math.ceil(wMax) + GAP;
  });
  const gut = $derived(Math.max(need, MIN_GUTTER, gutter ?? 0));
  // shared gutter: raise the bound value to this chart's need (the owner resets it on new data)
  $effect(() => {
    if (gutter !== undefined && need > gutter) gutter = need;
  });
  const plotW = $derived(Math.max(0, wrapW - gut));

  // ----- animation state (not reactive: driven by the frame loop) -----
  let loShown = 0;
  let hiShown = 1;
  let reveal = 1;
  let visible = true;
  let stop: (() => void) | null = null;
  let lastSpan = 0;

  const isNow = $derived(n > 1 && Date.now() - t1 < Math.max(5 * 60e3, ((t1 - t0) / (n - 1)) * 3));
  const ticks = $derived(timeTicks(t0, t1));

  const xOf = (f: number) => f * plotW;
  const fOfIdx = (i: number) => (n > 1 ? (times[i] - t0) / (span || 1) : 0);
  const idxOf = (f: number) => {
    if (n < 2) return 0;
    // nearest sample by time
    const t = t0 + f * span;
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (times[m] < t) lo = m;
      else hi = m;
    }
    return t - times[lo] < times[hi] - t ? lo : hi;
  };

  function frame(_now: number, dt: number) {
    let moving = false;
    const k = 1 - Math.pow(0.002, dt / 1000);
    if (Math.abs(hiShown - axis.hi) > (axis.hi - axis.lo) * 0.002 || Math.abs(loShown - axis.lo) > (axis.hi - axis.lo) * 0.002) {
      hiShown = lerp(hiShown, axis.hi, k);
      loShown = lerp(loShown, axis.lo, k);
      moving = true;
    } else {
      hiShown = axis.hi;
      loShown = axis.lo;
    }
    if (reveal < 1) {
      reveal = Math.min(1, reveal + dt / 720);
      moving = true;
    }
    draw();
    if (!moving) {
      stop = null;
      return false;
    }
  }
  const kick = () => {
    if (!stop) stop = onFrame(frame);
  };

  function draw() {
    if (!canvas || !visible) return;
    const f = fitCanvas(canvas);
    if (!f) return;
    const { ctx, w, h } = f;
    const family = getComputedStyle(document.body).fontFamily;
    const font = `500 11px ${family}`;
    const lo = loShown;
    const hi = hiShown;

    // plot stops at the label gutter; the grid runs on under the labels to the content edge
    const pw = Math.max(0, w - gut);
    const ph = h - PAD_T - PAD_B;
    const top = PAD_T;
    const bottom = top + ph;
    const y = (v: number) => bottom - ((v - lo) / (hi - lo || 1)) * ph;
    const X = (fr: number) => fr * pw;
    const label3 = resolveColor('var(--label-3)');
    const sep = resolveColor('var(--separator)');

    // paused regions: faint fill + diagonal hatching
    if (paused.length) {
      ctx.save();
      for (const r of paused) {
        const x0 = X(r.f0);
        const x1 = X(r.f1);
        if (x1 - x0 < 0.5) continue;
        const rc = r.tone ? resolveColor(r.tone) : label3;
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0, top, x1 - x0, ph);
        ctx.clip();
        ctx.fillStyle = rc;
        ctx.globalAlpha = r.tone ? 0.1 : 0.07;
        ctx.fillRect(x0, top, x1 - x0, ph);
        ctx.globalAlpha = r.tone ? 0.28 : 0.2;
        ctx.strokeStyle = rc;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = x0 - ph; x < x1; x += 6) {
          ctx.moveTo(x, bottom);
          ctx.lineTo(x + ph, top);
        }
        ctx.stroke();
        ctx.restore();
        // a state marker ("On hold since 2:14 PM"): a solid edge at the transition; its caption sits
        // inside the region when it fits, else just left of the edge
        if (r.edge) {
          ctx.save();
          ctx.strokeStyle = rc;
          ctx.globalAlpha = 0.8;
          ctx.lineWidth = 1.5;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(Math.round(x0) + 0.5, top);
          ctx.lineTo(Math.round(x0) + 0.5, bottom);
          ctx.stroke();
          ctx.restore();
        }
        if (pausedCaption && r.label) {
          ctx.font = `600 10px ${family}`;
          const tw = ctx.measureText(r.label).width;
          const inside = x1 - x0 > tw + 10;
          if (inside || r.edge) {
            ctx.fillStyle = rc;
            ctx.globalAlpha = 0.95;
            ctx.textBaseline = 'top';
            ctx.fillText(r.label, inside ? x0 + 5 : Math.max(2, x0 - 5 - tw), top + 4);
            ctx.globalAlpha = 1;
          }
        }
      }
      ctx.restore();
    }

    // event ticks (crashes): short bars rising from the baseline
    if (marks.length) {
      ctx.save();
      for (const mk of marks) {
        const x = Math.round(X(mk.f)) + 0.5;
        ctx.strokeStyle = resolveColor(mk.color ?? 'var(--bad)');
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x, bottom - 1);
        ctx.lineTo(x, bottom - 12);
        ctx.stroke();
      }
      ctx.restore();
    }

    // grid (labels are drawn over the series further down)
    const gridYs: { yy: number; text: string }[] = [];
    ctx.save();
    ctx.strokeStyle = sep;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 3]);
    for (let v = axis.lo; v <= axis.hi + axis.step / 2; v += axis.step) {
      const yy = Math.round(y(v)) + 0.5;
      if (yy < top - 1 || yy > bottom + 1) continue;
      ctx.beginPath();
      ctx.moveTo(0, yy);
      ctx.lineTo(w, yy);
      ctx.stroke();
      const isTop = Math.abs(v - axis.hi) < axis.step / 2;
      gridYs.push({ yy, text: isTop ? withUnit(tickText(v)) : tickText(v) });
    }
    ctx.restore();

    // x ticks: calendar ticks + "Now", collision-free
    if (n > 1 && span > 0) {
      ctx.save();
      ctx.font = font;
      ctx.fillStyle = label3;
      ctx.textBaseline = 'bottom';
      const items: { x: number; text: string; align: 'left' | 'center' | 'right'; w: number; keep: boolean }[] = [];
      for (const tk of ticks) {
        const x = X((tk.t - t0) / span);
        items.push({ x, text: tk.text, align: 'center', w: ctx.measureText(tk.text).width, keep: false });
      }
      const endText = isNow ? 'Now' : hmFmt.format(t1);
      const endW = ctx.measureText(endText).width;
      const boxes: [number, number][] = [[pw - endW, pw]];
      ctx.textAlign = 'right';
      ctx.fillText(endText, pw, h);
      for (const it of items) {
        let a = it.x - it.w / 2;
        if (a < 0) a = 0;
        const b = a + it.w;
        if (boxes.some(([p, q]) => a < q + 10 && b > p - 10)) continue;
        boxes.push([a, b]);
        ctx.textAlign = 'left';
        ctx.fillText(it.text, a, h);
        // a tiny tick mark on the baseline
        ctx.globalAlpha = 0.5;
        ctx.fillRect(Math.round(it.x), bottom + 1, 1, 3);
        ctx.globalAlpha = 1;
      }
      ctx.restore();
    }

    // drop bands (tinted, crisp edges, a dot on top marks them as tappable)
    if (bands.length) {
      ctx.save();
      for (const b of bands) {
        const c = resolveColor(toneVar(b.tone ?? 'warn'));
        let x0 = X(b.f0);
        let x1 = X(b.f1);
        if (x1 - x0 < 4) {
          const m = (x0 + x1) / 2;
          x0 = m - 2;
          x1 = m + 2;
        }
        ctx.fillStyle = c;
        ctx.globalAlpha = 0.18;
        ctx.fillRect(x0, top, x1 - x0, ph);
        ctx.globalAlpha = 0.7;
        ctx.fillRect(Math.round(x0), top, 1, ph);
        ctx.fillRect(Math.round(x1) - 1, top, 1, ph);
        ctx.globalAlpha = 1;
        ctx.beginPath();
        ctx.arc((x0 + x1) / 2, top + 1, 3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // reference lines
    for (const r of refs) {
      const yy = Math.round(y(r.value)) + 0.5;
      if (yy < top || yy > bottom) continue;
      ctx.save();
      ctx.strokeStyle = resolveColor(r.color);
      ctx.lineWidth = 1.5;
      if (r.dashed !== false) ctx.setLineDash([4, 4]);
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      ctx.moveTo(0, yy);
      ctx.lineTo(pw, yy);
      ctx.stroke();
      ctx.restore();
    }

    // series, split into segments at nulls; revealed left → right on enter
    const rev = settings.reducedMotion ? 1 : easeOut(reveal);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, pw * rev, h);
    ctx.clip();
    series.forEach((s, si) => {
      const color = resolveColor(s.color);
      const segs: Pt[][] = [];
      let cur: Pt[] = [];
      for (let i = 0; i < s.values.length && i < n; i++) {
        const v = s.values[i];
        if (v == null || !Number.isFinite(v)) {
          if (cur.length) segs.push(cur);
          cur = [];
          continue;
        }
        cur.push({ x: X(fOfIdx(i)), y: y(v) });
      }
      if (cur.length) segs.push(cur);
      for (const seg of segs) {
        if (seg.length === 1) {
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(seg[0].x, seg[0].y, (s.width ?? 2) / 1.2, 0, Math.PI * 2);
          ctx.fill();
          continue;
        }
        if (s.fill ?? si === 0) fillUnder(ctx, seg, bottom, color, 0.24, top);
        ctx.save();
        if (s.dashed) ctx.setLineDash([4, 4]);
        strokeCurve(ctx, seg, color, s.width ?? 2);
        ctx.restore();
      }
    });
    ctx.restore();

    // y labels (one precision, unit on top): in the gutter, right-aligned to the content edge, sitting
    // on their grid line; the halo in the background colour keeps them crisp over the grid / a
    // series that reaches the top
    ctx.save();
    ctx.font = font;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = haloColor();
    ctx.fillStyle = label3;
    for (const g of gridYs) {
      ctx.strokeText(g.text, w - 1, g.yy - 2);
      ctx.fillText(g.text, w - 1, g.yy - 2);
    }
    ctx.restore();

    // crosshair + dots
    if (scrub != null && n > 1) {
      const i = idxOf(scrub);
      const x = Math.round(X(fOfIdx(i))) + 0.5;
      ctx.save();
      ctx.strokeStyle = resolveColor('var(--label-2)');
      ctx.globalAlpha = 0.7;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, bottom);
      ctx.stroke();
      ctx.globalAlpha = 1;
      const bg = resolveColor('var(--surface)');
      for (const s of series) {
        const v = s.values[i];
        if (v == null || s.dashed) continue;
        ctx.beginPath();
        ctx.arc(x, y(v), 4.5, 0, Math.PI * 2);
        ctx.fillStyle = bg;
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = resolveColor(s.color);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  /** the first opaque background behind the chart (card / sheet / page), for the label halo */
  let halo: { key: string; c: string } | null = null;
  function haloColor(): string {
    const key = `${settings.theme}|${settings.current.accent}`;
    if (halo?.key === key) return halo.c;
    let c = resolveColor('var(--surface)');
    for (let el: Element | null = wrap ?? null; el; el = el.parentElement) {
      const bg = getComputedStyle(el).backgroundColor;
      if (bg && bg !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(bg)) {
        c = bg;
        break;
      }
    }
    halo = { key, c };
    return c;
  }

  // data changes: re-target the axis; a new domain (first data / range switch, i.e. the span
  // changes by more than ~2×) replays the left-to-right reveal
  $effect(() => {
    void series;
    void times;
    void refs;
    void paused;
    void bands;
    void marks;
    void height;
    const a = axis;
    const reduce = settings.reducedMotion;
    untrack(() => {
      if (n > 1) {
        const first = lastSpan === 0;
        const ratio = first ? Infinity : Math.max(span / lastSpan, lastSpan / span);
        if (ratio > 1.9) {
          if (!reduce) reveal = 0;
          lastSpan = span;
        }
        if (first) {
          loShown = a.lo;
          hiShown = a.hi;
        }
      }
      if (reduce) {
        loShown = a.lo;
        hiShown = a.hi;
        reveal = 1;
      }
      kick();
      draw();
    });
  });

  // scrub moved (possibly by a sibling chart) / theme / gutter changed → repaint
  $effect(() => {
    void scrub;
    void gut;
    void settings.theme;
    void settings.current.accent;
    const r = requestAnimationFrame(() => draw());
    return () => cancelAnimationFrame(r);
  });

  $effect(() => {
    if (!canvas || !wrap) return;
    const ro = new ResizeObserver(() => {
      wrapW = wrap!.clientWidth;
      draw();
    });
    ro.observe(wrap);
    wrapW = wrap.clientWidth;
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (visible) draw();
    });
    io.observe(canvas);
    return () => {
      ro.disconnect();
      io.disconnect();
      stop?.();
      stop = null;
    };
  });

  // ----- scrubbing (touch: horizontal drag; mouse: hover) -----
  let pid = -1;
  let sx = 0;
  let sy = 0;
  let decided = false;
  let dragged = false;
  function fracAt(clientX: number) {
    const r = wrap!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, plotW)));
  }
  /** `buzz`: a selection haptic when the scrub engages and a tick per sample step (touch / keys, not mouse hover) */
  function setScrub(f: number | null, buzz = true) {
    if (f == null) {
      if (scrub != null) scrub = null;
      active = false;
      return;
    }
    const i = idxOf(f);
    const snapped = fOfIdx(i);
    if (scrub == null || idxOf(scrub) !== i) {
      if (buzz) haptic(scrub == null || !active ? 'select' : 'tick');
      scrub = snapped;
    }
    active = true;
  }
  function pdown(e: PointerEvent) {
    if (n < 2 || e.pointerType === 'mouse') return;
    pid = e.pointerId;
    sx = e.clientX;
    sy = e.clientY;
    decided = false;
    dragged = false;
  }
  function pmove(e: PointerEvent) {
    if (n < 2) return;
    byPointer = true;
    if (e.pointerType === 'mouse') {
      if (e.clientX - wrap!.getBoundingClientRect().left > plotW) return setScrub(null);
      return setScrub(fracAt(e.clientX), false);
    }
    if (e.pointerId !== pid) return;
    if (!decided) {
      const dx = Math.abs(e.clientX - sx);
      const dy = Math.abs(e.clientY - sy);
      if (dy > 8 && dy > dx) {
        pid = -1; // vertical: let the page scroll
        return;
      }
      if (dx <= 6) return;
      decided = true;
      dragged = true;
      wrap!.setPointerCapture(pid);
    }
    setScrub(fracAt(e.clientX));
  }
  function pup(e: PointerEvent) {
    if (e.pointerId !== pid) return;
    pid = -1;
    if (decided) setScrub(null);
    // let a click that follows a drag be swallowed
    setTimeout(() => (dragged = false), 0);
  }
  function pleave(e: PointerEvent) {
    if (e.pointerType === 'mouse') setScrub(null);
  }
  function key(e: KeyboardEvent) {
    if (n < 2) return;
    const i = scrub == null ? n - 1 : idxOf(scrub);
    const stepBy = e.shiftKey ? Math.max(1, Math.round(n / 12)) : 1;
    let j = i;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') j = Math.max(0, i - stepBy);
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') j = Math.min(n - 1, i + stepBy);
    else if (e.key === 'PageDown') j = Math.max(0, i - Math.max(1, Math.round(n / 12)));
    else if (e.key === 'PageUp') j = Math.min(n - 1, i + Math.max(1, Math.round(n / 12)));
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = n - 1;
    else if (e.key === 'Escape') return setScrub(null);
    else return;
    e.preventDefault();
    byPointer = false;
    setScrub(fOfIdx(j));
  }
  function bandClick(b: ChartBand, i: number) {
    if (dragged) return;
    haptic('light');
    onband?.(b, i);
  }

  // ----- tooltip -----
  const tip = $derived.by(() => {
    if (scrub == null || n < 2 || !plotW) return null;
    const i = idxOf(scrub);
    const f = fOfIdx(i);
    const region = paused.find((r) => f >= r.f0 && f <= r.f1);
    const band = bands.find((b) => f >= b.f0 - 0.004 && f <= b.f1 + 0.004);
    const rows = series
      .filter((s) => s.tip !== false)
      .map((s) => ({ label: s.label, color: s.color, dashed: !!s.dashed, v: s.values[i] }))
      .filter((r) => r.v != null)
      .map((r) => ({ ...r, text: fmt(r.v as number) }));
    const x = f * plotW;
    return { x, flip: x > plotW / 2, rows, when: whenText(times[i], span), region: region?.label ?? (region ? 'Paused' : null), band: band?.label ?? null, tone: band?.tone ?? 'warn' };
  });
  const valueText = $derived.by(() => {
    if (n < 2) return 'No data';
    const i = scrub == null ? n - 1 : idxOf(scrub);
    const f = fOfIdx(i);
    const region = paused.find((r) => f >= r.f0 && f <= r.f1);
    const band = bands.find((b) => f >= b.f0 - 0.004 && f <= b.f1 + 0.004);
    const vals = series
      .filter((s) => s.tip !== false && s.values[i] != null)
      .map((s) => `${s.label} ${fmt(s.values[i] as number)}`);
    const when = i === n - 1 && isNow ? 'Now' : whenText(times[i], span);
    return [when, region && (region.label ?? 'Paused'), band?.label, ...vals].filter(Boolean).join(', ');
  });
  /** one-sentence summary for the chart image (VoiceOver reads it before the adjustable slider) */
  const summary = $derived.by(() => {
    if (n < 2) return `${label}: no data yet`;
    const parts = [`${label}, ${whenText(t0, span)} to ${isNow ? 'now' : whenText(t1, span)}`];
    for (const s of series) {
      if (s.tip === false) continue;
      let lo = Infinity;
      let hi = -Infinity;
      let last: number | null = null;
      for (const v of s.values)
        if (v != null && Number.isFinite(v)) {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
          last = v;
        }
      if (last == null) continue;
      parts.push(`${s.label} between ${fmt(lo)} and ${fmt(hi)}, latest ${fmt(last)}`);
    }
    for (const r of refs) if (r.label) parts.push(`${r.label} ${fmt(r.value)}`);
    if (bands.length) parts.push(`${bands.length} highlighted ${bands.length === 1 ? 'drop' : 'drops'}`);
    if (paused.length) parts.push(`paused ${paused.length === 1 ? 'once' : `${paused.length} times`}`);
    return parts.join('. ') + '.';
  });
  const cur = $derived(n < 2 ? 0 : scrub == null ? n - 1 : idxOf(scrub));

  // ----- spoken value: the slider's aria-valuetext (keyboard / VoiceOver adjust) and, while scrubbed
  // by touch or mouse (no focus on the slider), a polite live region updated at most every 750 ms
  const spoken = $derived(readout && scrub != null ? readout : valueText);
  let byPointer = $state(false);
  let liveText = $state('');
  let liveAt = 0;
  $effect(() => {
    const t = spoken;
    if (!active || !byPointer) return;
    const timer = setTimeout(
      () => {
        liveText = t;
        liveAt = performance.now();
      },
      Math.max(0, liveAt + 750 - performance.now()),
    );
    return () => clearTimeout(timer);
  });
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="mc"
  bind:this={wrap}
  style="height:{height}px"
  onpointerdown={pdown}
  onpointermove={pmove}
  onpointerup={pup}
  onpointercancel={pup}
  onpointerleave={pleave}
>
  <!-- role="img" is valid ARIA for a canvas (Svelte lists canvas as interactive) -->
  <!-- svelte-ignore a11y_no_interactive_element_to_noninteractive_role -->
  <canvas bind:this={canvas} data-scrub role="img" aria-label={summary}></canvas>
  <!-- the adjustable part: a native range (arrow keys; VoiceOver swipe up / down), invisible over the chart -->
  <input
    class="ax"
    type="range"
    min="0"
    max={Math.max(0, n - 1)}
    step="1"
    value={cur}
    disabled={n < 2}
    aria-label="{label} values"
    aria-valuetext={spoken}
    onkeydown={key}
    oninput={(e) => {
      byPointer = false;
      setScrub(fOfIdx(Number(e.currentTarget.value)));
    }}
    onblur={() => setScrub(null)}
  />
  <div class="sr-only" aria-live="polite" aria-atomic="true">{liveText}</div>

  {#if onband && plotW > 0}
    {#each bands as b, i (i)}
      {@const x0 = xOf(b.f0)}
      {@const x1 = xOf(b.f1)}
      {@const w = Math.max(44, x1 - x0)}
      {@const left = Math.max(0, Math.min(plotW - w, (x0 + x1) / 2 - w / 2))}
      <button
        type="button"
        class="hit"
        style="left:{left}px; width:{w}px; top:{PAD_T - 4}px; height:{plotH + 8}px; --b:{toneVar(b.tone ?? 'warn')}"
        aria-label={b.label ?? `Hashrate drop ${i + 1}`}
        onclick={() => bandClick(b, i)}
      ></button>
    {/each}
  {/if}

  {#if tip}
    <div class="tip material" class:flip={tip.flip} style="left:{tip.x}px" aria-hidden="true">
      {#if active}<div class="when num">{tip.when}</div>{/if}
      {#if tip.band}<div class="flag" style="--b:{toneVar(tip.tone)}">{tip.band}</div>{/if}
      {#if tip.region}<div class="flag paused">{tip.region}</div>{/if}
      {#each tip.rows as r (r.label)}
        <div class="row"><i class:dash={r.dashed} style="--c:{r.color}"></i><span>{r.label}</span><b class="num">{r.text}</b></div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .mc {
    position: relative;
    width: 100%;
    touch-action: pan-y;
    -webkit-user-select: none;
    user-select: none;
  }
  canvas {
    display: block;
    width: 100%;
    height: 100%;
    border-radius: 6px;
  }
  .mc:has(.ax:focus-visible) canvas {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  .ax {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    appearance: none;
    /* the canvas wrapper owns touch scrubbing; this is only for keyboard / assistive tech */
    pointer-events: none !important;
  }
  .hit {
    position: absolute;
    padding: 0;
    margin: 0;
    border: 0;
    background: transparent;
    border-radius: 8px;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: background-color 160ms var(--ease-out);
  }
  .hit:active {
    background: color-mix(in srgb, var(--b) 14%, transparent);
  }
  .hit:focus-visible {
    outline: 2px solid var(--b);
    outline-offset: -2px;
  }
  @media (hover: hover) {
    .hit:hover {
      background: color-mix(in srgb, var(--b) 10%, transparent);
    }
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
    min-width: 104px;
    max-width: 210px;
    z-index: 2;
    animation: ao-fade-in 120ms var(--ease-out);
  }
  .tip.flip {
    transform: translateX(calc(-100% - 10px));
  }
  .when {
    color: var(--label-3);
    margin-bottom: 2px;
    white-space: nowrap;
  }
  .flag {
    font-weight: var(--w-semibold);
    color: color-mix(in srgb, var(--b) 85%, var(--label));
    margin-bottom: 2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .flag.paused {
    color: var(--label-2);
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
    background: var(--c);
    flex: none;
  }
  .row i.dash {
    height: 0;
    width: 10px;
    border-radius: 0;
    background: none;
    border-top: 2px dashed var(--c);
  }
  .row span {
    color: var(--label-2);
    flex: 1;
  }
  .row b {
    font-weight: var(--w-semibold);
    color: var(--label);
  }
</style>
