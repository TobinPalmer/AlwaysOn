// Mock data for the Calendar page (merged by lib/mock/ext/everyday.ts).
//
// Real agent: topic `calendar`, GET /calendar?from=&to=, POST /calendar/refresh (docs/API.md).
// Backend gaps implemented here (see the page report):
//   POST   /calendar/draft        {text, now_ms?, tz?} → {draft, explanation, warnings[], conflicts[], model, latency_ms}
//   POST   /calendar/events       EventInput → CalendarEvent
//   PATCH  /calendar/events/{id}  Partial<EventInput> → CalendarEvent
//   DELETE /calendar/events/{id}  → {ok}
//   sources[].{id,color,provider,host,calendars,updated_ms}, events[].editable
//   POST   /calendar/sources              {name,url,color,provider} → {source}   (validates + test-fetches the feed)
//   PATCH  /calendar/sources/{id}         {color?, name?}           → {source}
//   DELETE /calendar/sources/{id}                                    → {ok}
//   POST   /calendar/sources/{id}/refresh                            → {source}
//   GET /files/search             fallback only (the Files mock module is merged first and wins if it has one)
import { publish, sleep, fail, type Body, type MockRoute, type MockExt, type MockAction } from '$lib/mock/ext';
import { now, MIN, HOUR, DAY, hash } from './util';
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
const rsvps = new Map<string, string>();
let seq = 1;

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
      const p = patches.get(e.id);
      const r = rsvps.get(e.id);
      if (!p && !r) return e;
      const m = { ...e, ...p };
      const made = p ? make(m.id, m.start_ms, m.end_ms, m.title, m.calendar, m.all_day, m.location, m.url) : e;
      return r ? ({ ...made, rsvp: r } as CalendarEvent) : made;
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
const WD = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const fmtT = (ms: number) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const fmtD = (ms: number) => new Date(ms).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });

function draftFrom(text: string, t0: number) {
  let rest = ` ${text.trim()} `;
  const notes: string[] = [];
  const cut = (re: RegExp) => {
    const m = rest.match(re);
    if (m) rest = rest.replace(m[0], ' ');
    return m;
  };
  const today = midnight(t0);
  let day: number | null = null;
  let dayWord = '';

  // ---- day
  let m = cut(/\s(today|tonight|tomorrow|tmrw|tmr)\b/i);
  if (m) {
    const w = m[1].toLowerCase();
    day = w.startsWith('to') && w !== 'tomorrow' ? today : addDays(today, 1);
    dayWord = w === 'tonight' ? 'tonight' : w.startsWith('tod') ? 'today' : 'tomorrow';
  }
  if (day === null) {
    m = cut(/\s(?:on\s+)?(next\s+|this\s+)?(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|nesday|rsday|urday|sday)?\b/i);
    if (m) {
      const idx = WD.indexOf(m[2].toLowerCase().slice(0, 3));
      let diff = (idx - new Date(today).getDay() + 7) % 7 || 7;
      if (m[1]?.trim().toLowerCase() === 'next' && diff < 7) diff += 7;
      day = addDays(today, diff);
      dayWord = new Date(day).toLocaleDateString('en-US', { weekday: 'long' });
    }
  }
  if (day === null) {
    m = cut(/\s(?:on\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/i);
    if (m) {
      const d = new Date(today);
      d.setMonth(MONTHS.indexOf(m[1].toLowerCase().slice(0, 3)), Number(m[2]));
      if (d.getTime() < today) d.setFullYear(d.getFullYear() + 1);
      day = d.getTime();
      dayWord = fmtD(day);
    }
  }
  if (day === null) {
    m = cut(/\s(?:on\s+)?(\d{1,2})\/(\d{1,2})\b/);
    if (m) {
      const d = new Date(today);
      d.setMonth(Number(m[1]) - 1, Number(m[2]));
      if (d.getTime() < today) d.setFullYear(d.getFullYear() + 1);
      day = d.getTime();
      dayWord = fmtD(day);
    }
  }

  // ---- time (range first)
  const hr = (h: string, mm: string | undefined, mer: string | undefined, fallbackPm: boolean) => {
    const n = Number(h);
    let H: number;
    if (mer) H = (n % 12) + (/^p/i.test(mer) ? 12 : 0);
    else if (n === 0 || n >= 13) H = n % 24; // 24-hour clock ("15:00", "0:30")
    else if (n === 12) H = 12; // bare "12:30" is lunchtime, not half past midnight
    else H = n + (fallbackPm ? 12 : 0);
    return H + Number(mm ?? 0) / 60;
  };
  let startH: number | null = null;
  let endH: number | null = null;
  m = cut(/\s(?:from\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?\s*(?:-|–|to|until)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?\b/i);
  if (m && (m[3] || m[6] || m[2] || m[5])) {
    const mer2 = m[6] ?? m[3];
    endH = hr(m[4], m[5], mer2, Number(m[4]) < 8);
    startH = hr(m[1], m[2], m[3] ?? (mer2 && Number(m[1]) <= Number(m[4]) ? mer2 : undefined), Number(m[1]) < 8);
    if (startH >= endH) startH -= 12;
  } else if (m) rest = ` ${text} `; // "3-4" without any marker: leave it for the title
  if (startH === null) {
    m = cut(/\s(?:at\s+|@\s*)?(noon|midday|midnight)\b/i);
    if (m) startH = /mid/i.test(m[1]) && !/day/i.test(m[1]) ? 0 : 12;
  }
  if (startH === null) {
    m = cut(/\s(?:at\s+|@\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|a|p)\b/i) ?? cut(/\s(?:at\s+|@\s*)(\d{1,2})(?::(\d{2}))?()\b/i) ?? cut(/\s()(\d{1,2}):(\d{2})()\b/);
    if (m) {
      if (m[1] === '') startH = hr(m[2], m[3], undefined, Number(m[2]) < 8);
      else startH = hr(m[1], m[2], m[3] || undefined, Number(m[1]) < 8);
    }
  }
  if (dayWord === 'tonight' && startH === null) startH = 19;

  // ---- duration
  let dur: number | null = null;
  m = cut(/\sfor\s+(an?|half an|\d+(?:\.\d+)?)\s*(h|hr|hrs|hours?|m|mins?|minutes?)\b/i);
  if (m) {
    const n = /half/i.test(m[1]) ? 0.5 : /^an?$/i.test(m[1]) ? 1 : Number(m[1]);
    dur = /^h/i.test(m[2]) ? n * 60 : n;
  }

  // ---- location ("at Tartine", "@ Blue Bottle"), capitalised so "at work" stays in the title
  let location: string | undefined;
  m = cut(/\s(?:at|@|in)\s+((?:[A-Z0-9][\w'’&.-]*)(?:\s+(?:[A-Z0-9&][\w'’&.-]*|St|Ave|on|of|the|and))*)\s*$/);
  if (m) location = m[1].trim();

  // ---- title
  let title = rest.replace(/\s+/g, ' ').replace(/\s(on|at|from|for)\s*$/i, '').trim();
  title = title.replace(/^(add|schedule|create|book|put|remind me to|new)\s+/i, '');
  if (!title) title = 'New event';
  title = title[0].toUpperCase() + title.slice(1);

  const low = title.toLowerCase();
  const cal: Cal = /\b(standup|sync|review|1:1|one on one|interview|planning|retro|meeting|client|demo|sprint|offsite|work)\b/.test(low)
    ? 'Work'
    : /\b(mom|dad|family|kids|grandma|grandpa|sister|brother|birthday|anniversary)\b/.test(low)
      ? 'Family'
      : 'Personal';
  const dflt = /\b(standup)\b/.test(low) ? 15 : /\b(coffee|call|1:1|chat)\b/.test(low) ? 30 : /\b(dinner|party|movie|concert)\b/.test(low) ? 120 : 60;

  const allDay = startH === null && endH === null;
  if (day === null) {
    day = !allDay && today + (startH ?? 0) * HOUR < t0 ? addDays(today, 1) : today;
    dayWord = day === today ? 'today' : 'tomorrow';
    if (!allDay) notes.push(`No day given, so I picked the next ${fmtT(day + (startH ?? 0) * HOUR)} (${dayWord})`);
  }
  let s: number;
  let e: number;
  if (allDay) {
    s = day;
    e = addDays(day, 1);
    notes.push(`No time given, so it’s an all-day event on ${fmtD(day)}`);
  } else {
    s = day + (startH ?? 9) * HOUR;
    e = endH !== null ? day + endH * HOUR : s + (dur ?? dflt) * MIN;
    if (!notes.length) notes.push(`“${dayWord}” → ${fmtD(day)}`);
    notes.push(endH !== null ? `${fmtT(s)}–${fmtT(e)}` : dur ? `${fmtT(s)} for ${dur} min` : `${fmtT(s)} · ${dflt} min is typical for this kind of event`);
  }
  if (location) notes.push(`location “${location}”`);
  notes.push(`${cal} calendar`);

  const conflicts = allDay
    ? []
    : eventsIn(s, e)
        .filter((x) => !x.all_day)
        .map((x) => ({ id: x.id, title: x.title, start_ms: x.start_ms, end_ms: x.end_ms }));
  const warnings: string[] = [];
  if (!allDay && s < t0) warnings.push('That time has already passed today.');
  if (conflicts.length) warnings.push(`Overlaps ${conflicts.map((c) => c.title).join(', ')}.`);
  return {
    draft: { title, start_ms: s, end_ms: e, all_day: allDay, location, calendar: cal, color: CAL[cal] },
    explanation: notes.join(' · '),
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
      changed();
      return e;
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
      const s = String(b.status);
      if (!['accepted', 'tentative', 'declined', 'needs_action'].includes(s)) fail(400, 'status must be accepted, tentative, declined or needs_action');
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
  'calendar.prep': () =>
    `Three calls and one in-person lunch today.\n\n- **Design review (10:30, Zoom)** — the review notes and the Figma flows are below; the Windows Update questions doc is the one people will ask about.\n- **1:1 with Priya (2:00, Teams)** — your running notes have two open items from last week.\n- **Lunch with Alex** at Tartine — leave by 12:15.\n- Your **4 PM focus block** is the only long gap; protect it.\n\nTap **Open on PC** to have the docs waiting on your desktop before each meeting.`,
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
