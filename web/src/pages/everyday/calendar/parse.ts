// Natural-language event parse ("lunch with sam friday noon at tartine" → "Lunch with Sam", Fri 12:00,
// invitee Sam, location Tartine). Shared by the mock POST /calendar/draft and by the page's on-device
// fallback when the agent has no draft endpoint. Pure: no DOM, no network.

export type CalGuess = 'Work' | 'Personal' | 'Family';

/** The words each field was read from, for the "Date ← ‘friday’" chips under the confirm card. */
export interface DraftSpans {
  date?: string;
  time?: string;
  duration?: string;
  /** the length is the typical one for this kind of event, not something the user said */
  typical?: boolean;
  location?: string;
  attendees?: string;
  /** the keyword that decided the calendar ("standup" → Work) */
  calendar?: string;
  /** fields the parser had to guess (no day given → next occurrence of that time) */
  guessed?: ('date' | 'time')[];
}

export interface ParsedEvent {
  title: string;
  start_ms: number;
  end_ms: number;
  all_day: boolean;
  location?: string;
  attendees: { name: string }[];
  calendar: CalGuess;
  spans: DraftSpans;
  /** human explanation pieces (joined with " · " for the legacy `explanation` string) */
  notes: string[];
}

const MIN = 60e3;
const HOUR = 3600e3;
const midnight = (ms: number) => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
const addDays = (ms: number, n: number) => {
  const d = new Date(ms);
  d.setDate(d.getDate() + n);
  return d.getTime();
};
const WD = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const fmtT = (ms: number) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const fmtD = (ms: number) => new Date(ms).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });

/** words that follow "with" but aren't people you'd invite */
const NOT_PEOPLE = new Set('the my our a an team everyone everybody friends folks kids family client clients coworkers colleagues them him her us me you'.split(' '));
/** "at work" / "at home" stay in the title instead of becoming a location */
const NOT_PLACE = new Set(['home', 'work', 'office', 'the office', 'lunch', 'dinner', 'night', 'school']);
/** relatives written lowercase are still names: "call mom" → "Call Mom" */
const KIN = /\b(mom|dad|mum|grandma|grandpa|nana|papa)\b/g;
const SMALL = new Set(['of', 'the', 'and', 'on', 'at', 'de', 'la', 'del', '&', '+']);
const capWord = (w: string) => (/^[a-z]/.test(w) ? w[0].toUpperCase() + w.slice(1) : w);
/** "tartine manufactory" → "Tartine Manufactory", "flour + water" → "Flour + Water"; keeps "of", "the" small */
export const titleCase = (s: string) =>
  s
    .split(/(\s+)/)
    .map((w, i) => (i > 0 && SMALL.has(w.toLowerCase()) ? w : capWord(w)))
    .join('');
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function parseEvent(text: string, t0: number): ParsedEvent {
  let rest = ` ${text.trim()} `;
  const spans: DraftSpans = {};
  const notes: string[] = [];
  const cut = (re: RegExp) => {
    const m = rest.match(re);
    if (m) rest = rest.replace(m[0], ' ');
    return m;
  };
  const said = (m: RegExpMatchArray) => m[0].trim().replace(/^(on|at|from|@)\s*/i, '').toLowerCase();
  const today = midnight(t0);
  let day: number | null = null;
  let dayWord = '';

  // ---- day
  let m = cut(/\s(today|tonight|tomorrow|tmrw|tmr)\b/i);
  if (m) {
    const w = m[1].toLowerCase();
    day = w.startsWith('to') && w !== 'tomorrow' ? today : addDays(today, 1);
    dayWord = w === 'tonight' ? 'tonight' : w.startsWith('tod') ? 'today' : 'tomorrow';
    spans.date = w;
  }
  if (day === null) {
    m = cut(/\s(?:on\s+)?(next\s+|this\s+)?(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|nesday|rsday|urday|sday)?\b/i);
    if (m) {
      const idx = WD.indexOf(m[2].toLowerCase().slice(0, 3));
      let diff = (idx - new Date(today).getDay() + 7) % 7 || 7;
      if (m[1]?.trim().toLowerCase() === 'next' && diff < 7) diff += 7;
      day = addDays(today, diff);
      dayWord = new Date(day).toLocaleDateString('en-US', { weekday: 'long' });
      spans.date = said(m);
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
      spans.date = said(m);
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
      spans.date = said(m);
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
  const before = rest;
  m = cut(/\s(?:from\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?\s*(?:-|–|to|until)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?\b/i);
  if (m && (m[3] || m[6] || m[2] || m[5])) {
    const mer2 = m[6] ?? m[3];
    endH = hr(m[4], m[5], mer2, Number(m[4]) < 8);
    startH = hr(m[1], m[2], m[3] ?? (mer2 && Number(m[1]) <= Number(m[4]) ? mer2 : undefined), Number(m[1]) < 8);
    if (startH >= endH) startH -= 12;
    spans.time = said(m);
  } else if (m) rest = before; // "3-4" without any marker: leave it for the title
  if (startH === null) {
    m = cut(/\s(?:at\s+|@\s*)?(noon|midday|midnight)\b/i);
    if (m) {
      startH = /mid/i.test(m[1]) && !/day/i.test(m[1]) ? 0 : 12;
      spans.time = m[1].toLowerCase();
    }
  }
  if (startH === null) {
    m = cut(/\s(?:at\s+|@\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|a|p)\b/i) ?? cut(/\s(?:at\s+|@\s*)(\d{1,2})(?::(\d{2}))?()\b/i) ?? cut(/\s()(\d{1,2}):(\d{2})()\b/);
    if (m) {
      if (m[1] === '') startH = hr(m[2], m[3], undefined, Number(m[2]) < 8);
      else startH = hr(m[1], m[2], m[3] || undefined, Number(m[1]) < 8);
      spans.time = said(m);
    }
  }
  if (startH === null) {
    m = cut(/\s(?:in\s+the\s+|this\s+)?(morning|afternoon|evening)\b/i);
    if (m) {
      const w = m[1].toLowerCase();
      startH = w === 'morning' ? 9 : w === 'afternoon' ? 14 : 18;
      spans.time = said(m);
    }
  }
  if (dayWord === 'tonight' && startH === null) {
    startH = 19;
    spans.time = 'tonight';
  }

  // ---- duration
  let dur: number | null = null;
  m = cut(/\sfor\s+(an?|half an|\d+(?:\.\d+)?)\s*(h|hr|hrs|hours?|m|mins?|minutes?)\b/i);
  if (m) {
    const n = /half/i.test(m[1]) ? 0.5 : /^an?$/i.test(m[1]) ? 1 : Number(m[1]);
    dur = /^h/i.test(m[2]) ? n * 60 : n;
    spans.duration = m[0].trim().toLowerCase();
  }

  // ---- location: "at tartine", "@ Blue Bottle", "in Room 4B" (capitalised only, so "in a bit" stays put)
  let location: string | undefined;
  const STOP = '(?!(?:with|for|on|from|to|about|and then)\\b)';
  const word = "[\\p{L}\\p{N}'’&.+-]+";
  const lm = rest.match(new RegExp(`\\s(at\\s+|@\\s*)(${STOP}${word}(?:\\s+${STOP}${word}){0,4})(?=\\s|$)`, 'iu')) ?? rest.match(new RegExp(`\\s(in)\\s+(\\p{Lu}${word.slice(0, -1)}*(?:\\s+(?:\\p{Lu}|\\d)${word}){0,3})(?=\\s|$)`, 'u'));
  if (lm) {
    const place = lm[2].replace(/[.,]+$/, '').trim();
    if (place && !NOT_PLACE.has(place.toLowerCase())) {
      location = titleCase(place);
      spans.location = lm[0].trim().toLowerCase();
      rest = rest.replace(lm[0], ' ');
    }
  }

  // ---- people: "with sam", "with Chris & Dana", "with priya and jordan" → invitees (they stay in the title)
  const attendees: { name: string }[] = [];
  const name = "[\\p{L}'’.-]+(?:\\s+\\p{Lu}[\\p{L}'’.-]*)?";
  // no `i` flag: the second word of a name must really be capitalised ("with Sam Lee", not "with sam about")
  const pm = rest.match(new RegExp(`\\b[Ww]ith\\s+(${name}(?:\\s*(?:,|\\b[Aa]nd\\b|&)\\s*${name})*)`, 'u'));
  if (pm) {
    const parts = pm[1].split(/\s*(?:,|\band\b|&)\s*/i).filter(Boolean);
    if (!NOT_PEOPLE.has(parts[0].toLowerCase())) {
      for (const p of parts) {
        if (NOT_PEOPLE.has(p.toLowerCase())) continue;
        const proper = p.split(/\s+/).map(capWord).join(' ');
        attendees.push({ name: proper });
        rest = rest.replace(new RegExp(`(^|[^\\p{L}])${esc(p)}(?![\\p{L}])`, 'u'), `$1${proper}`);
      }
      if (attendees.length) spans.attendees = pm[0].trim().replace(/^with\s+/i, 'with ').toLowerCase();
    }
  }

  // ---- title
  let title = rest.replace(/\s+/g, ' ').replace(/\s(on|at|from|for|in)\s*$/i, '').trim();
  title = title.replace(/^(add|schedule|create|book|put|remind me to|new)\s+/i, '');
  title = title.replace(KIN, (w) => capWord(w));
  if (!title) title = 'New event';
  title = capWord(title);

  const low = `${title} ${text}`.toLowerCase();
  const work = low.match(/\b(standup|sync|review|1:1|one on one|interview|planning|retro|meeting|client|demo|sprint|offsite|work)\b/);
  const fam = low.match(/\b(mom|dad|mum|family|kids|grandma|grandpa|sister|brother|birthday|anniversary)\b/);
  const calendar: CalGuess = work ? 'Work' : fam ? 'Family' : 'Personal';
  if (work || fam) spans.calendar = (work ?? fam)![1];
  const tlow = title.toLowerCase();
  const dflt = /\bstandup\b/.test(tlow) ? 15 : /\b(coffee|call|1:1|chat)\b/.test(tlow) ? 30 : /\b(dinner|party|movie|concert)\b/.test(tlow) ? 120 : 60;

  const allDay = startH === null && endH === null;
  const guessed: ('date' | 'time')[] = [];
  if (day === null) {
    day = !allDay && today + (startH ?? 0) * HOUR < t0 ? addDays(today, 1) : today;
    dayWord = day === today ? 'today' : 'tomorrow';
    guessed.push('date');
    if (!allDay) notes.push(`No day given, so I picked the next ${fmtT(day + (startH ?? 0) * HOUR)} (${dayWord})`);
  }
  let s: number;
  let e: number;
  if (allDay) {
    s = day;
    e = addDays(day, 1);
    guessed.push('time');
    notes.push(`No time given, so it’s an all-day event on ${fmtD(day)}`);
  } else {
    s = day + (startH ?? 9) * HOUR;
    e = endH !== null ? day + endH * HOUR : s + (dur ?? dflt) * MIN;
    if (endH === null && dur === null) spans.typical = true;
    if (!notes.length) notes.push(`“${dayWord}” → ${fmtD(day)}`);
    notes.push(endH !== null ? `${fmtT(s)}–${fmtT(e)}` : dur ? `${fmtT(s)} for ${dur} min` : `${fmtT(s)} · ${dflt} min is typical for this kind of event`);
  }
  if (guessed.length) spans.guessed = guessed;
  if (attendees.length) notes.push(`inviting ${attendees.map((a) => a.name).join(', ')}`);
  if (location) notes.push(`location “${location}”`);
  notes.push(`${calendar} calendar`);

  return { title, start_ms: s, end_ms: e, all_day: allDay, location, attendees, calendar, spans, notes };
}
