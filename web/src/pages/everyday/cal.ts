// Calendar helpers: meeting-link detection, day keys, compact time formatting.
import type { CalendarEvent } from '$lib/types/extras';

export interface Meeting {
  url: string;
  provider: string;
  /** a `tel:` link: "Call" instead of "Join" */
  call: boolean;
}

const URL_RE = /(https?:\/\/[^\s<>"')]+|tel:\+?[\d\-() ]{6,})/i;

export function meetingOf(e: CalendarEvent): Meeting | null {
  const src = [e.url, e.location].filter(Boolean).join(' ');
  const m = src.match(URL_RE);
  if (!m) return null;
  const url = m[1].trim();
  if (url.startsWith('tel:')) return { url: url.replace(/\s/g, ''), provider: 'Phone', call: true };
  let provider = 'Link';
  if (/zoom\.us/i.test(url)) provider = 'Zoom';
  else if (/meet\.google\.com/i.test(url)) provider = 'Google Meet';
  else if (/teams\.(microsoft|live)\.com/i.test(url)) provider = 'Teams';
  else if (/webex\.com/i.test(url)) provider = 'Webex';
  else if (/whereby\.com|around\.co|meet\.jit\.si/i.test(url)) provider = 'Video call';
  else return { url, provider: new URL(url).hostname.replace(/^www\./, ''), call: false };
  return { url, provider, call: false };
}

/** Location text without the meeting URL ("Room 4B · https://…" → "Room 4B"); null if only a URL/provider name. */
export function placeOf(e: CalendarEvent): string | null {
  const loc = (e.location ?? '').replace(URL_RE, '').replace(/[\s·,|-]+$/, '').replace(/^[\s·,|-]+/, '').trim();
  if (!loc || /^(zoom|google meet|microsoft teams|teams|webex)$/i.test(loc)) return null;
  return loc;
}

export const dayStart = (ms: number) => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
export const addDays = (ms: number, n: number) => {
  const d = new Date(ms);
  d.setDate(d.getDate() + n);
  return d.getTime();
};

/** Does the event touch the local day starting at `day`? (all-day end is exclusive) */
export const onDay = (e: CalendarEvent, day: number) => e.start_ms < addDays(day, 1) && e.end_ms > day;

export const t12 = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
export function range(e: CalendarEvent): string {
  if (e.all_day) return 'All day';
  const a = new Date(e.start_ms);
  const b = new Date(e.end_ms);
  const sameMer = a.getHours() < 12 === b.getHours() < 12;
  const left = sameMer ? t12(e.start_ms).replace(/\s?[AP]M/i, '') : t12(e.start_ms);
  return `${left} – ${t12(e.end_ms)}`;
}
export function length(e: CalendarEvent): string {
  const m = Math.round((e.end_ms - e.start_ms) / 60e3);
  if (e.all_day) {
    const d = Math.round(m / 1440);
    return d > 1 ? `${d} days` : 'All day';
  }
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} hr ${m % 60} min` : `${h} hr`;
}

/** Elapsed time, human: "45 sec", "6 min", "1 hr 12 min" */
export function took(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} sec`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} hr ${m % 60} min` : `${m / 60} hr`;
}

/** "in 38 min", "in 2 hr 5 min", "tomorrow at 9:00 AM" */
export function until(ms: number, now: number): string {
  const m = Math.max(0, Math.round((ms - now) / 60e3));
  if (m < 1) return 'now';
  if (m < 60) return `in ${m} min`;
  if (dayStart(ms) === dayStart(now)) {
    const h = Math.floor(m / 60);
    return `in ${h} hr${m % 60 ? ` ${m % 60} min` : ''}`;
  }
  if (dayStart(ms) === addDays(dayStart(now), 1)) return `tomorrow at ${t12(ms)}`;
  return new Date(ms).toLocaleDateString([], { weekday: 'long' }) + ` at ${t12(ms)}`;
}

export function dayTitle(day: number, now: number): string {
  const today = dayStart(now);
  const rel = day === today ? 'Today' : day === addDays(today, 1) ? 'Tomorrow' : day === addDays(today, -1) ? 'Yesterday' : null;
  const date = new Date(day).toLocaleDateString([], { weekday: rel ? 'short' : 'long', month: 'short', day: 'numeric' });
  return rel ? `${rel} · ${date}` : date;
}

/** Lay out overlapping timed events into columns (for the day grid). */
export function columns(evs: CalendarEvent[]): { e: CalendarEvent; col: number; cols: number }[] {
  const sorted = [...evs].sort((a, b) => a.start_ms - b.start_ms || b.end_ms - a.end_ms);
  const out: { e: CalendarEvent; col: number; cols: number }[] = [];
  let cluster: { e: CalendarEvent; col: number; cols: number }[] = [];
  let clusterEnd = -Infinity;
  const flush = () => {
    const n = Math.max(1, ...cluster.map((c) => c.col + 1));
    cluster.forEach((c) => (c.cols = n));
    out.push(...cluster);
    cluster = [];
  };
  for (const e of sorted) {
    if (e.start_ms >= clusterEnd && cluster.length) flush();
    const used = new Set(cluster.filter((c) => c.e.end_ms > e.start_ms).map((c) => c.col));
    let col = 0;
    while (used.has(col)) col++;
    cluster.push({ e, col, cols: 1 });
    clusterEnd = Math.max(clusterEnd, e.end_ms);
  }
  if (cluster.length) flush();
  return out;
}
