// Calendar page data helpers: event writes (backend gap, see mock/calendar.ts), NL drafts, free slots,
// linked docs, meeting-mode automations and "Join on PC".
import type { CalendarEvent, Automation } from '$lib/types/extras';
import type { FileEntry, FileSearchResult } from '$lib/types/system';
import { api } from '$lib/core/api';
import { runAction } from '$lib/core/actions';
import { addDays, dayStart, meetingOf } from '../cal';

export interface EventInput {
  title: string;
  start_ms: number;
  end_ms: number;
  all_day: boolean;
  location?: string;
  url?: string;
  calendar: string;
}

export interface EventDraft extends EventInput {
  color?: string;
}

export interface DraftResult {
  draft: EventDraft;
  explanation: string;
  warnings: string[];
  conflicts: { id: string; title: string; start_ms: number; end_ms: number }[];
  model?: string;
  latency_ms?: number;
}

/** Calendars that accept writes (ICS subscriptions such as holidays are read-only). */
export const editable = (e: CalendarEvent) => (e as CalendarEvent & { editable?: boolean }).editable !== false;

export const draftEvent = (text: string, signal?: AbortSignal) =>
  api.post<DraftResult>('/calendar/draft', { text, now_ms: Date.now(), tz: Intl.DateTimeFormat().resolvedOptions().timeZone }, { signal });
export const createEvent = (e: EventInput) => api.post<CalendarEvent>('/calendar/events', e);
export const updateEvent = (id: string, p: Partial<EventInput>) => api.patch<CalendarEvent>(`/calendar/events/${encodeURIComponent(id)}`, p);
export const deleteEvent = (id: string) => api.del<{ ok: boolean }>(`/calendar/events/${encodeURIComponent(id)}`);
export const inputOf = (e: CalendarEvent): EventInput => ({
  title: e.title,
  start_ms: e.start_ms,
  end_ms: e.end_ms,
  all_day: e.all_day,
  location: e.location,
  url: e.url,
  calendar: e.calendar,
});

/** What the new/edit sheet opens with. */
export type Seed = { kind: 'nl'; text?: string } | { kind: 'hold'; slot: Slot } | { kind: 'edit'; event: CalendarEvent };

// ---------------------------------------------------------------- free slots
export interface Slot {
  day: number;
  start: number;
  end: number;
  /** "Thu 1:00 – 3:00 PM" */
  label: string;
}

const t = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
export function slotLabel(s: { start: number; end: number }, now: number) {
  const day = dayStart(s.start);
  const today = dayStart(now);
  const d = day === today ? 'Today' : day === addDays(today, 1) ? 'Tomorrow' : new Date(s.start).toLocaleDateString([], { weekday: 'short' });
  return `${d} ${t(s.start)} – ${t(s.end)}`;
}

/**
 * Open blocks of at least `minMin` minutes inside working hours on the next `days` workdays, from the
 * real events (all-day events don't block time). Longest first within the week order.
 */
export function freeSlots(events: CalendarEvent[], now: number, opts: { days?: number; from?: number; to?: number; minMin?: number } = {}): Slot[] {
  const { days = 5, from = 9, to = 18, minMin = 60 } = opts;
  const out: Slot[] = [];
  let day = dayStart(now);
  let seen = 0;
  for (let guard = 0; seen < days && guard < 14; guard++, day = addDays(day, 1)) {
    const wd = new Date(day).getDay();
    if (wd === 0 || wd === 6) continue;
    seen++;
    const lo = Math.max(day + from * 3600e3, roundUp(now));
    const hi = day + to * 3600e3;
    if (hi - lo < minMin * 60e3) continue;
    const busy = events
      .filter((e) => !e.all_day && e.end_ms > lo && e.start_ms < hi)
      .map((e) => [Math.max(lo, e.start_ms), Math.min(hi, e.end_ms)] as const)
      .sort((a, b) => a[0] - b[0]);
    let cur = lo;
    for (const [s, e] of busy) {
      if (s - cur >= minMin * 60e3) out.push({ day, start: cur, end: s, label: '' });
      cur = Math.max(cur, e);
    }
    if (hi - cur >= minMin * 60e3) out.push({ day, start: cur, end: hi, label: '' });
  }
  return out.map((s) => ({ ...s, label: slotLabel(s, now) }));
}
/** next quarter hour */
const roundUp = (ms: number) => Math.ceil(ms / 900e3) * 900e3;

export function dur(ms: number) {
  const m = Math.round(ms / 60e3);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} hr ${m % 60} min` : `${h} hr`;
}

// ---------------------------------------------------------------- linked docs ("Prep my day")
const STOP = new Set('a an the and or of for with to in on at my our your from by is are be call meeting sync weekly daily review chat catch up 1:1 1-1 lunch dinner coffee focus quick'.split(' '));
/** The most distinctive word(s) of a title for a file-name search: "Design review — Files & Updates" → "Files". */
export function keywordOf(title: string): string | null {
  const words = title
    .replace(/[—–:&+|,()]/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/[’']s$/i, '').replace(/[^\p{L}\p{N}-]/gu, ''))
    .filter((w) => w.length >= 3 && !STOP.has(w.toLowerCase()));
  if (!words.length) return null;
  // proper nouns / capitalised words first, then the longest
  const caps = words.filter((w) => /^\p{Lu}/u.test(w));
  return (caps.length ? caps : words).sort((a, b) => b.length - a.length)[0];
}

let home: Promise<string> | null = null;
export function homeDir(): Promise<string> {
  home ??= api
    .get<{ home?: string }>('/files/roots')
    .then((r) => r.home ?? 'C:\\Users')
    .catch(() => {
      home = null;
      return 'C:\\Users';
    });
  return home;
}

export async function linkedDocs(e: CalendarEvent, signal?: AbortSignal): Promise<FileEntry[]> {
  const words = [keywordOf(e.title), ...e.title.split(/[—–:]/).slice(1).map((p) => keywordOf(p))].filter((w): w is string => !!w);
  const terms = [...new Set(words)].slice(0, 2);
  if (!terms.length) return [];
  const path = await homeDir();
  const seen = new Map<string, FileEntry>();
  for (const q of terms) {
    const r = await api.get<FileSearchResult>('/files/search', { query: { path, q, limit: 6, depth: 6 }, signal, retries: 0 });
    for (const f of r.results) if (f.kind === 'file' && !seen.has(f.path)) seen.set(f.path, f);
  }
  return [...seen.values()].sort((a, b) => (b.modified_ms ?? 0) - (a.modified_ms ?? 0)).slice(0, 4);
}

export const openFileOnPc = (path: string) => api.post('/files/open', { path });

/** One-shot automation: open these files on the PC `leadMin` before the event (5-field cron pinned to the date). */
export function scheduleOpen(e: CalendarEvent, paths: string[], leadMin = 5) {
  const at = new Date(e.start_ms - leadMin * 60e3);
  return api.post<Automation>('/automations', {
    name: `Prep: ${e.title}`,
    description: `Opens ${paths.length} file${paths.length === 1 ? '' : 's'} ${leadMin} min before “${e.title}” · created from Calendar`,
    enabled: true,
    trigger: { type: 'schedule', cron: `${at.getMinutes()} ${at.getHours()} ${at.getDate()} ${at.getMonth() + 1} *` },
    conditions: [],
    actions: paths.map((path) => ({ action: 'files.open', args: { path } })),
    cooldown_s: 60,
    template: `calendar.prep:${e.id}`,
  });
}

// ---------------------------------------------------------------- Join on PC (wake + open)
export const isVideo = (e: CalendarEvent) => {
  const m = meetingOf(e);
  return !!m && !m.call;
};

/** Wake the display and keep the PC awake through the call, then open the meeting link on the PC. */
export async function joinOnPc(e: CalendarEvent, onstep?: (i: number) => void) {
  const m = meetingOf(e);
  if (!m || m.call) throw new Error('No meeting link');
  const minutes = Math.min(240, Math.max(30, Math.ceil((e.end_ms - Date.now()) / 60e3) + 10));
  onstep?.(0);
  await runAction('power.keep_awake', { enabled: true, minutes, display: true }, { silent: true });
  onstep?.(1);
  await api.post('/open-url', { url: m.url });
  onstep?.(2);
}

// ---------------------------------------------------------------- meeting mode (automations)
export const MEETING_START = 'calendar.meeting.start';
export const MEETING_END = 'calendar.meeting.end';
export interface MeetingSteps {
  wake: boolean;
  miner: boolean;
  focus: boolean;
}
export const meetingActions = (s: MeetingSteps, edge: 'start' | 'end') => {
  const on = edge === 'start';
  return [
    ...(s.wake ? [{ action: 'power.keep_awake', args: on ? { enabled: true, minutes: 180, display: true } : { enabled: false } }] : []),
    ...(s.miner ? [{ action: on ? 'miner.pause' : 'miner.resume', args: {}, continue_on_error: true }] : []),
    ...(s.focus ? [{ action: 'desktop.focus', args: { enabled: on }, continue_on_error: true }] : []),
  ];
};
export function stepsOf(a: Automation | undefined): MeetingSteps | null {
  if (!a) return null;
  const has = (id: string) => a.actions.some((x) => x.action === id);
  return { wake: has('power.keep_awake'), miner: has('miner.pause'), focus: has('desktop.focus') };
}
/** `calendar` trigger (backend gap): fires `offset_min` around the start/end of matching events. */
export function meetingAutomation(edge: 'start' | 'end', s: MeetingSteps, leadMin: number) {
  return {
    name: edge === 'start' ? 'Get the PC ready for calls' : 'Restore the PC after calls',
    description:
      edge === 'start'
        ? `${leadMin} min before a video call · created from Calendar`
        : 'When a video call ends · created from Calendar',
    enabled: true,
    trigger: { type: 'calendar', edge, offset_min: edge === 'start' ? -leadMin : 0, video_only: true },
    conditions: [],
    actions: meetingActions(s, edge),
    cooldown_s: 60,
    // miner.resume is a dangerous action on the real agent
    allow_dangerous: edge === 'end' && s.miner,
    template: edge === 'start' ? MEETING_START : MEETING_END,
  };
}
