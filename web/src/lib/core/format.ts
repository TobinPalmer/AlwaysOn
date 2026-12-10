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

/** local calendar-day index (DST-safe) */
const dayIndex = (ms: number) => {
  const d = new Date(ms);
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
};

/**
 * ms timestamp → "just now" / "12 min ago" / "3 hr ago" / "yesterday" / "3 days ago" / "Mar 4".
 * Hours are only used within the same local day (or for < 6 h across midnight), so a run 20–30 h ago
 * reads "yesterday" — never "24 hr ago" next to "yesterday". Days are counted in calendar days.
 * Future times mirror it ("in 2 hr", "tomorrow", "in 3 days").
 */
export function ago(ms: number | null | undefined, opts: number | { compact?: boolean; now?: number } = Date.now()): string {
  const now = typeof opts === 'number' ? opts : (opts.now ?? Date.now());
  if (typeof opts === 'object' && opts.compact) return agoShort(ms, now);
  if (!ms) return '–';
  const diff = (ms - now) / 1000;
  const a = Math.abs(diff);
  const sign = diff < 0 ? -1 : 1;
  if (a < 45) return diff < 0 ? 'just now' : 'now';
  if (a < 3600) return rtf.format(sign * Math.max(1, Math.min(59, Math.round(a / 60))), 'minute');
  const days = Math.abs(dayIndex(ms) - dayIndex(now));
  if (days === 0 || (days === 1 && a < 6 * 3600)) return rtf.format(sign * Math.max(1, Math.min(23, Math.round(a / 3600))), 'hour');
  if (days < 30) return rtf.format(sign * days, 'day');
  const d = new Date(ms);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString(undefined, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}

/**
 * Compact relative time that pairs with `duration()` ("2h 24m"): "just now" / "18m ago" / "2h ago" /
 * "3d ago" / "5w ago" / "4mo ago" / "2y ago"; future: "in 18m", "in 2h". Plain elapsed units (no
 * calendar-day logic), so it fits narrow rows and chips. Same as `ago(ms, { compact: true })`.
 */
export function agoShort(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return '–';
  const diff = (ms - now) / 1000;
  const a = Math.abs(diff);
  if (a < 45) return diff < 0 ? 'just now' : 'now';
  const v =
    a < 3600 ? `${Math.max(1, Math.min(59, Math.round(a / 60)))}m`
    : a < 86400 ? `${Math.max(1, Math.min(23, Math.round(a / 3600)))}h`
    : a < 14 * 86400 ? `${Math.round(a / 86400)}d`
    : a < 60 * 86400 ? `${Math.round(a / (7 * 86400))}w`
    : a < 365 * 86400 ? `${Math.max(2, Math.round(a / (30.44 * 86400)))}mo`
    : `${Math.max(1, Math.round(a / (365.25 * 86400)))}y`;
  return diff < 0 ? `${v} ago` : `in ${v}`;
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
