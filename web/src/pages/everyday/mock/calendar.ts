// Mock data for the Calendar page (merged by lib/mock/ext/everyday.ts).
import { publish, sleep, fail, type Body, type MockRoute, type MockRaw, type MockExt } from '$lib/mock/ext';
import { S } from '$lib/mock/sim';
import { now, MIN, HOUR, DAY, hash, rnd, fmtTime, iso } from './util';
import type { CalendarEvent, CalendarTopic } from '$lib/types/extras';

// ======================================================================================== calendar

const CAL = { Work: '#0a84ff', Personal: '#ff9f0a', Family: '#30d158', Holidays: '#ff375f' } as const;
type Ev = [dayOff: number, startH: number, durMin: number, title: string, cal: keyof typeof CAL, location?: string, url?: string];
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
const ALLDAY: [dayOff: number, days: number, title: string, cal: keyof typeof CAL][] = [
  [0, 1, 'Recycling pickup', 'Personal'],
  [3, 1, 'Mom’s birthday', 'Family'],
  [6, 3, 'Tahoe trip', 'Personal'],
  [15, 1, 'Christmas Day', 'Holidays'],
];
function calendarTopic(): CalendarTopic {
  const d0 = new Date();
  d0.setHours(0, 0, 0, 0);
  const base = d0.getTime();
  const ymd = (ms: number) => iso(ms).slice(0, 10);
  const events: CalendarEvent[] = [
    ...ALLDAY.map(([o, n, title, cal], i): CalendarEvent => {
      const s = base + o * DAY;
      const e = s + n * DAY;
      return { id: `ad${i}`, title, start: ymd(s), end: ymd(e), all_day: true, calendar: cal, color: CAL[cal], start_ms: s, end_ms: e };
    }),
    ...EVENTS.map(([o, h, dur, title, cal, location, url], i): CalendarEvent => {
      const s = base + o * DAY + h * HOUR;
      const e = s + dur * MIN;
      return { id: `ev${i}`, title, start: new Date(s).toISOString(), end: new Date(e).toISOString(), all_day: false, location, url, calendar: cal, color: CAL[cal], start_ms: s, end_ms: e };
    }),
  ].sort((a, b) => a.start_ms - b.start_ms);
  return {
    events,
    next: events.find((e) => !e.all_day && e.end_ms > now()) ?? null,
    sources: [
      { name: 'Work (Google)', kind: 'ics', ok: true, count: events.filter((e) => e.calendar === 'Work').length },
      { name: 'Personal (iCloud)', kind: 'ics', ok: true, count: events.filter((e) => e.calendar !== 'Work').length },
    ],
    range: { from_ms: base - DAY, to_ms: base + 21 * DAY },
    updated_ms: now() - 4 * MIN,
  };
}


const calendarRoutes: MockRoute[] = [
  ['POST', /^\/calendar\/refresh$/, async () => (await sleep(900), publish('calendar', calendarTopic()), { ok: true })],
  ['GET', /^\/calendar$/, () => calendarTopic()],
];

export const ext: MockExt = {
  routes: calendarRoutes,
  topics: { calendar: calendarTopic },
  cadence: { calendar: 30000 },
  ask: {
  calendar: () =>
    `Here’s your day:\n\n- **Design review — Files & Updates** is the big one. Skim the Files and Updates screens beforehand and bring the open questions about Windows Update.\n- **Lunch with Alex** at Tartine is a 15-minute walk from the office — leave by 12:15.\n- You have a clear **focus block at 4 PM**; protect it for the pairing flow.\n- **Climbing at 6:30** — rain is expected after 5, so take the bus rather than biking.\n\nTomorrow starts with the dentist at 11, so nothing to prep tonight.`,
  },
};
