// Formatting helpers (Intl-based, tabular-friendly).

const nf0 = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const usd = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'short' });

export const num = (n: number | null | undefined, digits = 0) =>
  n == null || !Number.isFinite(n) ? '–' : digits === 0 ? nf0.format(n) : digits === 1 ? nf1.format(n) : nf2.format(n);

export const pct = (n: number | null | undefined, digits = 0) => (n == null ? '–' : `${num(n, digits)}%`);

export const money = (n: number | null | undefined) => (n == null ? '–' : usd.format(n));

export const temp = (c: number | null | undefined) => (c == null ? '–' : `${Math.round(c)}°`);

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
/** bytes → "12.4 GB" */
export function bytes(n: number | null | undefined, digits = 1): string {
  if (n == null || !Number.isFinite(n)) return '–';
  let i = 0;
  let v = Math.abs(n);
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? nf0.format(v) : v.toFixed(digits)} ${UNITS[i]}`;
}

/** bytes and unit separately, for big-number layouts */
export function bytesParts(n: number | null | undefined, digits = 1): [string, string] {
  const s = bytes(n, digits);
  const i = s.lastIndexOf(' ');
  return [s.slice(0, i), s.slice(i + 1)];
}

/** bits per second → "48.2 Mb/s" (input is bytes/s) */
export function rate(bytesPerSec: number | null | undefined): string {
  if (bytesPerSec == null) return '–';
  const bits = bytesPerSec * 8;
  const u = ['b/s', 'Kb/s', 'Mb/s', 'Gb/s'];
  let i = 0;
  let v = bits;
  while (v >= 1000 && i < u.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v >= 100 || i === 0 ? nf0.format(v) : v.toFixed(1)} ${u[i]}`;
}

/** seconds → "2h 14m" / "3d 4h" / "45s" */
export function duration(s: number | null | undefined, parts = 2): string {
  if (s == null || !Number.isFinite(s)) return '–';
  s = Math.max(0, Math.round(s));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const out: string[] = [];
  if (d) out.push(`${d}d`);
  if (h) out.push(`${h}h`);
  if (m) out.push(`${m}m`);
  if (!d && !h) out.push(`${sec}s`);
  return out.slice(0, parts).join(' ');
}

/** seconds → "3:07" (media) */
export function clock(s: number | null | undefined): string {
  if (s == null || !Number.isFinite(s)) return '–:––';
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** ms timestamp → "2 min ago" / "yesterday" */
export function ago(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return '–';
  const diff = (ms - now) / 1000;
  const a = Math.abs(diff);
  if (a < 45) return diff < 0 ? 'just now' : 'now';
  if (a < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (a < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  if (a < 86400 * 30) return rtf.format(Math.round(diff / 86400), 'day');
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
export const timeOfDay = (ms: number) => timeFmt.format(ms);
export const dayDate = (ms: number) => dayFmt.format(ms);

/** 0..1 → severity used for colour (always pair colour with a label/icon). */
export function severity(value: number, warn: number, bad: number): 'good' | 'warn' | 'bad' {
  return value >= bad ? 'bad' : value >= warn ? 'warn' : 'good';
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
