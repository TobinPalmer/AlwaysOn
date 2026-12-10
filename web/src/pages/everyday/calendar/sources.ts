// Calendar sources (the "Calendars" list): shape, link validation, palette and the source endpoints.
//
// The real agent only reports `sources:[{name,kind,ok,count,error?}]` in the `calendar` topic and reads
// its ICS list from `[calendar] ics = [{url,name,color}]` in the PC's config. Managing that list from
// the phone is a backend gap (see mock/calendar.ts); every call here degrades on 404/405/501.
//   POST   /calendar/sources               {name,url,color,provider} → {source}
//   PATCH  /calendar/sources/{id}          {color?, name?}           → {source}
//   DELETE /calendar/sources/{id}                                    → {ok}
//   POST   /calendar/sources/{id}/refresh                            → {source}   (fallback: POST /calendar/refresh)
import type { CalendarEvent, CalendarSource } from '$lib/types/extras';
import { api, ApiError } from '$lib/core/api';

export type Provider = 'google' | 'outlook' | 'icloud' | 'ics';

/** A source with the optional fields the backend gap adds (the real agent sends none of them). */
export type CalSource = CalendarSource & {
  /** stable id for the endpoints (falls back to the name) */
  id?: string;
  color?: string;
  provider?: Provider;
  /** host of the feed, e.g. calendar.google.com (never the secret path) */
  host?: string;
  /** event `calendar` names this source produces (defaults to its own name) */
  calendars?: string[];
  /** last successful fetch */
  updated_ms?: number;
};

export const keyOf = (s: CalendarSource) => (s as CalSource).id ?? s.name;
export const calsOf = (s: CalendarSource) => {
  const c = (s as CalSource).calendars;
  return c?.length ? c : [s.name];
};

/** "Google", "iCloud", "Outlook", "iCal link", "Zebar" */
export function providerOf(s: CalendarSource): string {
  if (s.kind === 'zebar') return 'Zebar';
  const x = s as CalSource;
  const p = x.provider ?? (x.host ? detect(x.host) : 'ics');
  return PROVIDERS[p].label;
}

export const PROVIDERS: Record<Provider, { label: string; color?: string }> = {
  google: { label: 'Google' },
  outlook: { label: 'Outlook' },
  icloud: { label: 'iCloud' },
  ics: { label: 'iCal link' },
};

function detect(host: string): Provider {
  const h = host.toLowerCase();
  if (h === 'calendar.google.com' || h.endsWith('.google.com')) return 'google';
  if (/(^|\.)outlook\.(live|office|office365)\.com$/.test(h)) return 'outlook';
  if (h.endsWith('icloud.com')) return 'icloud';
  return 'ics';
}

// ---------------------------------------------------------------- colours (iOS Calendar's palette)
export const PALETTE: { color: string; name: string }[] = [
  { color: '#ff453a', name: 'Red' },
  { color: '#ff9f0a', name: 'Orange' },
  { color: '#ffd60a', name: 'Yellow' },
  { color: '#30d158', name: 'Green' },
  { color: '#64d2ff', name: 'Teal' },
  { color: '#0a84ff', name: 'Blue' },
  { color: '#bf5af2', name: 'Purple' },
  { color: '#ac8e68', name: 'Brown' },
];
/** a palette colour not used by any existing source (for a new calendar) */
export const freshColor = (used: (string | undefined)[]) => {
  const u = new Set(used.filter(Boolean).map((c) => c!.toLowerCase()));
  return (PALETTE.find((p) => !u.has(p.color)) ?? PALETTE[5]).color;
};

/** the colour a source shows: local override → source colour → the colour its events carry */
export function colorOf(s: CalendarSource, events: CalendarEvent[], override?: string): string | undefined {
  if (override) return override;
  const c = (s as CalSource).color;
  if (c) return c;
  const names = new Set(calsOf(s));
  return events.find((e) => names.has(e.calendar) && e.color)?.color;
}

// ---------------------------------------------------------------- link validation
export interface LinkCheck {
  /** usable as typed */
  ok: boolean;
  /** what's wrong (blocks) or worth knowing (doesn't block, `ok` stays true) */
  message?: string;
  tone?: 'bad' | 'warn' | 'good';
  provider?: Provider;
  /** normalised URL to send */
  url?: string;
}

export function checkLink(raw: string, want: Provider): LinkCheck {
  const v = raw.trim();
  if (!v) return { ok: false };
  if (/\s/.test(v)) return { ok: false, tone: 'bad', message: 'The link can’t contain spaces — paste the whole address again.' };
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`);
  } catch {
    return { ok: false, tone: 'bad', message: 'That doesn’t look like a web address.' };
  }
  if (!['http:', 'https:', 'webcal:', 'webcals:'].includes(u.protocol)) return { ok: false, tone: 'bad', message: 'Use a link that starts with https:// or webcal://' };
  if (!u.hostname.includes('.')) return { ok: false, tone: 'bad', message: 'That address is missing its domain.' };
  const provider = detect(u.hostname);
  const path = decodeURIComponent(u.pathname);
  const url = u.toString();

  if (provider === 'google') {
    if (!path.includes('/calendar/ical/')) return { ok: false, provider, tone: 'bad', message: 'That’s a Google Calendar page or share link. Copy “Secret address in iCal format” instead.' };
    if (!/\.ics$/i.test(path)) return { ok: false, provider, tone: 'bad', message: 'The address looks cut off — it should end in basic.ics.' };
    if (path.includes('/public/')) return { ok: true, provider, url, tone: 'warn', message: 'This is the public address — it only works if the calendar is public. The secret address works for any calendar.' };
    return { ok: true, provider, url, tone: 'good', message: 'Google secret address' };
  }
  if (provider === 'outlook') {
    if (/\.html?$/i.test(path)) return { ok: false, provider, tone: 'bad', message: 'That’s the HTML link (for browsers). Copy the ICS link instead.' };
    if (!/\/owa\/calendar\//i.test(path) || !/\.ics$/i.test(path)) return { ok: false, provider, tone: 'bad', message: 'Copy the ICS link from “Publish a calendar” — it ends in calendar.ics.' };
    return { ok: true, provider, url, tone: 'good', message: 'Outlook published calendar' };
  }
  if (want === 'google' || want === 'outlook') return { ok: false, provider, tone: 'bad', message: `That isn’t a ${PROVIDERS[want].label} calendar address. Follow the steps above, or choose iCal Link.` };
  if (u.protocol === 'http:') return { ok: true, provider, url, tone: 'warn', message: 'This link isn’t encrypted (http). It will work, but https is safer.' };
  if (provider === 'icloud') return { ok: true, provider, url, tone: 'good', message: 'iCloud public calendar' };
  return { ok: true, provider, url, tone: 'good', message: u.hostname.replace(/^www\./, '') };
}

/** A sensible default name for a pasted link. */
export function nameFor(c: LinkCheck, raw: string): string {
  if (c.provider === 'google') {
    const m = raw.match(/\/calendar\/ical\/([^/]+)\//);
    const id = m ? decodeURIComponent(m[1]) : '';
    if (/holiday@group\.v\.calendar\.google\.com$/.test(id)) return 'Holidays';
    return 'Google';
  }
  if (c.provider === 'outlook') return 'Outlook';
  if (c.provider === 'icloud') return 'iCloud';
  try {
    const h = new URL(c.url ?? raw).hostname.replace(/^(www|calendar|cal|ics|feeds?)\./, '');
    const base = h.split('.').slice(-2, -1)[0] ?? 'Calendar';
    return base[0].toUpperCase() + base.slice(1);
  } catch {
    return 'Calendar';
  }
}

/** the `[calendar]` config entry, for agents that can't add sources over the API */
export const tomlOf = (b: { name: string; url: string; color: string }) =>
  `[[calendar.ics]]\nname = ${JSON.stringify(b.name)}\nurl = ${JSON.stringify(b.url)}\ncolor = ${JSON.stringify(b.color)}\n`;

// ---------------------------------------------------------------- endpoints
const enc = encodeURIComponent;
/** the agent doesn't have the endpoint (older build): degrade instead of erroring */
export const unsupported = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 405 || e.status === 501);

export const addSource = (b: { name: string; url: string; color: string; provider: Provider }) =>
  api.post<{ source: CalSource }>('/calendar/sources', b, { retries: 0, timeoutMs: 30_000 });
export const patchSource = (key: string, p: { color?: string; name?: string }) => api.patch<{ source: CalSource }>(`/calendar/sources/${enc(key)}`, p, { retries: 0 });
export const removeSource = (key: string) => api.del<{ ok: boolean }>(`/calendar/sources/${enc(key)}`, { retries: 0 });
export async function refreshSource(key: string) {
  try {
    return await api.post<{ source?: CalSource }>(`/calendar/sources/${enc(key)}/refresh`, undefined, { retries: 0, timeoutMs: 30_000 });
  } catch (e) {
    if (unsupported(e)) return api.post<{ source?: CalSource }>('/calendar/refresh');
    throw e;
  }
}
