// Mock data for the Calendar page (merged by lib/mock/ext/everyday.ts).
//
// Real agent: topic `calendar`, GET /calendar?from=&to=, POST /calendar/refresh (docs/API.md).
// Backend gaps implemented here (see the page report):
//   POST   /calendar/draft        {text, now_ms?, tz?} → {draft{…, attendees[]}, explanation, spans{date,time,duration,typical,location,attendees,calendar}, warnings[], conflicts[], model, latency_ms}
//   POST   /calendar/events       EventInput → CalendarEvent
//   PATCH  /calendar/events/{id}  Partial<EventInput> → CalendarEvent
//   DELETE /calendar/events/{id}  → {ok}
//   POST   /calendar/events/{id}/rsvp  {response: accepted|tentative|declined|needs_action} → CalendarEvent
//   events[].{attendees[{name,email,status,organizer,self}], description, notes, alerts[], recurrence, my_response}
//   sources[].{id,color,provider,host,calendars,updated_ms}, events[].editable
//   POST   /calendar/sources              {name,url,color,provider} → {source}   (validates + test-fetches the feed)
//   PATCH  /calendar/sources/{id}         {color?, name?}           → {source}
//   DELETE /calendar/sources/{id}                                    → {ok}
//   POST   /calendar/sources/{id}/refresh                            → {source}
//   GET /files/search             fallback only (the Files mock module is merged first and wins if it has one)
import { publish, sleep, fail, type Body, type MockRoute, type MockExt, type MockAction } from '$lib/mock/ext';
import { now, MIN, HOUR, DAY, hash } from './util';
import { parseEvent } from '../calendar/parse';
import type { CalendarEvent, CalendarTopic } from '$lib/types/extras';
import type { FileEntry } from '$lib/types/system';

// ======================================================================================== calendar

type Cal = 'Work' | 'Personal' | 'Family' | 'US Holidays';
/** calendar → colour (mutable: PATCH /calendar/sources recolours, POST adds) */
const CAL: Record<string, string> = { Work: '#0a84ff', Personal: '#ff9f0a', Family: '#30d158', 'US Holidays': '#ff375f' };
/** calendars that accept event writes (CalDAV / Google); subscribed ICS feeds are read-only */
const WRITABLE = new Set(['Work', 'Personal', 'Family']);

// ---------------------------------------------------------------- sources (the [calendar] ics list)
interface MockSource {
  id: string;
  name: string;
  provider: 'google' | 'outlook' | 'icloud' | 'ics';
  host: string;
  ok: boolean;
  error?: string;
  updated_ms: number;
  /** added from the phone: generates a few events so the new calendar isn't empty */
  extra?: { pool: string[]; wd: number[]; h: number };
}
const SOURCES: MockSource[] = [
  { id: 'work', name: 'Work', provider: 'google', host: 'calendar.google.com', ok: true, updated_ms: 0 },
  { id: 'personal', name: 'Personal', provider: 'icloud', host: 'p42-caldav.icloud.com', ok: true, updated_ms: 0 },
  { id: 'family', name: 'Family', provider: 'icloud', host: 'p42-caldav.icloud.com', ok: true, updated_ms: 0 },
  { id: 'us-holidays', name: 'US Holidays', provider: 'google', host: 'calendar.google.com', ok: true, updated_ms: 0 },
];
const EXTRA_POOLS = [
  { pool: ['Soccer practice', 'Game day'], wd: [2, 6], h: 17.5 },
  { pool: ['Office hours', 'Seminar'], wd: [1, 3], h: 15 },
  { pool: ['Book club', 'Volunteer shift'], wd: [4, 0], h: 18.5 },
];
type Ev = [dayOff: number, startH: number, durMin: number, title: string, cal: Cal, location?: string, url?: string];

// One-off events around today (the screenshot window), relative to local midnight.
const EVENTS: Ev[] = [
  [0, 9, 15, 'Standup', 'Work', 'Google Meet', 'https://meet.google.com/abc-defg-hij'],
  [0, 10.5, 60, 'Design review — Files & Updates', 'Work', 'https://zoom.us/j/93411200871?pwd=demo'],
  [0, 12.5, 45, 'Lunch with Alex', 'Personal', 'Tartine Manufactory, 595 Alabama St'],
  [0, 14, 30, '1:1 with Priya', 'Work', 'Microsoft Teams', 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_demo'],
  [0, 16, 60, 'Focus: ship pairing flow', 'Work'],
  [0, 18.5, 90, 'Climbing with Sam', 'Personal', 'Mission Cliffs, 2295 Harrison St'],
  [1, 9, 15, 'Standup', 'Work', 'Google Meet', 'https://meet.google.com/abc-defg-hij'],
  [1, 11, 50, 'Dentist', 'Personal', '450 Sutter St, Suite 1504'],
  [1, 15, 60, 'Sprint planning', 'Work', 'Room 4B · https://meet.google.com/xyz-uvwx-rst'],
  [2, 9, 15, 'Standup', 'Work', 'Google Meet', 'https://meet.google.com/abc-defg-hij'],
  [2, 13, 30, 'Call with landlord', 'Personal', 'tel:+14155550142'],
  [2, 19, 120, 'Mom’s birthday dinner', 'Family', 'Nopa, 560 Divisadero St'],
  [3, 10, 45, 'Quarterly review', 'Work', 'https://zoom.us/j/81122334455'],
  [4, 9, 15, 'Standup', 'Work', 'Google Meet', 'https://meet.google.com/abc-defg-hij'],
  [4, 17, 120, 'Team holiday party', 'Work', 'The Interval at Long Now'],
  [5, 10, 180, 'Farmers market + brunch', 'Personal', 'Ferry Building'],
  [-1, 15, 60, 'Interview: frontend candidate', 'Work', 'https://meet.google.com/qrs-tuvw-xyz'],
];
const ALLDAY: [dayOff: number, days: number, title: string, cal: Cal][] = [
  [0, 1, 'Recycling pickup', 'Personal'],
  [3, 1, 'Mom’s birthday', 'Family'],
  [6, 3, 'Tahoe trip', 'Personal'],
];
const FIXED_LO = -1;
const FIXED_HI = 8; // one-offs + Tahoe cover [-1, 9); everything else is generated

// Recurring + sprinkled events for days outside the hand-written window (month view, paging).
const POOL: [startH: number, durMin: number, title: string, cal: Cal, location?: string, url?: string][] = [
  [11, 60, 'Product sync', 'Work', 'https://zoom.us/j/77120034411'],
  [13, 45, 'Coffee with Jordan', 'Personal', 'Sightglass, 270 7th St'],
  [15.5, 30, 'Vendor call', 'Work', 'https://meet.google.com/kpl-mnop-qrs'],
  [18, 60, 'Yoga', 'Personal', 'Yoga Tree Valencia'],
  [10, 90, 'Roadmap workshop', 'Work', 'Room 2A'],
  [19.5, 120, 'Dinner with Chris & Dana', 'Personal', 'Flour + Water, 2401 Harrison St'],
  [16, 45, 'Haircut', 'Personal', 'Barber & Co, 2205 Mission St'],
  [14, 60, 'Interview: backend candidate', 'Work', 'https://meet.google.com/qrs-tuvw-xyz'],
];
const HOLIDAYS: [m: number, d: number, title: string][] = [
  [0, 1, 'New Year’s Day'],
  [1, 14, 'Valentine’s Day'],
  [6, 4, 'Independence Day'],
  [9, 31, 'Halloween'],
  [11, 24, 'Christmas Eve'],
  [11, 25, 'Christmas Day'],
  [11, 31, 'New Year’s Eve'],
];

// ---------------------------------------------------------------- edits (event create / edit / delete)
const added: CalendarEvent[] = [];
const removed = new Set<string>();
const patches = new Map<string, Partial<CalendarEvent>>();
/** the owner's reply to invites, by event id (POST /calendar/events/{id}/rsvp) */
const rsvps = new Map<string, Rsvp>();
let seq = 1;

// ---------------------------------------------------------------- invite details (backend gap)
// events[].{attendees[], description, notes, alerts[], recurrence, my_response}. Keyed by title so the
// generated repeats of a meeting carry the same invite; edits and created events override by id.
type Rsvp = 'accepted' | 'tentative' | 'declined' | 'needs_action';
interface Person {
  name: string;
  email?: string;
  status?: Rsvp;
  organizer?: boolean;
  self?: boolean;
}
interface Meta {
  attendees?: Person[];
  description?: string;
  notes?: string;
  alerts?: number[];
  recurrence?: 'none' | 'daily' | 'weekdays' | 'weekly' | 'monthly';
}
const guest = (name: string, status: Rsvp = 'accepted', organizer = false): Person => ({ name, email: `${name.split(' ')[0].toLowerCase()}@northwind.dev`, status, ...(organizer ? { organizer } : {}) });
const me = (status: Rsvp = 'accepted', organizer = false): Person => ({ name: 'Tobin Ellis', email: 'tobin@northwind.dev', status, self: true, ...(organizer ? { organizer } : {}) });
const EXTRAS: Record<string, Meta> = {
  Standup: { recurrence: 'weekdays', alerts: [5], attendees: [guest('Priya Nair', 'accepted', true), me(), guest('Jordan Lee'), guest('Maya Chen'), guest('Sam Rivera', 'tentative')], description: 'Yesterday, today, blockers. 15 minutes, cameras optional.' },
  'Design review — Files & Updates': {
    alerts: [10],
    attendees: [guest('Maya Chen', 'accepted', true), me('needs_action'), guest('Priya Nair'), guest('Jordan Lee'), guest('Sam Rivera', 'tentative'), guest('Alex Kim', 'declined')],
    description: 'Walk-through of the new Files and Updates screens. Please skim the review notes beforehand and bring your questions about the Windows Update flow.',
  },
  'Lunch with Alex': { alerts: [30], attendees: [me('accepted', true), guest('Alex Kim')], notes: 'Alex is bringing the climbing guidebook. Ask about the Tahoe cabin.' },
  '1:1 with Priya': { recurrence: 'weekly', alerts: [5], attendees: [me('accepted', true), guest('Priya Nair')], notes: 'Running notes: Documents\\Work\\1-1 Priya — running notes.md' },
  'Focus: ship pairing flow': { alerts: [-1] },
  'Climbing with Sam': { alerts: [60], attendees: [me('accepted', true), guest('Sam Rivera', 'tentative')] },
  Dentist: { alerts: [1440], notes: 'Bring the insurance card. Cleaning + x-rays.' },
  'Sprint planning': {
    recurrence: 'weekly',
    alerts: [15],
    attendees: [guest('Priya Nair', 'accepted', true), me('tentative'), guest('Jordan Lee'), guest('Maya Chen'), guest('Sam Rivera'), guest('Alex Kim', 'needs_action')],
    description: 'Sprint 48 planning. Bring estimates for your backlog items; we’ll lock scope by the end of the hour.',
  },
  'Quarterly review': {
    alerts: [10],
    attendees: [guest('Dana Whitfield', 'accepted', true), me('needs_action'), guest('Priya Nair'), guest('Maya Chen'), guest('Jordan Lee', 'tentative'), guest('Chris Ortega'), guest('Alex Kim', 'declined'), guest('Sam Rivera')],
    description: 'Q4 metrics, roadmap check-in and hiring plan. Deck and metrics sheet are in the shared drive.',
  },
  'Team holiday party': { alerts: [60], attendees: [guest('Maya Chen', 'accepted', true), me(), guest('Priya Nair'), guest('Jordan Lee'), guest('Sam Rivera'), guest('Alex Kim', 'tentative'), guest('Dana Whitfield')], description: 'Drinks and dinner at the Interval. Plus-ones welcome — reply so we can book the room.' },
  'Interview: frontend candidate': { alerts: [10], attendees: [guest('Recruiting', 'accepted', true), me(), guest('Jordan Lee')], description: 'Pairing interview, 60 min. Rubric is attached in the hiring folder.' },
  'Product sync': { recurrence: 'weekly', alerts: [10], attendees: [guest('Jordan Lee', 'accepted', true), me('needs_action'), guest('Maya Chen'), guest('Priya Nair')], description: 'Weekly cross-team sync. Agenda in the doc linked from the invite.' },
  'Mom’s birthday dinner': { alerts: [120], attendees: [me('accepted', true), guest('Mom'), guest('Dad'), guest('Ellie Ellis', 'tentative')], notes: 'Pick up the cake from Tartine by 6.' },
  Gym: { recurrence: 'weekly', alerts: [-1] },
  'Family dinner': { recurrence: 'weekly', alerts: [60] },
};
/** created / edited events: their own invite details (wins over EXTRAS) */
const metas = new Map<string, Meta>();

function withMeta(e: CalendarEvent): CalendarEvent {
  const m: Meta = { ...(e.id.startsWith('u') ? {} : EXTRAS[e.title]), ...metas.get(e.id) };
  const r = rsvps.get(e.id);
  const attendees = m.attendees?.map((a) => (a.self && r ? { ...a, status: r } : a));
  const self = attendees?.find((a) => a.self);
  const my_response = self && !self.organizer ? (self.status ?? 'needs_action') : null;
  return { ...e, ...m, alerts: (m.alerts ?? (e.all_day ? [] : [10])).filter((x) => x >= 0), attendees, my_response } as CalendarEvent;
}
/** EventInput fields → Meta; keeps the owner + organiser rows when the guest list is edited */
function metaOf(b: Body, cur?: CalendarEvent): Meta {
  const out: Meta = {};
  if ('notes' in b) out.notes = String(b.notes ?? '') || undefined;
  if ('alert' in b) out.alerts = [Number(b.alert ?? -1)];
  if ('recurrence' in b) out.recurrence = (b.recurrence as Meta['recurrence']) ?? 'none';
  if ('attendees' in b) {
    const old = ((cur as { attendees?: Person[] } | undefined)?.attendees ?? []) as Person[];
    const keep = old.filter((a) => a.self || a.organizer);
    const list = ((b.attendees as Person[] | undefined) ?? []).filter((a) => a?.name && !keep.some((k) => k.name === a.name));
    out.attendees = [...(keep.length ? keep : list.length ? [me('accepted', true)] : []), ...list.map((a) => ({ name: a.name, email: a.email, status: old.find((o) => o.name === a.name)?.status ?? ('needs_action' as Rsvp) }))];
  }
  return out;
}

const midnight = (ms = now()) => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
const addDays = (ms: number, n: number) => {
  const d = new Date(ms);
  d.setDate(d.getDate() + n);
  return d.getTime();
};
const ymd = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function make(id: string, s: number, e: number, title: string, cal: string, allDay: boolean, location?: string, url?: string): CalendarEvent {
  const color = CAL[cal] ?? '#8e8e93';
  return {
    id,
    title,
    start: allDay ? ymd(s) : new Date(s).toISOString(),
    end: allDay ? ymd(e) : new Date(e).toISOString(),
    all_day: allDay,
    location,
    url,
    calendar: cal,
    color,
    start_ms: s,
    end_ms: e,
    // backend gap: whether the source calendar accepts writes (CalDAV / Google), ICS feeds are read-only
    ...({ editable: WRITABLE.has(cal) } as object),
  };
}

/** Every event touching [from, to). */
function eventsIn(from: number, to: number): CalendarEvent[] {
  const base = midnight();
  const out: CalendarEvent[] = [];
  for (const [o, n, title, cal] of ALLDAY) out.push(make(`ad-${o}`, addDays(base, o), addDays(base, o + n), title, cal, true));
  EVENTS.forEach(([o, h, dur, title, cal, location, url], i) => {
    const s = addDays(base, o) + h * HOUR;
    out.push(make(`ev${i}`, s, s + dur * MIN, title, cal, false, location, url));
  });
  // generated days
  for (let day = midnight(from); day < to; day = addDays(day, 1)) {
    const off = Math.round((day - base) / DAY);
    const d = new Date(day);
    const key = ymd(day);
    for (const [m, dd, title] of HOLIDAYS) if (d.getMonth() === m && d.getDate() === dd) out.push(make(`hol-${key}`, day, addDays(day, 1), title, 'US Holidays', true));
    if (off >= FIXED_LO && off < FIXED_HI) continue;
    const wd = d.getDay();
    if (wd >= 1 && wd <= 5) out.push(make(`su-${key}`, day + 9 * HOUR, day + 9 * HOUR + 15 * MIN, 'Standup', 'Work', false, 'Google Meet', 'https://meet.google.com/abc-defg-hij'));
    if (wd === 2) out.push(make(`oo-${key}`, day + 14 * HOUR, day + 14.5 * HOUR, '1:1 with Priya', 'Work', false, 'Microsoft Teams', 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_demo'));
    if (wd === 1 || wd === 4) out.push(make(`gym-${key}`, day + 7 * HOUR, day + 8 * HOUR, 'Gym', 'Personal', false, 'Equinox Sports Club'));
    if (wd === 0) out.push(make(`fam-${key}`, day + 17.5 * HOUR, day + 19.5 * HOUR, 'Family dinner', 'Family', false, 'Mom & Dad’s'));
    const h = hash(key);
    const extra = wd === 0 || wd === 6 ? h % 2 : h % 3;
    for (let k = 0; k < extra; k++) {
      const [sh, dur, title, cal, location, url] = POOL[(h >>> (k * 5)) % POOL.length];
      if (cal === 'Work' && (wd === 0 || wd === 6)) continue;
      out.push(make(`g-${key}-${k}`, day + sh * HOUR, day + sh * HOUR + dur * MIN, title, cal, false, location, url));
    }
  }
  // calendars added from the phone
  for (const s of SOURCES) {
    if (!s.extra) continue;
    const { pool, wd, h } = s.extra;
    for (let day = midnight(from); day < to; day = addDays(day, 1)) {
      const i = wd.indexOf(new Date(day).getDay());
      if (i >= 0) out.push(make(`x-${s.id}-${ymd(day)}`, day + h * HOUR, day + h * HOUR + 90 * MIN, pool[i], s.name, false));
    }
  }
  out.push(...added);
  const live = new Set(SOURCES.map((s) => s.name));
  return out
    .filter((e) => !removed.has(e.id) && live.has(e.calendar))
    .map((e) => {
      const pt = patches.get(e.id);
      if (!pt) return withMeta(e);
      const m = { ...e, ...pt };
      return withMeta(make(m.id, m.start_ms, m.end_ms, m.title, m.calendar, m.all_day, m.location, m.url));
    })
    .filter((e) => e.start_ms < to && e.end_ms > from)
    .sort((a, b) => Number(b.all_day) - Number(a.all_day) || a.start_ms - b.start_ms);
}

function calendarTopic(): CalendarTopic {
  const base = midnight();
  const range = { from_ms: base - DAY, to_ms: base + 15 * DAY };
  const events = eventsIn(range.from_ms, range.to_ms);
  const t = now();
  const timed = events.filter((e) => !e.all_day && e.end_ms > t).sort((a, b) => a.start_ms - b.start_ms);
  const count = (c: string) => events.filter((e) => e.calendar === c).length;
  return {
    events,
    next: timed[0] ?? null,
    upcoming: timed.slice(0, 5),
    sources: SOURCES.map((s) => sourceOut(s, count(s.name))),
    range,
    updated_ms: t - 4 * MIN,
  };
}

function sourceOut(s: MockSource, count?: number) {
  const n = count ?? eventsIn(midnight() - DAY, midnight() + 15 * DAY).filter((e) => e.calendar === s.name).length;
  return {
    name: s.name,
    kind: 'ics' as const,
    ok: s.ok,
    count: s.ok ? n : 0,
    ...(s.error ? { error: s.error } : {}),
    ...({ id: s.id, color: CAL[s.name], provider: s.provider, host: s.host, calendars: [s.name], updated_ms: s.updated_ms || now() - 4 * MIN } as object),
  };
}

const parseMs = (v: string | null, dflt: number) => {
  if (!v) return dflt;
  const n = Number(v);
  if (Number.isFinite(n)) return n;
  const p = Date.parse(v);
  return Number.isFinite(p) ? p : dflt;
};

// ---------------------------------------------------------------- natural-language draft ("Dentist Tue 3pm")
// Same parser the page falls back to on-device; the agent would run the LLM here and answer the same shape.
function draftFrom(text: string, t0: number) {
  const p = parseEvent(text, t0);
  const cal = p.calendar in CAL ? p.calendar : 'Personal';
  const s = p.start_ms;
  const e = p.end_ms;
  const conflicts = p.all_day
    ? []
    : eventsIn(s, e)
        .filter((x) => !x.all_day)
        .map((x) => ({ id: x.id, title: x.title, start_ms: x.start_ms, end_ms: x.end_ms }));
  const warnings: string[] = [];
  if (!p.all_day && s < t0) warnings.push('That time has already passed today.');
  if (conflicts.length) warnings.push(`Overlaps ${conflicts.map((c) => c.title).join(', ')}.`);
  return {
    draft: { title: p.title, start_ms: s, end_ms: e, all_day: p.all_day, location: p.location, calendar: cal, color: CAL[cal], attendees: p.attendees },
    explanation: p.notes.join(' · '),
    spans: p.spans,
    warnings,
    conflicts,
    model: 'gemini-3-flash',
  };
}

// ---------------------------------------------------------------- event CRUD
function validate(b: Body, partial = false) {
  if (!partial || 'title' in b) if (!String(b.title ?? '').trim()) fail(400, 'Add a title');
  if (!partial || 'calendar' in b) if (!(String(b.calendar) in CAL)) fail(400, `Unknown calendar “${b.calendar}”`);
  if (!WRITABLE.has(String(b.calendar))) fail(409, `${b.calendar} is a read-only subscription`);
  if ('start_ms' in b || 'end_ms' in b || !partial) {
    const s = Number(b.start_ms);
    const e = Number(b.end_ms);
    if (!Number.isFinite(s) || !Number.isFinite(e)) fail(400, 'start_ms and end_ms are required');
    if (e <= s) fail(400, 'The event has to end after it starts');
  }
}
const changed = () => publish('calendar', calendarTopic());
const findAny = (id: string) => {
  const t = now();
  return eventsIn(t - 400 * DAY, t + 400 * DAY).find((e) => e.id === id);
};

// ---------------------------------------------------------------- linked docs (fallback /files/search)
const DOCS: [rel: string, kb: number, agoH: number][] = [
  ['Documents\\Design\\Files & Updates — review notes.md', 14, 20],
  ['Documents\\Design\\Files & Updates flows.fig', 8_420, 26],
  ['Documents\\Design\\Windows Update — open questions.docx', 36, 50],
  ['Documents\\Work\\Sprint 48 planning.xlsx', 61, 30],
  ['Documents\\Work\\Sprint planning — backlog.md', 9, 70],
  ['Documents\\Work\\1-1 Priya — running notes.md', 22, 168],
  ['Documents\\Work\\Q4 Quarterly review.pptx', 4_210, 44],
  ['Documents\\Work\\Quarterly review — metrics.xlsx', 118, 46],
  ['Documents\\Hiring\\Frontend candidate rubric.pdf', 240, 30],
  ['Documents\\Personal\\Dentist — insurance card.pdf', 310, 900],
  ['Downloads\\Standup notes.txt', 3, 22],
];
const MIME: Record<string, string> = { md: 'text/markdown', fig: 'application/octet-stream', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', pdf: 'application/pdf', txt: 'text/plain' };
function searchDocs(root: string, q: string) {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const results: FileEntry[] = DOCS.filter(([rel]) => {
    const name = rel.split('\\').pop()!.toLowerCase();
    return terms.every((t) => name.includes(t));
  }).map(([rel, kb, agoH]) => {
    const name = rel.split('\\').pop()!;
    const ext = name.split('.').pop()!.toLowerCase();
    return { name, path: `${root.replace(/\\$/, '')}\\${rel}`, kind: 'file', size: kb * 1024, modified_ms: now() - agoH * HOUR, hidden: false, ext, mime: MIME[ext] ?? null };
  });
  return { path: root, query: q, results, scanned: 48_210, truncated: false, elapsed_ms: 640 };
}

// ---------------------------------------------------------------- source management
const HEX = /^#[0-9a-f]{6}$/i;
const findSource = (id: string) => SOURCES.find((s) => s.id === decodeURIComponent(id) || s.name === decodeURIComponent(id)) ?? fail(404, 'Calendar not found');
const slug = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'calendar';

const sourceRoutes: MockRoute[] = [
  [
    'POST',
    /^\/calendar\/sources$/,
    async (b) => {
      const name = String(b.name ?? '').trim();
      const raw = String(b.url ?? '').trim();
      const color = String(b.color ?? '');
      if (!name) fail(400, 'Give the calendar a name');
      if (SOURCES.some((s) => s.name.toLowerCase() === name.toLowerCase())) fail(409, `You already have a calendar named “${name}”`);
      if (!HEX.test(color)) fail(400, 'color must be #rrggbb');
      let u: URL;
      try {
        u = new URL(raw.replace(/^webcals?:\/\//i, 'https://'));
      } catch {
        return fail(400, 'That isn’t a valid address');
      }
      // the agent test-fetches the feed before saving it
      await sleep(1100 + Math.random() * 500);
      if (/example\.(com|org)|invalid|\/404/i.test(u.href)) fail(422, 'Couldn’t download that calendar (404 Not Found). Check that you copied the whole address.');
      if (!/\.ics$|ical|webcal|calendar/i.test(raw)) fail(422, 'That address isn’t a calendar feed — it returned a web page, not iCal data.');
      const id = `${slug(name)}-${(seq++).toString(36)}`;
      const s: MockSource = { id, name, provider: (['google', 'outlook', 'icloud'].includes(String(b.provider)) ? b.provider : 'ics') as MockSource['provider'], host: u.hostname, ok: true, updated_ms: now(), extra: EXTRA_POOLS[SOURCES.length % EXTRA_POOLS.length] };
      SOURCES.push(s);
      CAL[name] = color;
      changed();
      return { source: sourceOut(s) };
    },
  ],
  [
    'PATCH',
    /^\/calendar\/sources\/([^/]+)$/,
    async (b, m) => {
      const s = findSource(m[1]);
      if ('color' in b && !HEX.test(String(b.color))) fail(400, 'color must be #rrggbb');
      await sleep(220);
      if ('color' in b) CAL[s.name] = String(b.color);
      changed();
      return { source: sourceOut(s) };
    },
  ],
  [
    'DELETE',
    /^\/calendar\/sources\/([^/]+)$/,
    async (_b, m) => {
      const s = findSource(m[1]);
      await sleep(400);
      SOURCES.splice(SOURCES.indexOf(s), 1);
      changed();
      return { ok: true };
    },
  ],
  [
    'POST',
    /^\/calendar\/sources\/([^/]+)\/refresh$/,
    async (_b, m) => {
      const s = findSource(m[1]);
      await sleep(900);
      s.updated_ms = now();
      changed();
      return { source: sourceOut(s) };
    },
  ],
];

const calendarRoutes: MockRoute[] = [
  ...sourceRoutes,
  ['POST', /^\/calendar\/refresh$/, async () => (await sleep(900), changed(), { ok: true })],
  [
    'GET',
    /^\/calendar$/,
    (_b, _m, q) => {
      const base = midnight();
      const from = parseMs(q.get('from'), base);
      const to = parseMs(q.get('to'), base + 14 * DAY);
      return { events: eventsIn(from, to), range: { from_ms: from, to_ms: to } };
    },
  ],
  [
    'POST',
    /^\/calendar\/draft$/,
    async (b) => {
      const text = String(b.text ?? '').trim();
      if (text.length < 2) fail(400, 'Describe the event, e.g. “Dentist Tue 3pm”');
      const t0 = performance.now();
      await sleep(700 + Math.random() * 400);
      return { ...draftFrom(text, Number(b.now_ms) || now()), latency_ms: Math.round(performance.now() - t0) };
    },
  ],
  [
    'POST',
    /^\/calendar\/events$/,
    async (b) => {
      validate(b);
      await sleep(350);
      const e = make(`u${seq++}-${Date.now().toString(36)}`, Number(b.start_ms), Number(b.end_ms), String(b.title).trim(), String(b.calendar), !!b.all_day, (b.location as string) || undefined, (b.url as string) || undefined);
      added.push(e);
      removed.delete(e.id);
      metas.set(e.id, metaOf(b));
      changed();
      return withMeta(e);
    },
  ],
  [
    'PATCH',
    /^\/calendar\/events\/([^/]+)$/,
    async (b, m) => {
      const cur = findAny(m[1]) ?? fail(404, 'Event not found');
      if ((cur as { editable?: boolean }).editable === false) fail(409, `${cur.calendar} is read-only`);
      validate({ ...cur, ...b }, true);
      await sleep(300);
      const p: Partial<CalendarEvent> = {};
      for (const k of ['title', 'start_ms', 'end_ms', 'all_day', 'location', 'url', 'calendar'] as const) if (k in b) (p as Record<string, unknown>)[k] = b[k] === '' ? undefined : b[k];
      const i = added.findIndex((x) => x.id === cur.id);
      if (i >= 0) {
        const n = { ...added[i], ...p };
        added[i] = make(n.id, n.start_ms, n.end_ms, n.title, n.calendar, n.all_day, n.location, n.url);
      } else patches.set(cur.id, { ...patches.get(cur.id), ...p });
      metas.set(cur.id, { ...(cur.id.startsWith('u') ? {} : EXTRAS[cur.title]), ...metas.get(cur.id), ...metaOf(b, cur) });
      changed();
      return findAny(cur.id);
    },
  ],
  [
    'DELETE',
    /^\/calendar\/events\/([^/]+)$/,
    async (_b, m) => {
      const cur = findAny(m[1]) ?? fail(404, 'Event not found');
      if ((cur as { editable?: boolean }).editable === false) fail(409, `${cur.calendar} is read-only`);
      await sleep(250);
      removed.add(cur.id);
      changed();
      return { ok: true };
    },
  ],
  [
    'POST',
    /^\/calendar\/events\/([^/]+)\/restore$/,
    async (_b, m) => {
      const id = decodeURIComponent(m[1]);
      if (!removed.delete(id)) fail(404, 'Nothing to restore');
      await sleep(250);
      changed();
      return findAny(id) ?? { ok: true };
    },
  ],
  [
    'POST',
    /^\/calendar\/events\/([^/]+)\/rsvp$/,
    async (b, m) => {
      const cur = findAny(decodeURIComponent(m[1])) ?? fail(404, 'Event not found');
      const s = String(b.response ?? b.status) as Rsvp;
      if (!['accepted', 'tentative', 'declined', 'needs_action'].includes(s)) fail(400, 'response must be accepted, tentative, declined or needs_action');
      const self = (cur as { attendees?: Person[] }).attendees?.find((a) => a.self);
      if (!self || self.organizer) fail(409, 'You aren’t a guest on this event');
      await sleep(300);
      rsvps.set(cur.id, s);
      changed();
      return findAny(cur.id);
    },
  ],
  [
    'GET',
    /^\/files\/search$/,
    async (_b, _m, q) => {
      const query = (q.get('q') ?? '').trim();
      if (query.length < 2) fail(400, 'q must be at least 2 characters');
      await sleep(300 + Math.random() * 300);
      return searchDocs(q.get('path') || 'C:\\Users\\tobin', query);
    },
  ],
];

// ---------------------------------------------------------------- /ai/ask answers (by topic prefix)
interface SlotLite {
  label: string;
}
const ask: Record<string, (b: Body) => string> = {
  calendar: () =>
    `Here’s your day:\n\n- **Design review — Files & Updates** is the big one. Skim the Files and Updates screens beforehand and bring the open questions about Windows Update.\n- **Lunch with Alex** at Tartine is a 15-minute walk from the office — leave by 12:15.\n- You have a clear **focus block at 4 PM**; protect it for the pairing flow.\n- **Climbing at 6:30** — rain is expected after 5, so take the bus rather than biking.\n\nTomorrow starts with the dentist at 11, so nothing to prep tonight.`,
  // cites the linked docs the page sends as data.docs [{n, name, meeting}] with [n] markers (rendered as chips)
  'calendar.prep': (b) => {
    const docs = (b.data as { docs?: { n: number; name: string; meeting: string }[] } | undefined)?.docs ?? [];
    const cite = (re: RegExp, max = 2) =>
      docs
        .filter((d) => re.test(d.meeting) || re.test(d.name))
        .slice(0, max)
        .map((d) => ` [${d.n}]`)
        .join('');
    const dr = cite(/design review|files & updates/i);
    const wu = cite(/windows update/i, 1);
    const oo = cite(/priya/i, 1);
    return `Three calls and one in-person lunch today.\n\n- **Design review (10:30, Zoom)** — skim the review notes${dr || ''}${wu ? `; the Windows Update questions${wu} are what people will ask about` : ''}.\n- **1:1 with Priya (2:00, Teams)** — your running notes${oo} have two open items from last week.\n- **Lunch with Alex** at Tartine — leave by 12:15.\n- Your **4 PM focus block** is the only long gap; protect it.\n\n${docs.length ? 'Tap a document to open it on your PC now, or **Open before each meeting** to have them waiting.' : 'No linked documents turned up on your PC for today’s meetings.'}`;
  },
  'calendar.free': (b) => {
    const d = b.data as { slots?: SlotLite[] } | undefined;
    const s = d?.slots ?? [];
    if (!s.length) return 'Your working hours are fully booked this week. The earliest gap of an hour is next Monday morning.';
    return `You have **${s.length} open block${s.length === 1 ? '' : 's'}** of an hour or more this week. The longest is **${s[0].label}**${s[1] ? `, then ${s[1].label}` : ''}.\n\nThursday afternoon is the quietest stretch — a good place for deep work. Tap a slot to put a hold on it.`;
  },
  'calendar.tomorrow': () =>
    `Tomorrow:\n\n- **9:00 Standup** (Meet, 15 min)\n- **11:00 Dentist** at 450 Sutter St — leave by **10:35**; it’s a 20-minute ride.\n- **3:00 Sprint planning** in Room 4B (also on Meet)\n\nThe afternoon before planning is open from 12 to 3.`,
  'calendar.event': (b) => {
    const d = b.data as { event?: { title?: string; meeting?: string; place?: string } } | undefined;
    const ev = d?.event;
    return `To get ready for **${ev?.title ?? 'this event'}**:\n\n- Re-read the notes from last time and jot down 2–3 decisions you need.\n${ev?.meeting ? `- It’s on **${ev.meeting}** — use *Join on PC* to wake your desktop and check the camera a minute early.\n` : ''}${ev?.place ? `- It’s at **${ev.place}**; allow 15 minutes to get there.\n` : ''}- Block 10 minutes afterwards to write up action items.`;
  },
};

// backend gap: Windows Focus / Do Not Disturb (used by the meeting-mode automation)
let focusOn = false;
const actions: MockAction[] = [
  {
    id: 'desktop.focus',
    title: 'Focus / Do Not Disturb',
    args: { enabled: 'bool', minutes: 'int?' },
    dangerous: false,
    run: (a) => ((focusOn = a.enabled === undefined ? !focusOn : !!a.enabled), { ok: true, enabled: focusOn }),
  },
];

export const ext: MockExt = {
  routes: calendarRoutes,
  topics: { calendar: calendarTopic },
  cadence: { calendar: 30000 },
  actions,
  ask,
  // the mock serves event writes (incl. restore/rsvp), the draft parse and calendar-triggered automations
  caps: { calendar_write: true, calendar_draft: true, calendar_trigger: true, automation_once: true, calendar_sources: true },
};
