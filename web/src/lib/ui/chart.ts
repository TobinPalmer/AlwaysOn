// Canvas chart helpers: DPR-aware sizing, monotone cubic curves (no overshoot), colour resolution.

export interface Pt {
  x: number;
  y: number;
}

export function fitCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number; dpr: number } | null {
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return null;
  const W = Math.round(w * dpr);
  const H = Math.round(h * dpr);
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h, dpr };
}

/** Resolve any CSS colour (incl. var(--x), oklch) to something canvas understands. */
const colorCache = new Map<string, string>();
let probe: HTMLSpanElement | null = null;
export function resolveColor(css: string, scope: Element = document.documentElement): string {
  const key = css + '|' + (document.documentElement.dataset.theme ?? '') + (document.documentElement.dataset.accent ?? '');
  const hit = colorCache.get(key);
  if (hit) return hit;
  if (!probe) {
    probe = document.createElement('span');
    probe.style.display = 'none';
  }
  scope.appendChild(probe);
  probe.style.color = css;
  const c = getComputedStyle(probe).color;
  probe.remove();
  colorCache.set(key, c);
  return c;
}
export function clearColorCache() {
  colorCache.clear();
}

/** Trace a monotone cubic spline through pts (Fritsch–Carlson). Assumes increasing x. */
export function tracePath(ctx: CanvasRenderingContext2D, pts: Pt[], move = true) {
  const n = pts.length;
  if (!n) return;
  if (move) ctx.moveTo(pts[0].x, pts[0].y);
  else ctx.lineTo(pts[0].x, pts[0].y);
  if (n === 1) return;
  if (n === 2) {
    ctx.lineTo(pts[1].x, pts[1].y);
    return;
  }
  const dx: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx[i] = pts[i + 1].x - pts[i].x;
    m[i] = dx[i] ? (pts[i + 1].y - pts[i].y) / dx[i] : 0;
  }
  const t: number[] = [m[0]];
  for (let i = 1; i < n - 1; i++) {
    if (m[i - 1] * m[i] <= 0) t[i] = 0;
    else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      t[i] = (w1 + w2) / (w1 / m[i - 1] + w2 / m[i]);
    }
  }
  t[n - 1] = m[n - 2];
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    ctx.bezierCurveTo(pts[i].x + h, pts[i].y + h * t[i], pts[i + 1].x - h, pts[i + 1].y - h * t[i + 1], pts[i + 1].x, pts[i + 1].y);
  }
}

/** Fill under a curve with a vertical fade (colour → transparent). Call on a clean canvas region. */
export function fillUnder(ctx: CanvasRenderingContext2D, pts: Pt[], bottom: number, color: string, alpha = 0.28, top = 0) {
  if (pts.length < 2) return;
  ctx.save();
  ctx.beginPath();
  tracePath(ctx, pts);
  ctx.lineTo(pts[pts.length - 1].x, bottom);
  ctx.lineTo(pts[0].x, bottom);
  ctx.closePath();
  ctx.clip();
  const g = ctx.createLinearGradient(0, top, 0, bottom);
  ctx.fillStyle = color;
  ctx.globalAlpha = alpha;
  ctx.fillRect(pts[0].x, top, pts[pts.length - 1].x - pts[0].x, bottom - top);
  // fade out toward the bottom
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'destination-out';
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(0,0,0,1)');
  ctx.fillStyle = g;
  ctx.fillRect(pts[0].x, top, pts[pts.length - 1].x - pts[0].x, bottom - top);
  ctx.restore();
}

export function strokeCurve(ctx: CanvasRenderingContext2D, pts: Pt[], color: string, width = 2) {
  if (pts.length < 2) return;
  ctx.save();
  ctx.beginPath();
  tracePath(ctx, pts);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();
  ctx.restore();
}

export const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Nice rounded max for axes: rounds up to 1/1.5/2/2.5/3/4/5/6/8 × 10^n (so 100 stays 100, 210 → 250, 520 → 600). */
const NICE_STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
export function niceMax(v: number): number {
  if (!(v > 0) || !Number.isFinite(v)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  // tiny epsilon so float noise (e.g. 3.0000000004) doesn't jump a whole step
  const step = NICE_STEPS.find((s) => n <= s + 1e-9) ?? 10;
  return step * p;
}
