// Ambient colour from album artwork: a single, muted hue for a soft wash behind the player.
// Purples are nudged to blue (house style: no purple gradients); chroma is capped so it stays subtle.

export interface Hsl {
  /** hue 0..1 */
  h: number;
  s: number;
  l: number;
}

const cache = new Map<string, Hsl | null>();

function rgbToHsl(r: number, g: number, b: number): Hsl {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h /= 6; // 0..1
  return { h, s, l };
}

export async function ambientOf(src: string): Promise<Hsl | null> {
  if (cache.has(src)) return cache.get(src)!;
  const img = new Image();
  img.decoding = 'async';
  if (/^https?:/.test(src)) img.crossOrigin = 'anonymous';
  img.src = src;
  try {
    await img.decode();
  } catch {
    cache.set(src, null);
    return null;
  }
  const c = document.createElement('canvas');
  c.width = c.height = 24;
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) return null;
  g.drawImage(img, 0, 0, 24, 24);
  let data: Uint8ClampedArray;
  try {
    data = g.getImageData(0, 0, 24, 24).data;
  } catch {
    cache.set(src, null);
    return null;
  }
  // hue histogram weighted by area × saturation: the colour that dominates the cover, not a small
  // bright accent and not the average mud. Near-black / near-white pixels count for little.
  const N = 24;
  const bins = new Array(N).fill(0);
  const sat = new Array(N).fill(0);
  const lig = new Array(N).fill(0);
  const hx = new Array(N).fill(0);
  const hy = new Array(N).fill(0);
  for (let i = 0; i < data.length; i += 4) {
    const p = rgbToHsl(data[i], data[i + 1], data[i + 2]);
    if (p.l < 0.05 || p.l > 0.95 || p.s < 0.12) continue;
    const w = p.s * Math.min(1, p.l * 3.5) * Math.min(1, (1 - p.l) * 4);
    const k = Math.floor(p.h * N) % N;
    bins[k] += w;
    sat[k] += p.s * w;
    lig[k] += p.l * w;
    hx[k] += Math.cos(p.h * 2 * Math.PI) * w;
    hy[k] += Math.sin(p.h * 2 * Math.PI) * w;
  }
  const score = (k: number) => bins[k] + 0.5 * (bins[(k + 1) % N] + bins[(k + N - 1) % N]);
  let best = 0;
  for (let k = 1; k < N; k++) if (score(k) > score(best)) best = k;
  const w = bins[best];
  if (w < 0.05) {
    cache.set(src, null);
    return null;
  }
  let h = ((Math.atan2(hy[best], hx[best]) / (2 * Math.PI) + 1) % 1) * 360;
  if (h >= 250 && h <= 320) h = 218; // purple → calm blue
  const out = { h: h / 360, s: Math.min(0.62, Math.max(0.28, sat[best] / w)), l: Math.min(0.6, Math.max(0.4, lig[best] / w)) };
  cache.set(src, out);
  return out;
}
