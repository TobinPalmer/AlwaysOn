// Presentation + math helpers for the Bluetooth page.

import type { IconName } from '$lib/ui/icons';
import type { Device, DeviceCategory, Found, HistoryPoint } from './types';

/** Category from the agent when it sends one, else a best guess from the name. */
export function categoryOf(d: { name: string; category?: DeviceCategory }): DeviceCategory {
  if (d.category) return d.category;
  const n = d.name.toLowerCase();
  if (/airpods/.test(n)) return 'airpods';
  if (/(xbox|controller|dualsense|dualshock|gamepad|joy-?con|8bitdo|pro controller)/.test(n)) return 'gamepad';
  if (/(wh-|wf-|bose|headphone|headset|buds|beats|jabra|qc\s?\d|sony|sennheiser|momentum)/.test(n)) return 'headphones';
  if (/(mouse|mx master|mx anywhere|trackpad|trackball|mx ergo)/.test(n)) return 'mouse';
  if (/(keyboard|keychron|mx keys|k\d+ pro|nuphy)/.test(n)) return 'keyboard';
  if (/(speaker|soundlink|jbl|sonos|echo|flip|charge \d|boom)/.test(n)) return 'speaker';
  if (/(watch)/.test(n)) return 'watch';
  if (/(iphone|pixel|galaxy s|phone|oneplus)/.test(n)) return 'phone';
  if (/(macbook|laptop|desktop|-pc\b|thinkpad)/.test(n)) return 'computer';
  return 'other';
}

const ICONS: Record<DeviceCategory, IconName> = {
  airpods: 'airpods',
  headphones: 'headphones',
  speaker: 'speaker',
  keyboard: 'keyboard',
  mouse: 'mouse',
  gamepad: 'gamepad',
  phone: 'phone',
  computer: 'laptop',
  watch: 'clock', // wanted: 'watch'
  other: 'bluetooth',
};

const KINDS: Record<DeviceCategory, string> = {
  airpods: 'Earbuds',
  headphones: 'Headphones',
  speaker: 'Speaker',
  keyboard: 'Keyboard',
  mouse: 'Mouse',
  gamepad: 'Game controller',
  phone: 'Phone',
  computer: 'Computer',
  watch: 'Watch',
  other: 'Accessory',
};

export const iconFor = (d: Device | Found): IconName => ICONS[categoryOf(d)];
export const kindLabel = (d: Device | Found): string => KINDS[categoryOf(d)];
export const isPods = (d: { name: string; category?: DeviceCategory }) => categoryOf(d) === 'airpods';

/** RSSI → 0..3 bars */
export const bars = (rssi: number) => (rssi >= -55 ? 3 : rssi >= -68 ? 2 : rssi >= -80 ? 1 : 0);
export const signalLabel = (rssi: number) => ['Weak', 'Fair', 'Good', 'Excellent'][bars(rssi)];

export type Side = 'left' | 'right' | 'case' | 'percent';

/**
 * Drain rate (%/h, positive while discharging) from the latest unbroken discharge run of a series:
 * least-squares slope over the trailing points that keep falling (allowing ±1% jitter).
 * Null when there isn't at least ~30 min of steady drain.
 */
export function drainRate(points: HistoryPoint[], side: Side, minRate = 0.5): number | null {
  const pts = points.filter((p) => p[side] != null) as (HistoryPoint & Record<Side, number>)[];
  if (pts.length < 3) return null;
  let i = pts.length - 1;
  while (i > 0 && pts[i - 1][side] >= pts[i][side] - 1 && pts[i - 1][side] < 100) i--;
  // include the last 100% point as the run's start
  if (i > 0 && pts[i - 1][side] >= pts[i][side]) i--;
  const run = pts.slice(i);
  if (run.length < 3 || run[run.length - 1].ts - run[0].ts < 30 * 60_000) return null;
  const n = run.length;
  const xs = run.map((p) => (p.ts - run[0].ts) / 3_600_000);
  const ys = run.map((p) => p[side]);
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let k = 0; k < n; k++) {
    num += (xs[k] - mx) * (ys[k] - my);
    den += (xs[k] - mx) ** 2;
  }
  const slope = den ? num / den : 0;
  return slope < -minRate ? -slope : null;
}

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'long' });
/** "Last connected 4 hours ago" / "… yesterday" / "… 2 days ago" / "… on Nov 3" (null when unknown) */
export function lastConnected(ms: number | null | undefined, now = Date.now()): string | null {
  if (!ms) return null;
  const s = (now - ms) / 1000;
  if (s < 90) return 'Last connected just now';
  if (s < 3600) return `Last connected ${rtf.format(-Math.round(s / 60), 'minute')}`;
  if (s < 20 * 3600) return `Last connected ${rtf.format(-Math.round(s / 3600), 'hour')}`;
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days < 30) return `Last connected ${rtf.format(-Math.max(1, days), 'day')}`;
  return `Last connected on ${new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
}

/** "2h 40m" / "45 min" rounded to the nearest 5 min */
export function remaining(hours: number): string {
  if (hours >= 48) return `${Math.round(hours / 24)} days`;
  if (hours >= 10) return `${Math.round(hours)} hours`;
  const m = Math.max(5, Math.round((hours * 60) / 5) * 5);
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (!h) return `${r} min`;
  return r ? `${h}h ${r}m` : `${h}h`;
}
