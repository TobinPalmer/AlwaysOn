// Calendar page data helpers: event writes (backend gap, see mock/calendar.ts), streamed NL drafts,
// free slots, linked docs, meeting-mode automations and "Join on PC".
import type { CalendarEvent, Automation } from '$lib/types/extras';
import type { FileEntry, FileSearchResult } from '$lib/types/system';
import { api } from '$lib/core/api';
import { sse } from '$lib/core/sse';
import { caps } from '$lib/core/session.svelte.js';
import { runAction } from '$lib/core/actions';
import { addDays, dayStart, meetingOf, t12 } from '../cal';

// ---------------------------------------------------------------- capabilities
// Everything that writes to the calendar or needs a calendar-aware automation trigger is a backend gap:
// the real agent only serves the read-only topic. Writes are hidden unless the agent says it can.
export const CAP = {
  /** POST/PATCH/DELETE /calendar/events, /restore, /rsvp */
  write: 'calendar_write',
  /** automation trigger {type:'calendar', edge, offset_min, video_only, skip_ids} */
  trigger: 'calendar_trigger',
  /** schedule trigger with a `date` (one-shot) */
  once: 'automation_once',
  /** POST /calendar/draft (SSE field-by-field parse + refine) */
  draft: 'calendar_draft',
  /** POST /calendar/sources */
  sources: 'calendar_sources',
  /** PUT /calendar/settings {join_push} — "Standup in 2 min — Join on PC?" push */
  push: 'calendar_push',
  /** POST /relay/wol — wake the PC through an always-on relay */
  wol: 'wol_relay',
} as const;
export const can = (c: (typeof CAP)[keyof typeof CAP]) => caps.has(c);

// ---------------------------------------------------------------- types
export type Rsvp = 'accepted' | 'tentative' | 'declined' | 'needs_action';
export interface Attendee {
  name: string;
  email?: string;
  status?: Rsvp;
  organizer?: boolean;
  self?: boolean;
}
export type Repeat = 'none' | 'daily' | 'weekdays' | 'weekly' | 'monthly';
export const REPEATS: { value: Repeat; label: string }[] = [
  { value: 'none', label: 'Never' },
  { value: 'daily', label: 'Every day' },
  { value: 'weekdays', label: 'Every weekday' },
  { value: 'weekly', label: 'Every week' },
  { value: 'monthly', label: 'Every month' },
];
export const ALERTS: { value: number; label: string }[] = [
  { value: -1, label: 'None' },
  { value: 0, label: 'At time of event' },
  { value: 5, label: '5 minutes before' },
  { value: 10, label: '10 minutes before' },
  { value: 15, label: '15 minutes before' },
  { value: 30, label: '30 minutes before' },
  { value: 60, label: '1 hour before' },
  { value: 1440, label: '1 day before' },
];
export const alertLabel = (m: number | undefined) => ALERTS.find((a) => a.value === (m ?? -1))?.label ?? `${m} minutes before`;
export const repeatLabel = (r: Repeat | null | undefined) => REPEATS.find((x) => x.value === (r ?? 'none'))?.label ?? 'Never';

/** Calendar event with the fields the backend gap adds (all optional; the real agent sends none). */
export type CalEvent = CalendarEvent & {
  editable?: boolean;
  notes?: string;
  /** what the organiser wrote in the invite (ICS DESCRIPTION) */
  description?: string;
  attendees?: Attendee[];
  /** legacy name of `my_response` */
  rsvp?: Rsvp | null;
  /** the owner's reply when they're invited (not the organiser) */
  my_response?: Rsvp | null;
  recurrence?: Repeat | null;
  series_id?: string | null;
  alerts?: number[];
};
export const ext = (e: CalendarEvent) => e as CalEvent;
export const notesOf = (e: CalendarEvent) => (ext(e).notes || ext(e).description || '').trim();
const selfOf = (e: CalendarEvent) => ext(e).attendees?.find((a) => a.self);
/** The owner is on the guest list of someone else's event, so Accept / Maybe / Decline applies. */
export const invited = (e: CalendarEvent) => {
  const me = selfOf(e);
  return !!me && !me.organizer && (ext(e).attendees?.some((a) => a.organizer && !a.self) ?? true);
};
export const myResponse = (e: CalendarEvent): Rsvp | null => ext(e).my_response ?? ext(e).rsvp ?? selfOf(e)?.status ?? null;

export interface EventInput {
  title: string;
  start_ms: number;
  end_ms: number;
  all_day: boolean;
  location?: string;
  url?: string;
  calendar: string;
  notes?: string;
  attendees?: Attendee[];
  recurrence?: Repeat;
  /** minutes before; one alert */
  alert?: number;
}

export interface EventDraft extends EventInput {
  color?: string;
}
export type { DraftSpans } from './parse';

export interface DraftResult {
  draft: EventDraft;
  explanation: string;
  /** the words each field was read from ("Date ← ‘friday’"); optional, older agents omit it */
  spans?: import('./parse').DraftSpans;
  warnings: string[];
  conflicts: { id: string; title: string; start_ms: number; end_ms: number }[];
  model?: string;
  latency_ms?: number;
}

export type Scope = 'this' | 'future';

/** Writable only when the agent supports event writes AND the source says so (ICS feeds are read-only). */
export const editable = (e: CalendarEvent) => can(CAP.write) && ext(e).editable === true;
export const recurring = (e: CalendarEvent) => !!ext(e).series_id || (!!ext(e).recurrence && ext(e).recurrence !== 'none');

const enc = encodeURIComponent;
export const createEvent = (e: EventInput) => api.post<CalEvent>('/calendar/events', e);
export const updateEvent = (id: string, p: Partial<EventInput>, scope: Scope = 'this') =>
  api.patch<CalEvent>(`/calendar/events/${enc(id)}`, p, { query: { scope } });
/** Soft delete: the server keeps the event so `restoreEvent` brings back the same id and every field. */
export const deleteEvent = (id: string, scope: Scope = 'this') => api.del<{ ok: boolean; restorable: boolean }>(`/calendar/events/${enc(id)}`, { query: { scope } });
export const restoreEvent = (id: string) => api.post<CalEvent>(`/calendar/events/${enc(id)}/restore`);
export const rsvp = (id: string, response: Rsvp) => api.post<CalEvent>(`/calendar/events/${enc(id)}/rsvp`, { response });

export const inputOf = (e: CalendarEvent): EventInput => {
  const x = ext(e);
  return {
    title: e.title,
    start_ms: e.start_ms,
    end_ms: e.end_ms,
    all_day: e.all_day,
    location: e.location,
    url: e.url,
    calendar: e.calendar,
    notes: x.notes,
    attendees: x.attendees?.filter((a) => !a.self).map((a) => ({ name: a.name, email: a.email })),
    recurrence: x.recurrence ?? 'none',
    alert: x.alerts?.[0] ?? -1,
  };
};

// ---------------------------------------------------------------- streamed NL draft
export type DraftField = 'title' | 'start_ms' | 'end_ms' | 'all_day' | 'location' | 'calendar' | 'recurrence' | 'alert' | 'attendees' | 'notes';
/**
 * POST /calendar/draft (SSE): `field {key, value}` events as the parse fills in, then `done` with the
 * full DraftResult. Pass `draft` + `instruction` to refine an existing draft ("make it 30 min").
 * A non-streaming agent may answer with the DraftResult as JSON; that is handled too.
 */
export async function streamDraft(
  body: { text: string; draft?: EventDraft; instruction?: string },
  onfield: (key: DraftField, value: unknown) => void,
  signal?: AbortSignal,
): Promise<DraftResult> {
  const payload = { ...body, now_ms: Date.now(), tz: Intl.DateTimeFormat().resolvedOptions().timeZone };
  let result: DraftResult | null = null;
  for await (const ev of sse('/calendar/draft', payload, { signal })) {
    const j = ev.json as Record<string, unknown> | undefined;
    if (ev.event === 'field' && j) onfield(j.key as DraftField, j.value);
    else if (ev.event === 'error') throw new Error(String(j?.error ?? (ev.data || 'Couldn’t draft that event.')));
    else if ((ev.event === 'done' || ev.event === 'message') && j && 'draft' in j) result = j as unknown as DraftResult;
  }
  if (!result) throw new Error('The draft didn’t finish. Try again.');
  return result;
}

/** What the new/edit sheet opens with. */
export type Seed =
  | { kind: 'nl'; text?: string }
  | { kind: 'hold'; slot: Slot }
  | { kind: 'at'; start: number; end: number }
  | { kind: 'edit'; event: CalendarEvent };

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
 * real events (all-day events don't block time). In week order.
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
  const capsW = words.filter((w) => /^\p{Lu}/u.test(w));
  return (capsW.length ? capsW : words).sort((a, b) => b.length - a.length)[0];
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

const pad = (n: number) => String(n).padStart(2, '0');
/**
 * One-shot automation: open these files on the PC `leadMin` before the event. Uses a schedule trigger
 * pinned to a date (`{type:'schedule', time, date}`) — a backend gap (cap `automation_once`): a 5-field
 * cron has no year and would fire every year.
 */
export function scheduleOpen(e: CalendarEvent, paths: string[], leadMin = 5) {
  const at = new Date(e.start_ms - leadMin * 60e3);
  return api.post<Automation>('/automations', {
    name: `Prep: ${e.title}`,
    description: `Opens ${paths.length} file${paths.length === 1 ? '' : 's'} ${leadMin} min before “${e.title}” · created from Calendar`,
    enabled: true,
    trigger: { type: 'schedule', time: `${pad(at.getHours())}:${pad(at.getMinutes())}`, date: `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`, once: true },
    conditions: [],
    actions: paths.map((path) => ({ action: 'files.open', args: { path }, continue_on_error: true })),
    cooldown_s: 60,
    template: `calendar.prep:${e.id}`,
  });
}

// ---------------------------------------------------------------- Join on PC
export const isVideo = (e: CalendarEvent) => {
  const m = meetingOf(e);
  return !!m && !m.call;
};

export interface JoinPrep {
  /** output device id to switch to (headset / AirPods) */
  audio?: { id: string; name: string } | null;
  miner?: boolean;
  media?: boolean;
  obs?: boolean;
}
export interface JoinStep {
  id: 'wake' | 'audio' | 'miner' | 'media' | 'obs' | 'open';
  label: string;
  /** a failure here doesn't stop the join */
  optional: boolean;
  run: () => Promise<unknown>;
}
/** The ordered steps for "Join on PC": wake + keep awake, the chosen pre-call steps, then open the link. */
export function joinSteps(e: CalendarEvent, p: JoinPrep): JoinStep[] {
  const m = meetingOf(e);
  if (!m || m.call) throw new Error('No meeting link');
  const minutes = Math.min(240, Math.max(30, Math.ceil((e.end_ms - Date.now()) / 60e3) + 10));
  const silent = { silent: true };
  return [
    { id: 'wake', label: 'Wake the screen and keep the PC awake', optional: false, run: () => runAction('power.keep_awake', { enabled: true, minutes, display: true }, silent) },
    ...(p.audio ? [{ id: 'audio' as const, label: `Switch sound to ${p.audio.name}`, optional: true, run: () => api.post('/audio/device', { id: p.audio!.id }) }] : []),
    ...(p.miner ? [{ id: 'miner' as const, label: 'Pause mining', optional: true, run: () => runAction('miner.pause', {}, silent) }] : []),
    ...(p.media ? [{ id: 'media' as const, label: 'Pause music and video', optional: true, run: () => api.post('/media/pause') }] : []),
    ...(p.obs ? [{ id: 'obs' as const, label: 'Start OBS', optional: true, run: () => runAction('apps.launch', { name: 'OBS Studio' }, silent) }] : []),
    { id: 'open', label: `Open ${m.provider} on your PC`, optional: false, run: () => api.post('/open-url', { url: m.url }) },
  ];
}
export const HEADSET = /airpods|headset|headphone|buds|jabra|bose|sony wh|wf-|plantronics|poly /i;

// ---------------------------------------------------------------- meeting mode (automations)
export const MEETING_START = 'calendar.meeting.start';
export const MEETING_END = 'calendar.meeting.end';
export interface MeetingSteps {
  wake: boolean;
  miner: boolean;
  focus: boolean;
  /** switch output to this device id at start (and back to `audioBack` at the end) */
  audio: string | null;
  audioBack: string | null;
  media: boolean;
  quiet: boolean;
  obs: boolean;
}
export const MEETING_OFF: MeetingSteps = { wake: false, miner: false, focus: false, audio: null, audioBack: null, media: false, quiet: false, obs: false };
export const anyStep = (s: MeetingSteps) => s.wake || s.miner || s.focus || !!s.audio || s.media || s.quiet || s.obs;
export const sameSteps = (a: MeetingSteps, b: MeetingSteps) => (Object.keys(a) as (keyof MeetingSteps)[]).every((k) => a[k] === b[k]);

export const meetingActions = (s: MeetingSteps, edge: 'start' | 'end') => {
  const on = edge === 'start';
  const soft = { continue_on_error: true };
  return [
    ...(s.wake ? [{ action: 'power.keep_awake', args: on ? { enabled: true, minutes: 180, display: true } : { enabled: false } }] : []),
    ...(s.miner ? [{ action: on ? 'miner.pause' : 'miner.resume', args: {}, ...soft }] : []),
    ...(s.focus ? [{ action: 'desktop.focus', args: { enabled: on }, ...soft }] : []),
    ...(s.audio && (on || s.audioBack) ? [{ action: 'audio.set_device', args: { id: on ? s.audio : s.audioBack }, ...soft }] : []),
    ...(s.media && on ? [{ action: 'media.pause', args: {}, ...soft }] : []),
    ...(s.quiet ? [{ action: 'perf.set_mode', args: { mode: on ? 'silent' : 'balanced' }, ...soft }] : []),
    ...(s.obs && on ? [{ action: 'apps.launch', args: { name: 'OBS Studio' }, ...soft }] : []),
  ];
};
export function stepsOf(a: Automation | undefined, end?: Automation): MeetingSteps | null {
  if (!a) return null;
  const find = (id: string) => a.actions.find((x) => x.action === id);
  const back = end?.actions.find((x) => x.action === 'audio.set_device');
  return {
    wake: !!find('power.keep_awake'),
    miner: !!find('miner.pause'),
    focus: !!find('desktop.focus'),
    audio: (find('audio.set_device')?.args?.id as string | undefined) ?? null,
    audioBack: (back?.args?.id as string | undefined) ?? null,
    media: !!find('media.pause'),
    quiet: !!find('perf.set_mode'),
    obs: !!find('apps.launch'),
  };
}
export const skipsOf = (a: Automation | undefined): string[] => ((a?.trigger as { skip_ids?: string[] } | undefined)?.skip_ids ?? []).slice();

/** `calendar` trigger (backend gap, cap `calendar_trigger`): fires `offset_min` around the start/end of matching events. */
export function meetingAutomation(edge: 'start' | 'end', s: MeetingSteps, leadMin: number, skip: string[]) {
  return {
    name: edge === 'start' ? 'Get the PC ready for calls' : 'Restore the PC after calls',
    description: edge === 'start' ? `${leadMin} min before a video call · created from Calendar` : 'When a video call ends · created from Calendar',
    enabled: true,
    trigger: { type: 'calendar', edge, offset_min: edge === 'start' ? -leadMin : 0, video_only: true, skip_ids: skip },
    conditions: [],
    actions: meetingActions(s, edge),
    cooldown_s: 60,
    // miner.resume is a dangerous action on the real agent
    allow_dangerous: edge === 'end' && s.miner,
    template: edge === 'start' ? MEETING_START : MEETING_END,
  };
}

const bodyOf = (a: Automation) => ({
  name: a.name,
  description: a.description,
  enabled: a.enabled,
  trigger: a.trigger,
  conditions: a.conditions,
  actions: a.actions,
  cooldown_s: a.cooldown_s,
  allow_dangerous: (a as Automation & { allow_dangerous?: boolean }).allow_dangerous,
  template: a.template,
});

/**
 * Write both meeting-mode automations as one unit: sequentially, and if the second write fails the
 * first is rolled back (previous body PUT back, or the freshly created automation deleted), so a
 * partial failure can't leave mining paused with nothing to resume it. Returns the automations as saved.
 */
export async function writeMeetingMode(next: MeetingSteps, skip: string[], cur: { start?: Automation; end?: Automation }, leadMin: number): Promise<Automation[]> {
  const undo: (() => Promise<unknown>)[] = [];
  const saved: Automation[] = [];
  try {
    for (const edge of ['start', 'end'] as const) {
      const a = edge === 'start' ? cur.start : cur.end;
      if (!anyStep(next)) {
        if (a?.enabled) {
          saved.push(await api.put<Automation>(`/automations/${enc(a.id)}`, { ...bodyOf(a), enabled: false }));
          undo.push(() => api.put(`/automations/${enc(a.id)}`, bodyOf(a)));
        }
      } else if (a) {
        saved.push(await api.put<Automation>(`/automations/${enc(a.id)}`, meetingAutomation(edge, next, leadMin, skip)));
        undo.push(() => api.put(`/automations/${enc(a.id)}`, bodyOf(a)));
      } else {
        const made = await api.post<Automation>('/automations', meetingAutomation(edge, next, leadMin, skip));
        saved.push(made);
        undo.push(() => api.del(`/automations/${enc(made.id)}`));
      }
    }
    return saved;
  } catch (e) {
    for (const u of undo.reverse()) await u().catch(() => {});
    throw e;
  }
}

/** "PC wakes 8:58 for Standup" */
export const wakeLine = (e: CalendarEvent, leadMin: number) => `PC gets ready at ${t12(e.start_ms - leadMin * 60e3)}`;
