// Send to PC: time helpers for scheduled sends — natural-language times ("at 9", "in 20 min",
// "tomorrow 7:30am", "every weekday at 8"), recurrence, countdowns and friendly labels.

export type Repeat = 'none' | 'daily' | 'weekdays' | 'weekly';

export const REPEATS: { value: Repeat; label: string }[] = [
  { value: 'none', label: 'Once' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekdays', label: 'Weekdays' },
  { value: 'weekly', label: 'Weekly' },
];

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

export const isRepeat = (v: unknown): v is Repeat => v === 'none' || v === 'daily' || v === 'weekdays' || v === 'weekly';

/** The first occurrence of a repeating schedule strictly after `after`. */
export function nextOccurrence(at: number, repeat: Repeat, after = Date.now()): number {
  if (repeat === 'none' || at > after) return at;
  const d = new Date(at);
  let guard = 0;
  while (d.getTime() <= after && guard++ < 800) {
    d.setDate(d.getDate() + (repeat === 'weekly' ? 7 : 1));
    if (repeat === 'weekdays') while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  }
  return d.getTime();
}

/** A weekday repeat that starts on a weekend actually starts on Monday. */
export function alignRepeat(at: number, repeat: Repeat): number {
  if (repeat !== 'weekdays') return at;
  const d = new Date(at);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return d.getTime();
}

export const fmtTime = (t: number) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** "Today at 9:00 PM", "Tomorrow at 8:00 AM", "Friday at 7:30 PM", "Mar 4 at 9:00 AM" */
export function fmtWhen(t: number, now = Date.now()) {
  const d = new Date(t);
  const today = new Date(now);
  const tm = new Date(now);
  tm.setDate(tm.getDate() + 1);
  const day =
    d.toDateString() === today.toDateString()
      ? 'Today'
      : d.toDateString() === tm.toDateString()
        ? 'Tomorrow'
        : t - now < 6 * DAY
          ? d.toLocaleDateString([], { weekday: 'long' })
          : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `${day} at ${fmtTime(t)}`;
}

/** "in 12 min", "in 2 h 5 min", "in 3 days", "any moment" */
export function countdown(t: number, now = Date.now()) {
  const ms = t - now;
  if (ms <= 45_000) return 'any moment';
  const mins = Math.round(ms / MIN);
  if (mins < 60) return `in ${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h < 24) return m && h < 6 ? `in ${h} h ${m} min` : `in ${h} h`;
  const days = Math.round(ms / DAY);
  return `in ${days} ${days === 1 ? 'day' : 'days'}`;
}

/** "Every day", "Weekdays", "Every Friday" */
export function repeatLabel(repeat: Repeat | undefined, at: number) {
  if (!repeat || repeat === 'none') return '';
  if (repeat === 'daily') return 'Every day';
  if (repeat === 'weekdays') return 'Weekdays';
  return `Every ${new Date(at).toLocaleDateString([], { weekday: 'long' })}`;
}

// ------------------------------------------------------------------------------------------ parsing

export interface ParsedWhen {
  at: number;
  repeat: Repeat;
  /** the time phrase that was recognised, e.g. "at 7" */
  phrase: string;
  /** the rest of the text with the phrase removed ("dinner at 7" → "dinner") */
  rest: string;
}

const NUM: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, ten: 10, fifteen: 15, twenty: 20, thirty: 30, half: 0.5 };
const num = (s: string) => (NUM[s.toLowerCase()] ?? Number(s));

/**
 * Understands the everyday ways of saying when: "in 20 min", "in an hour", "at 9", "9:30pm", "noon",
 * "tonight", "tomorrow at 7", "friday 8am", "every weekday at 8", "daily at 7". Bare hours pick the
 * next one that's still ahead (at 3 PM, "at 7" means 7 PM). Returns null when there's no time in it.
 */
export function parseWhen(text: string, now = Date.now()): ParsedWhen | null {
  const src = ` ${text} `;
  const lower = src.toLowerCase();
  const cut: [number, number][] = [];
  const take = (m: RegExpExecArray | null) => {
    if (m) cut.push([m.index, m.index + m[0].length]);
    return m;
  };

  // ---- relative: "in 20 minutes", "in an hour", "in half an hour", "in 1.5 hours"
  const rel = take(/\s(?:in|after)\s+(\d+(?:\.\d+)?|an?|one|two|three|four|five|ten|fifteen|twenty|thirty|half)\s*(?:an?\s+)?(m|mins?|minutes?|h|hrs?|hours?)\b/i.exec(lower));
  // ---- repeat
  let repeat: Repeat = 'none';
  const rep = take(/\s(every\s*day|daily|each\s+day|every\s+weekday|weekdays|every\s+(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)|weekly)\b/i.exec(lower));
  let repDay: number | null = null;
  if (rep) {
    const r = rep[1].toLowerCase();
    if (/weekday/.test(r)) repeat = 'weekdays';
    else if (/day|daily/.test(r) && !DAYS.some((d) => r.includes(d))) repeat = 'daily';
    else {
      repeat = 'weekly';
      const dn = DAYS.findIndex((d) => r.includes(d));
      repDay = dn >= 0 ? dn : null;
    }
  }

  if (rel) {
    const n = num(rel[1]);
    if (!Number.isFinite(n) || n <= 0) return null;
    const unit = rel[2].toLowerCase().startsWith('h') ? HOUR : MIN;
    const at = Math.ceil((now + n * unit) / MIN) * MIN;
    return finish(at, repeat === 'none' ? 'none' : repeat);
  }

  // ---- day words
  let addDays = 0;
  let dayWord: 'tonight' | 'morning' | 'evening' | 'afternoon' | null = null;
  const tmr = take(/\s(tomorrow|tmrw|tmr)(?:\s+(morning|evening|afternoon|night))?\b/i.exec(lower));
  if (tmr) {
    addDays = 1;
    const p = tmr[2]?.toLowerCase();
    dayWord = p === 'night' ? 'tonight' : ((p as 'morning' | 'evening' | 'afternoon' | undefined) ?? null);
  }
  const tn = !tmr ? take(/\s(tonight|this\s+evening|this\s+afternoon|this\s+morning)\b/i.exec(lower)) : null;
  if (tn) dayWord = /evening/.test(tn[1]) ? 'evening' : /afternoon/.test(tn[1]) ? 'afternoon' : /morning/.test(tn[1]) ? 'morning' : 'tonight';
  let weekday: number | null = repDay;
  if (!tmr && repDay === null) {
    const wd = take(/\s(?:on\s+)?(?:next\s+)?(sun|mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?)(?:day)?\b/i.exec(lower));
    if (wd) {
      const k = wd[1].toLowerCase().slice(0, 3);
      weekday = DAYS.findIndex((d) => d.startsWith(k));
    }
  }

  // ---- clock time: "at 9", "9pm", "9:30 am", "21:15", "noon", "midnight"
  let h: number | null = null;
  let m = 0;
  let mer: 'am' | 'pm' | null = null;
  const named = take(/\s(?:at\s+)?(noon|midday|midnight)\b/i.exec(lower));
  if (named) h = /mid ?night/.test(named[1]) ? 0 : 12;
  if (h === null) {
    const t =
      take(/\s(?:at|@|by|around)\s+(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?(?=[\s.,!?])/i.exec(lower)) ??
      take(/\s(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)(?=[\s.,!?])/i.exec(lower)) ??
      take(/\s(\d{1,2}):(\d{2})()(?=[\s.,!?])/i.exec(lower));
    if (t) {
      h = Number(t[1]);
      m = Number(t[2] || 0);
      mer = t[3] ? (t[3].startsWith('p') ? 'pm' : 'am') : null;
      if (h > 23 || m > 59) return null;
      if (mer === 'pm' && h < 12) h += 12;
      if (mer === 'am' && h === 12) h = 0;
    }
  }

  if (h === null && !dayWord && !tmr && weekday === null && repeat === 'none') return null;
  if (h === null) {
    // a day without a time: sensible defaults
    h = dayWord === 'morning' || (tmr && !dayWord) || weekday !== null || repeat !== 'none' ? 8 : dayWord === 'afternoon' ? 15 : dayWord === 'evening' ? 19 : 21;
    if (dayWord === 'tonight' || dayWord === 'evening') mer = 'pm';
  } else if (!mer && h < 12 && h > 0 && (dayWord === 'tonight' || dayWord === 'evening' || dayWord === 'afternoon')) {
    h += 12;
  }

  const base = new Date(now);
  const at = (hh: number, plus: number) => {
    const d = new Date(base);
    d.setDate(d.getDate() + plus);
    d.setHours(hh, m, 0, 0);
    return d.getTime();
  };

  let when: number;
  if (weekday !== null) {
    let plus = (weekday - base.getDay() + 7) % 7;
    let hh = h;
    if (!mer && hh > 0 && hh < 7) hh += 12; // "friday at 6" → 6 PM
    if (plus === 0 && at(hh, 0) <= now + MIN) plus = 7;
    when = at(hh, plus);
  } else if (addDays) {
    let hh = h;
    if (!mer && !dayWord && hh > 0 && hh < 7) hh += 12; // "tomorrow at 5" → 5 PM
    when = at(hh, addDays);
  } else if (mer || h >= 12 || h === 0 || named) {
    when = at(h, 0);
    if (when <= now + MIN) when = at(h, 1);
  } else {
    // bare "at 7": the next 7 that's still ahead — 7 AM, else 7 PM, else tomorrow 7 AM
    const am = at(h, 0);
    const pm = at(h + 12, 0);
    when = am > now + MIN ? am : pm > now + MIN ? pm : at(h, 1);
  }
  return finish(alignRepeat(when, repeat), repeat);

  function finish(at: number, repeat: Repeat): ParsedWhen {
    cut.sort((a, b) => a[0] - b[0]);
    let rest = '';
    let i = 0;
    for (const [s, e] of cut) {
      if (s < i) continue;
      rest += src.slice(i, s) + ' ';
      i = e;
    }
    rest += src.slice(i);
    const phrase = cut
      .map(([s, e]) => src.slice(s, e).trim())
      .filter(Boolean)
      .join(' ');
    rest = rest
      .replace(/\s+/g, ' ')
      .replace(/\s+([.,!?])/g, '$1')
      .replace(/^\s*(remind (me|them|him|her|everyone)( to| that| about)?|reminder:?|send( it)?)\s+/i, '')
      .replace(/\s+(at|on|by|for|in)\s*$/i, '')
      .replace(/^[\s,.-]+|[\s,-]+$/g, '')
      .trim();
    return { at, repeat, phrase, rest: rest ? rest[0].toUpperCase() + rest.slice(1) : '' };
  }
}
