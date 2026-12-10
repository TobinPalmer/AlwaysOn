// Schedule helpers for alerts (Away Mode) and AI watch rules.
import type { WatchSchedule } from './types';

const hm = (s: string | undefined, d: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s ?? d) ?? /^(\d{1,2}):(\d{2})$/.exec(d)!;
  return { h: Number(m[1]), m: Number(m[2]) };
};

/** "22:00" → "10 PM", "07:30" → "7:30 AM" */
export function hour12(s: string | undefined, d = '00:00') {
  const { h, m } = hm(s, d);
  const h12 = h % 12 || 12;
  return `${h12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
}

export function scheduleLabel(s: WatchSchedule | undefined, short = false): string {
  const mode = s?.mode ?? 'always';
  if (mode === 'always') return 'Always';
  if (mode === 'away') return short ? 'When away' : 'When I’m Away';
  return `${hour12(s?.from, '22:00')} – ${hour12(s?.to, '07:00')}`;
}

export const SCHEDULE_HELP: Record<WatchSchedule['mode'], string> = {
  always: 'Active all day, every day.',
  away: 'Active while your PC is locked or nobody has used it for 10 minutes.',
  custom: 'Active between these times every day.',
};
