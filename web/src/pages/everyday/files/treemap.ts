// Squarified treemap (Bruls, Huizing & van Wijk) — lays out weighted items in a w×h rectangle
// with tiles as close to square as possible. Coordinates are in the same units as w/h.

export interface Tile<T> {
  item: T;
  x: number;
  y: number;
  w: number;
  h: number;
}

export function treemap<T>(items: T[], weight: (t: T) => number, w: number, h: number): Tile<T>[] {
  const list = items.map((item) => ({ item, v: Math.max(0, weight(item)) })).filter((d) => d.v > 0).sort((a, b) => b.v - a.v);
  const sum = list.reduce((n, d) => n + d.v, 0);
  if (!sum || w <= 0 || h <= 0) return [];
  const scale = (w * h) / sum;
  const areas = list.map((d) => ({ item: d.item, a: d.v * scale }));
  const out: Tile<T>[] = [];
  let x = 0;
  let y = 0;
  let rw = w;
  let rh = h;
  let row: typeof areas = [];

  const worst = (r: typeof areas, side: number) => {
    const s = r.reduce((n, d) => n + d.a, 0);
    let max = 0;
    let min = Infinity;
    for (const d of r) {
      max = Math.max(max, d.a);
      min = Math.min(min, d.a);
    }
    const s2 = s * s;
    const side2 = side * side;
    return Math.max((side2 * max) / s2, s2 / (side2 * min));
  };
  const layout = (r: typeof areas) => {
    const s = r.reduce((n, d) => n + d.a, 0);
    if (rw >= rh) {
      // column on the left
      const cw = s / rh;
      let cy = y;
      for (const d of r) {
        const th = d.a / cw;
        out.push({ item: d.item, x, y: cy, w: cw, h: th });
        cy += th;
      }
      x += cw;
      rw -= cw;
    } else {
      const ch = s / rw;
      let cx = x;
      for (const d of r) {
        const tw = d.a / ch;
        out.push({ item: d.item, x: cx, y, w: tw, h: ch });
        cx += tw;
      }
      y += ch;
      rh -= ch;
    }
  };

  for (const d of areas) {
    const side = Math.min(rw, rh);
    if (!row.length || worst([...row, d], side) <= worst(row, side)) row.push(d);
    else {
      layout(row);
      row = [d];
    }
  }
  if (row.length) layout(row);
  return out;
}
