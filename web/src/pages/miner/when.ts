// Relative-day timestamps for the Optimize page and the Choose Coins sheet:
// "Today, 2:10 AM" · "Yesterday, 9:14 PM" · "Tuesday, 8:02 AM" · "Nov 12, 9:14 PM" · "Nov 12, 2025".

import { timeOfDay } from '$lib/core/format';

const DAY = 86400e3;
const startOfDay = (ms: number) => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** The day part: Today / Yesterday / weekday (within a week) / "Nov 12" (+ year when it differs). */
export function relDayName(ms: number, now = Date.now()): string {
  const days = Math.round((startOfDay(now) - startOfDay(ms)) / DAY);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days > 1 && days < 7) return new Date(ms).toLocaleDateString([], { weekday: 'long' });
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear();
  return new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

/** "Yesterday, 9:14 PM" — the time is dropped for dates in another year. */
export function relDay(ms: number, now = Date.now()): string {
  const day = relDayName(ms, now);
  return new Date(ms).getFullYear() === new Date(now).getFullYear() ? `${day}, ${timeOfDay(ms)}` : day;
}

/** whole days since `ms` */
export const daysSince = (ms: number, now = Date.now()) => Math.floor((now - ms) / DAY);
